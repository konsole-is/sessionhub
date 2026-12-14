import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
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

/** A daemon that `spawnDaemon` started. `failure` is set when its process could not start or ended. */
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
    child.on('exit', (code, signal) => {
      start.failure ??= `the daemon ended with ${signal ?? `exit code ${code}`}`;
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
    return waitForDaemon(paths, timeoutMs, spawnDaemon(paths), options);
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
