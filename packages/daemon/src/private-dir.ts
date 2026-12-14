import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { resolvePaths, type Paths } from '@sessionhub/protocol/node';

/**
 * Makes sure that a folder exists. A folder that this call creates is open only to the
 * owner, and missing parent folders get the usual mode. A folder that existed before
 * keeps its mode.
 */
export function makePrivateDir(dir: string): void {
  if (existsSync(dir)) return;
  mkdirSync(dirname(dir), { recursive: true });
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    // Another hook can create it at the same moment.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  chmodSync(dir, 0o700);
}

/**
 * Closes the runtime and state folders of sessionhub to everyone but the owner, also
 * when they already exist with a wider mode. A state folder other than the default of
 * resolvePaths for `env`, such as one set with SESSIONHUB_STATE_DIR, keeps its mode.
 */
export function closeOwnFolders(paths: Paths, env: NodeJS.ProcessEnv): void {
  // resolvePaths always adds a folder named sessionhub for the runtime folder.
  const own = [paths.runtimeDir];
  if (paths.stateDir === resolvePaths({ ...env, SESSIONHUB_STATE_DIR: undefined }).stateDir)
    own.push(paths.stateDir);
  for (const dir of own) if (existsSync(dir)) chmodSync(dir, 0o700);
}
