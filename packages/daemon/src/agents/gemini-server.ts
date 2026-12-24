import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { RpcError } from '@sessionhub/protocol';
import { commandFor, run } from '../processes/command.ts';
import { childEnv } from '../sessions/child-process.ts';

function startServer(env: NodeJS.ProcessEnv, cwd: string, timeout: number): Promise<void> {
  const start = commandFor('agy', ['server', 'start'], { cwd, env });
  return new Promise((resolve, reject) => {
    // The shared server must outlive the session and stay outside its process group.
    const child = spawn(start.command, start.args, {
      cwd,
      env,
      detached: true,
      windowsHide: true,
      timeout,
      killSignal: 'SIGKILL',
      stdio: ['ignore', 'ignore', 'pipe'],
      ...start.options,
    });
    let error = '';
    child.stderr!.setEncoding('utf8').on('data', (text: string) => {
      error = (error + text).slice(-2000);
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) child.stderr?.destroy();
      else {
        const drain = setTimeout(() => child.stderr?.destroy(), 100);
        child.once('close', () => clearTimeout(drain));
      }
    });
    child.on('close', (code) => {
      if (child.killed) reject(new Error('agy server start timed out.'));
      else if (code === 0) resolve();
      else reject(new Error(error.trim() || 'agy server start failed.'));
    });
  });
}

async function ensureLocalServer(environment: NodeJS.ProcessEnv, timeout: number) {
  const env = childEnv(environment);
  const cwd = env.HOME || homedir();
  const agy = async (...args: string[]) =>
    (await run('agy', args, { env, cwd, timeout, killSignal: 'SIGKILL' })).stdout.trim();
  let status = await agy('server', 'status');
  if (/^Status:\s*inactive$/m.test(status)) {
    // Another client can win the race to start the server.
    const failure = await startServer(env, cwd, timeout).catch((error: unknown) => error);
    status = await agy('server', 'status');
    if (failure && !/^Status:\s*running$/m.test(status)) throw failure;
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
        const reason = error instanceof Error ? error.message : String(error);
        throw new RpcError(
          `Could not connect to the Antigravity server. ${reason}`,
          'gemini_server_failed',
        );
      })
      .finally(() => {
        this.pending = undefined;
      }));
  }
}
