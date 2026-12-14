import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';

export interface FileStart {
  bytes: Buffer;
  /** True when the file is longer than the bytes read. */
  truncated: boolean;
}

/**
 * Reads at most `maxBytes` from the start of a regular file. Returns null for a path that
 * does not exist or is not a regular file, such as a folder, a FIFO, a socket or a device,
 * so a read never blocks. A symlink returns null too, unless `followSymlinks` is set.
 */
export function readRegularFile(
  path: string,
  maxBytes: number,
  options: { followSymlinks?: boolean } = {},
): FileStart | null {
  const flags =
    constants.O_RDONLY | constants.O_NONBLOCK | (options.followSymlinks ? 0 : constants.O_NOFOLLOW);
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
