import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, statSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { open } from 'node:fs/promises';

export interface FileStart {
  bytes: Buffer;
  /** True when the file is longer than the bytes read. */
  truncated: boolean;
}

interface ReadOptions {
  followSymlinks?: boolean;
  /** Read the last bytes of the file instead of the first. */
  fromEnd?: boolean;
}

/** Opens nothing that is not a regular file: a device can act on open. */
function openFlags(path: string, options: ReadOptions): number | null {
  try {
    const stat = options.followSymlinks ? statSync(path) : lstatSync(path);
    if (!stat.isFile()) return null;
  } catch {
    return null;
  }
  return (
    constants.O_RDONLY | constants.O_NONBLOCK | (options.followSymlinks ? 0 : constants.O_NOFOLLOW)
  );
}

/** The part of an open file to read, or null when it is not a regular file. */
function span(stat: Stats, maxBytes: number, options: ReadOptions) {
  if (!stat.isFile()) return null;
  const length = Math.min(stat.size, maxBytes);
  return {
    bytes: Buffer.alloc(length),
    start: options.fromEnd ? stat.size - length : 0,
    truncated: stat.size > maxBytes,
  };
}

/**
 * Reads at most `maxBytes` from the start (or with `fromEnd`, the end) of a regular file.
 * Returns null for a path that does not exist or is not a regular file, such as a folder,
 * a FIFO, a socket or a device, so a read never blocks. A symlink returns null too,
 * unless `followSymlinks` is set.
 */
export function readRegularFile(
  path: string,
  maxBytes: number,
  options: ReadOptions = {},
): FileStart | null {
  const flags = openFlags(path, options);
  if (flags === null) return null;
  let fd: number;
  try {
    fd = openSync(path, flags);
  } catch {
    return null;
  }
  try {
    const part = span(fstatSync(fd), maxBytes, options);
    if (!part) return null;
    let read = 0;
    while (read < part.bytes.length) {
      const count = readSync(fd, part.bytes, read, part.bytes.length - read, part.start + read);
      if (count === 0) break;
      read += count;
    }
    return { bytes: part.bytes.subarray(0, read), truncated: part.truncated };
  } finally {
    closeSync(fd);
  }
}

/** `readRegularFile` without blocking the event loop while it reads. */
export async function readRegularFileAsync(
  path: string,
  maxBytes: number,
  options: ReadOptions = {},
): Promise<FileStart | null> {
  const flags = openFlags(path, options);
  if (flags === null) return null;
  let handle;
  try {
    handle = await open(path, flags);
  } catch {
    return null;
  }
  try {
    const part = span(await handle.stat(), maxBytes, options);
    if (!part) return null;
    let read = 0;
    while (read < part.bytes.length) {
      const { bytesRead } = await handle.read(
        part.bytes,
        read,
        part.bytes.length - read,
        part.start + read,
      );
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    return { bytes: part.bytes.subarray(0, read), truncated: part.truncated };
  } finally {
    await handle.close();
  }
}
