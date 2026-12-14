import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { basename, dirname } from 'node:path';

/**
 * Makes sure that a folder exists and that only the owner can open it. Missing parent
 * folders get the usual mode. A folder that existed before keeps its mode unless it is
 * named `sessionhub`, as each default folder of resolvePaths is, so a folder that the
 * owner chose with SESSIONHUB_STATE_DIR is not changed.
 */
export function makePrivateDir(dir: string): void {
  if (!existsSync(dir)) {
    mkdirSync(dirname(dir), { recursive: true });
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      // Another hook can create it at the same moment.
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    chmodSync(dir, 0o700);
  } else if (basename(dir) === 'sessionhub') {
    chmodSync(dir, 0o700);
  }
}
