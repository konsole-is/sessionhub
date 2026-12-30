import { createRequire } from 'node:module';
import type * as Koffi from 'koffi';

const INTERVAL_MS = 60_000;

/**
 * Gives the memory that this process freed back to the system, now and then until the process
 * ends. Returns false where the C library has no call for it, as on macOS, Windows and musl.
 */
export function returnFreedMemory(intervalMs = INTERVAL_MS): boolean {
  if (process.platform !== 'linux') return false;
  let trim: (keep: number) => number;
  try {
    const koffi = createRequire(import.meta.url)('koffi') as typeof Koffi;
    trim = koffi.load(null).func('int malloc_trim(size_t)') as typeof trim;
  } catch {
    return false;
  }
  // glibc keeps the pages of freed terminal rows and git output until something asks for them.
  setInterval(() => trim(0), intervalMs).unref();
  return true;
}
