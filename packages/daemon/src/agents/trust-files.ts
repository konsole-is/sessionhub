import { writeAtomically } from '../fs/atomic-write.ts';
import { readRegularFile } from '../fs/regular-file.ts';
import { realPath } from '../fs/folders.ts';

const MAX_RECORD_BYTES = 64 * 1024 * 1024;

/** The value of the environment variable called name, or null when it is unset or empty. */
export function envValue(name: string): string | null {
  return process.env[name] || null;
}

/**
 * The text of a trust record, or null when it cannot be read whole, for example when it
 * does not exist, is not a regular file after symlinks, or is larger than 64 MiB.
 */
export function readTrustRecord(file: string): string | null {
  const read = readRegularFile(file, MAX_RECORD_BYTES, { followSymlinks: true });
  return read && !read.truncated ? read.bytes.toString('utf8') : null;
}

/**
 * Replaces the content of a trust record that exists. A symlink stays a symlink: the
 * file that it points to gets the new content.
 */
export function replaceTrustRecord(file: string, content: string): void {
  writeAtomically(realPath(file), content);
}
