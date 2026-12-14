import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RequestOptions, RpcClient } from '@sessionhub/protocol';
import {
  connectToDaemon,
  daemonEnv,
  resolvePaths,
  type CliCommand,
  type Paths,
} from '@sessionhub/protocol/node';

/**
 * The command that runs this CLI, for hooks and for the MCP registration.
 * The launcher of a packaged app sets `SESSIONHUB_CLI` to its own path.
 */
export function cliCommand(): CliCommand {
  if (process.env.SESSIONHUB_CLI) return { command: process.env.SESSIONHUB_CLI, args: [] };
  const bin = fileURLToPath(new URL('../bin/sessionhub.js', import.meta.url));
  return { command: process.execPath, args: [bin] };
}

/** A daemon that `spawnDaemon` started. `failure` is set when its command could not run. */
export interface DaemonStart {
  failure: string | null;
}

/** Starts the daemon in the background, detached from this process. */
export function spawnDaemon(paths: Paths = resolvePaths()): DaemonStart {
  const start: DaemonStart = { failure: null };
  mkdirSync(dirname(paths.log), { recursive: true });
  const log = openSync(paths.log, 'a');
  const cli = cliCommand();
  try {
    const child = spawn(cli.command, [...cli.args, 'daemon', 'run'], {
      cwd: homedir(),
      env: daemonEnv(),
      detached: true,
      stdio: ['ignore', log, log],
    });
    child.on('error', (error) => {
      start.failure = `could not run ${cli.command}: ${error.message}`;
    });
    child.unref();
  } finally {
    closeSync(log);
  }
  return start;
}

/**
 * Connects to the daemon, and starts it first when it does not answer.
 * `options` sets the default timeout of each request on the connection.
 */
export async function ensureDaemon(
  paths: Paths = resolvePaths(),
  timeoutMs = 10_000,
  options: RequestOptions = {},
): Promise<RpcClient> {
  try {
    return await connectToDaemon(paths.socket, 1000, options);
  } catch {
    return startDaemon(paths, timeoutMs, options);
  }
}

/**
 * Starts the daemon and connects to it. A lock file lets only one starter spawn a daemon
 * at a time; another starter waits for that daemon, and spawns one itself only when the
 * lock is released and no daemon answers.
 */
export async function startDaemon(
  paths: Paths = resolvePaths(),
  timeoutMs = 10_000,
  options: RequestOptions = {},
): Promise<RpcClient> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const lock = takeStartLock(paths);
    if (lock) {
      try {
        // A daemon that the previous holder of the lock started.
        return await connectToDaemon(paths.socket, 500, options);
      } catch {
        const left = Math.max(deadline - Date.now(), 1000);
        return await waitForDaemon(paths, left, spawnDaemon(paths), options);
      } finally {
        releaseStartLock(lock);
      }
    }
    try {
      return await connectToDaemon(paths.socket, 500, options);
    } catch {
      if (Date.now() >= deadline) throw new Error(`the daemon did not start; see ${paths.log}`);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
}

/** A lock older than this is stale, even when its process id belongs to a live process. */
const STALE_LOCK_MS = 30_000;

/** A breaker file older than this belongs to a starter that died while it broke a lock. */
const STALE_BREAKER_MS = 5_000;

/**
 * Creates the start lock and returns its path, or null when another starter holds it.
 * A lock whose process is gone, or that is older than STALE_LOCK_MS, is removed, but only
 * by the starter that holds the breaker file. Without it, a starter that judged an old
 * lock stale could remove the fresh lock of another starter.
 */
export function takeStartLock(paths: Paths): string | null {
  const file = join(dirname(paths.log), 'daemon-start.lock');
  mkdirSync(dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    if (createExclusive(file)) return file;
    if (!isStale(file, STALE_LOCK_MS, true)) return null;
    const breaker = `${file}.break`;
    if (!createExclusive(breaker)) {
      if (isStale(breaker, STALE_BREAKER_MS, false)) rmSync(breaker, { force: true });
      return null;
    }
    try {
      if (isStale(file, STALE_LOCK_MS, true)) rmSync(file, { force: true });
    } finally {
      rmSync(breaker, { force: true });
    }
  }
  return null;
}

/** Removes the start lock, if it still holds this process id. */
export function releaseStartLock(file: string): void {
  try {
    if (readFileSync(file, 'utf8') === String(process.pid)) rmSync(file, { force: true });
  } catch {
    // Gone already.
  }
}

/** Creates `file` with this process id in it. False when the file exists. */
function createExclusive(file: string): boolean {
  let fd: number;
  try {
    fd = openSync(file, 'wx');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
  try {
    writeSync(fd, String(process.pid));
  } finally {
    closeSync(fd);
  }
  return true;
}

/**
 * Whether `file` is older than `maxAgeMs` or gone, or, with `checkPid`, names a process
 * that is gone.
 */
function isStale(file: string, maxAgeMs: number, checkPid: boolean): boolean {
  try {
    if (Date.now() - statSync(file).mtimeMs > maxAgeMs) return true;
    if (checkPid) process.kill(Number(readFileSync(file, 'utf8')), 0);
    return false;
  } catch (error) {
    // EPERM: the process lives, under another user.
    return (error as NodeJS.ErrnoException).code !== 'EPERM';
  }
}

/**
 * Connects to a daemon that is starting, and waits until it listens. Rejects when it
 * cannot connect within `timeoutMs`, or when the process in `start` has failed.
 */
export async function waitForDaemon(
  paths: Paths = resolvePaths(),
  timeoutMs = 10_000,
  start: DaemonStart | null = null,
  options: RequestOptions = {},
): Promise<RpcClient> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    try {
      return await connectToDaemon(paths.socket, 1000, options);
    } catch {
      if (start?.failure)
        throw new Error(`the daemon did not start: ${start.failure}; see ${paths.log}`);
    }
  }
  throw new Error(`the daemon did not start; see ${paths.log}`);
}
