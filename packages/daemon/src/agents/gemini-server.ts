import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, fstatSync, openSync, readSync, unlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { RpcError, type ServerRestart } from '@sessionhub/protocol';
import { commandFor, run } from '../processes/command.ts';
import { childEnv } from '../sessions/child-process.ts';

/** Returns what the command printed, or an empty string after a silent success. */
async function launchServer(
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  timeout: number,
): Promise<string> {
  const start = commandFor('agy', ['server', ...args], { cwd, env });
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
    if (child.killed) throw new Error(`agy server ${args[0]} timed out.`);
    const tail = Buffer.alloc(8000);
    const startAt = Math.max(0, fstatSync(fd).size - tail.length);
    const count = readSync(fd, tail, 0, tail.length, startAt);
    return (
      tail.toString('utf8', 0, count).slice(-2000).trim() ||
      (code === 0 ? '' : `agy server ${args[0]} failed.`)
    );
  } finally {
    closeSync(fd);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const isRunning = (status: string) => /^Status:\s*running$/m.test(status);
const versionOf = (status: string) => /^Version:\s*(\S+)$/m.exec(status)?.[1];

function requireLocalServer(status: string) {
  if (!isRunning(status) || !/^Mode:\s*local$/m.test(status))
    throw new Error('Antigravity needs a running local server.');
  if (!/^Auth:\s*ok$/m.test(status))
    throw new Error('Antigravity could not authenticate the local connection.');
}

function requireNoActiveTurns(status: string) {
  const turns = /^Active turns:\s*(\d+)$/m.exec(status)?.[1];
  if (turns !== undefined && Number(turns) === 0) return;
  throw new RpcError(
    turns === undefined
      ? 'Antigravity did not report if conversations are working. A server restart interrupts them.'
      : `Antigravity has active turns: ${turns}. A server restart interrupts them.`,
    'gemini_server_busy',
  );
}

interface EnsureOptions {
  restart?: ServerRestart | undefined;
  timeout?: number;
}

async function ensureLocalServer(
  environment: NodeJS.ProcessEnv,
  { restart, timeout = 10000 }: EnsureOptions,
) {
  const env = childEnv(environment);
  const cwd = env.HOME || homedir();
  const agy = async (...args: string[]) =>
    (await run('agy', args, { env, cwd, timeout, killSignal: 'SIGKILL' })).stdout.trim();
  let status = await agy('server', 'status');
  if (/^Status:\s*inactive$/m.test(status)) {
    // Another client can win the race to start the server.
    const diagnostic = await launchServer(['start'], env, cwd, timeout).catch(errorMessage);
    status = await agy('server', 'status');
    if (diagnostic && !isRunning(status)) throw new Error(diagnostic);
  }
  requireLocalServer(status);
  const version = versionOf(status);
  if (!version) throw new Error('The local server did not report its version.');
  const installed = await agy('--version');
  if (version === installed) return;
  if (!restart)
    throw new RpcError(
      `The Antigravity server runs version ${version}, but the installed agy is version ${installed}. Restart the server to continue, or run "agy server restart" in a terminal.`,
      'gemini_server_version',
    );
  if (restart === 'idle') requireNoActiveTurns(status);
  // Without --force, agy itself protects a turn that started after the status above.
  const diagnostic = await launchServer(
    restart === 'force' ? ['restart', '--force'] : ['restart'],
    env,
    cwd,
    // The restart stops one server and starts another.
    timeout * 3,
  ).catch(errorMessage);
  status = await agy('server', 'status');
  if (!isRunning(status) || versionOf(status) !== installed) {
    if (restart === 'idle' && isRunning(status)) requireNoActiveTurns(status);
    throw new Error(diagnostic || 'The server did not restart with the installed version.');
  }
  requireLocalServer(status);
}

/** Concurrent launches share one attempt. A later launch checks the local server again. */
export class GeminiServer {
  private pending?: Promise<void> | undefined;

  /**
   * Fails with `gemini_server_version` when the running server and the installed `agy` have
   * different versions and `restart` is not set, with `gemini_server_busy` when `restart` is
   * `idle` and a conversation can be working, and otherwise with `gemini_server_failed`.
   */
  ensure(env: NodeJS.ProcessEnv, options: EnsureOptions = {}): Promise<void> {
    if (this.pending && !options.restart) return this.pending;
    const attempt = (this.pending ?? Promise.resolve())
      .catch(() => {})
      .then(() => ensureLocalServer(env, options))
      .catch((error: unknown) => {
        if (error instanceof RpcError) throw error;
        throw new RpcError(
          `Could not connect to the Antigravity server. ${errorMessage(error)}`,
          'gemini_server_failed',
        );
      })
      .finally(() => {
        if (this.pending === attempt) this.pending = undefined;
      });
    return (this.pending = attempt);
  }
}
