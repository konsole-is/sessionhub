import { chmodSync, mkdirSync } from 'node:fs';
import { basename } from 'node:path';

/**
 * Makes sure that a folder exists and that only the owner can open it. A folder that
 * existed before keeps its mode unless it is named `sessionhub`, so a state folder
 * that the owner chose with SESSIONHUB_STATE_DIR is not changed.
 */
export function makePrivateDir(dir: string): void {
  const created = mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (created !== undefined || basename(dir) === 'sessionhub') chmodSync(dir, 0o700);
}
