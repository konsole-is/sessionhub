import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';

export interface FileStart {
  bytes: Buffer;
  /** True when the file is longer than the bytes read. */
  truncated: boolean;
}

interface ReadOptions {
  followSymlinks?: boolean;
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

/**
 * Reads at most `maxBytes` from the start of a regular file. Returns null for a path that
 * does not exist or is not a regular file, such as a folder, a FIFO, a socket or a device,
 * so a read never blocks. A symlink returns null too, unless `followSymlinks` is set.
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
    const stat = fstatSync(fd);
    if (!stat.isFile()) return null;
    const length = Math.min(stat.size, maxBytes);
    const bytes = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const count = readSync(fd, bytes, read, length - read, read);
      if (count === 0) break;
      read += count;
    }
    return { bytes: bytes.subarray(0, read), truncated: stat.size > maxBytes };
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
    const stat = await handle.stat();
    if (!stat.isFile()) return null;
    const length = Math.min(stat.size, maxBytes);
    const bytes = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const { bytesRead } = await handle.read(bytes, read, length - read, read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    return { bytes: bytes.subarray(0, read), truncated: stat.size > maxBytes };
  } finally {
    await handle.close();
  }
}
