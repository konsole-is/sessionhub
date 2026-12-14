import { spawn } from 'node:child_process';
import { mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RpcClient } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths, type Paths } from '@sessionhub/protocol/node';

/**
 * The command that runs this CLI, for hooks and for the MCP registration.
 * The launcher of a packaged app sets `SESSIONHUB_CLI` to its own path.
 */
export function cliCommand(): string {
  if (process.env.SESSIONHUB_CLI) return process.env.SESSIONHUB_CLI;
  const bin = fileURLToPath(new URL('../bin/sessionhub.js', import.meta.url));
  return `${process.execPath} ${bin}`;
}

/** Starts the daemon in the background, detached from this process. */
export function spawnDaemon(paths: Paths = resolvePaths()): void {
  mkdirSync(dirname(paths.log), { recursive: true });
  const log = openSync(paths.log, 'a');
  const [command, ...args] = cliCommand().split(' ');
  const child = spawn(command!, [...args, 'daemon', 'run'], {
    detached: true,
    stdio: ['ignore', log, log],
  });
  child.unref();
}

/** Connects to the daemon, and starts it first when it does not answer. */
export async function ensureDaemon(
  paths: Paths = resolvePaths(),
  timeoutMs = 10_000,
): Promise<RpcClient> {
  try {
    return await connectToDaemon(paths.socket, 1000);
  } catch {
    spawnDaemon(paths);
  }
  return waitForDaemon(paths, timeoutMs);
}

/** Connects to a daemon that is starting, and waits until it listens. */
export async function waitForDaemon(
  paths: Paths = resolvePaths(),
  timeoutMs = 10_000,
): Promise<RpcClient> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    try {
      return await connectToDaemon(paths.socket, 1000);
    } catch {
      // Not listening yet.
    }
  }
  throw new Error(`the daemon did not start; see ${paths.log}`);
}
