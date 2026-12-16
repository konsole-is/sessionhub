import { readFileSync, realpathSync } from 'node:fs';
import { writeAtomically } from '../fs/atomic-write.ts';

/** The value of the environment variable called name, or null when it is unset or empty. */
export function envValue(name: string): string | null {
  return process.env[name] || null;
}

/** The text of a trust record, or null when it cannot be read, for example when it does not exist. */
export function readTrustRecord(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Replaces the content of a trust record that exists. A symlink stays a symlink: the
 * file that it points to gets the new content.
 */
export function replaceTrustRecord(file: string, content: string): void {
  writeAtomically(realpathSync(file), content);
}
