import { chmodSync, existsSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/**
 * Replaces `file` in one step: a reader sees the old content or the new, never a part.
 * The file keeps its permissions. A symlink at `file` is replaced by a plain file, so
 * pass the real path to change the target of a link.
 */
export function writeAtomically(file: string, content: string): void {
  const temp = join(dirname(file), `.${basename(file)}.${process.pid}.tmp`);
  const mode = existsSync(file) ? statSync(file).mode & 0o7777 : 0o600;
  try {
    writeFileSync(temp, content, { mode });
    // The umask can take bits away from the mode that writeFileSync sets.
    chmodSync(temp, mode);
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
