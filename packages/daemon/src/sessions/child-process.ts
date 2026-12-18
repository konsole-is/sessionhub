import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { RpcError } from '@sessionhub/protocol';
import { inheritedOnly } from '@sessionhub/protocol/node';
import { commandFor } from '../processes/command.ts';

/**
 * Copies an environment for a program that the daemon starts, without the variables
 * that a parent Claude Code session or the launch of the app left in the daemon's own
 * environment (inheritedOnly).
 * The owner's own settings, such as CLAUDE_CONFIG_DIR or CLAUDE_CODE_USE_BEDROCK, stay.
 */
export function childEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && !inheritedOnly(key, env)) result[key] = value;
  }
  return result;
}

/**
 * Starts a program that outlives the daemon, such as an editor. Rejects with an
 * RpcError when the program cannot start, for example when the command does not exist.
 */
export function spawnDetached(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  // spawn reports a missing cwd as ENOENT too, which reads as a missing command.
  if (!existsSync(cwd))
    return Promise.reject(new RpcError(`the folder ${cwd} does not exist`, 'invalid'));
  return new Promise((resolve, reject) => {
    const start = commandFor(command, args, { env, cwd });
    const child = spawn(start.command, start.args, {
      cwd,
      env: childEnv(env),
      detached: true,
      stdio: 'ignore',
      ...start.options,
    });
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
    // Without a listener, an 'error' event ends the daemon.
    child.on('error', (error: NodeJS.ErrnoException) => {
      const reason = error.code === 'ENOENT' ? 'the command was not found' : error.message;
      reject(new RpcError(`could not start ${command}: ${reason}`, 'invalid'));
    });
  });
}
