import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, fstatSync, openSync, readSync, unlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { RpcError } from '@sessionhub/protocol';
import { commandFor, run } from '../processes/command.ts';
import { childEnv } from '../sessions/child-process.ts';

async function startServer(env: NodeJS.ProcessEnv, cwd: string, timeout: number): Promise<string> {
  const start = commandFor('agy', ['server', 'start'], { cwd, env });
  const path = join(tmpdir(), `sessionhub-agy-${randomUUID()}.log`);
  const fd = openSync(path, 'wx+', 0o600);
  try {
    unlinkSync(path);
    // On Windows, Node's job tracks only the launcher. The shared server must outlive the session.
    const child = spawn(start.command, start.args, {
      cwd,
      env,
      detached: process.platform !== 'win32',
      windowsHide: true,
      timeout,
      killSignal: 'SIGKILL',
      stdio: ['ignore', 'ignore', fd],
      ...start.options,
    });
    const [code] = await once(child, 'exit');
    if (child.killed) throw new Error('agy server start timed out.');
    const tail = Buffer.alloc(8000);
    const startAt = Math.max(0, fstatSync(fd).size - tail.length);
    const count = readSync(fd, tail, 0, tail.length, startAt);
    return (
      tail.toString('utf8', 0, count).slice(-2000).trim() ||
      (code === 0 ? '' : 'agy server start failed.')
    );
  } finally {
    closeSync(fd);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function ensureLocalServer(environment: NodeJS.ProcessEnv, timeout: number) {
  const env = childEnv(environment);
  const cwd = env.HOME || homedir();
  const agy = async (...args: string[]) =>
    (await run('agy', args, { env, cwd, timeout, killSignal: 'SIGKILL' })).stdout.trim();
  let status = await agy('server', 'status');
  if (/^Status:\s*inactive$/m.test(status)) {
    // Another client can win the race to start the server.
    const diagnostic = await startServer(env, cwd, timeout).catch(errorMessage);
    status = await agy('server', 'status');
    if (diagnostic && !/^Status:\s*running$/m.test(status)) throw new Error(diagnostic);
  }
  if (!/^Status:\s*running$/m.test(status) || !/^Mode:\s*local$/m.test(status))
    throw new Error('Antigravity needs a running local server.');
  if (!/^Auth:\s*ok$/m.test(status))
    throw new Error('Antigravity could not authenticate the local connection.');
  const version = /^Version:\s*(\S+)$/m.exec(status)?.[1];
  if (!version || version !== (await agy('--version')))
    throw new Error('The local server and agy must use the same version.');
}

/** Concurrent launches share one attempt. A later launch checks the local server again. */
export class GeminiServer {
  private pending?: Promise<void>;
  ensure(env: NodeJS.ProcessEnv, timeout = 10000): Promise<void> {
    return (this.pending ??= ensureLocalServer(env, timeout)
      .catch((error: unknown) => {
        throw new RpcError(
          `Could not connect to the Antigravity server. ${errorMessage(error)}`,
          'gemini_server_failed',
        );
      })
      .finally(() => {
        this.pending = undefined;
      }));
  }
}
