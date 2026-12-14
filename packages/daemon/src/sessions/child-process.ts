import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { RpcError } from '@sessionhub/protocol';

// Claude Code sets these for the processes it starts. A daemon that starts from
// inside a Claude Code session must not pass them on: Claude Code refuses to start
// under CLAUDECODE, and the session id, socket and token belong to that one session.
// ELECTRON_RUN_AS_NODE comes from the desktop app's launcher.
const INHERITED_ONLY = new Set([
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_CHILD_NOTES_DIR',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_PID',
  'ELECTRON_RUN_AS_NODE',
]);

/**
 * Copies an environment for a program that the daemon starts, without the variables
 * that a parent Claude Code session or Electron left in the daemon's own environment.
 * The owner's own settings, such as CLAUDE_CONFIG_DIR or CLAUDE_CODE_USE_BEDROCK, stay.
 */
export function childEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && !INHERITED_ONLY.has(key)) result[key] = value;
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
    const child = spawn(command, args, {
      cwd,
      env: childEnv(env),
      detached: true,
      stdio: 'ignore',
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
