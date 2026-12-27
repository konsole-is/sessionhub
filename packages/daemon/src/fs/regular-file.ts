import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, statSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { open } from 'node:fs/promises';

export interface FileIdentity {
  file: string;
  size: number;
}

export interface FileStart {
  bytes: Buffer;
  /** True when the file is longer than the bytes read. */
  truncated: boolean;
}

interface ReadOptions {
  followSymlinks?: boolean;
  /** Read the last bytes of the file instead of the first. */
  fromEnd?: boolean;
  /** Treat this byte offset as the end when checking a previous snapshot of a growing file. */
  endAt?: number;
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
  const end = Math.min(stat.size, options.endAt ?? stat.size);
  const length = Math.min(end, maxBytes);
  return {
    bytes: Buffer.alloc(length),
    start: options.fromEnd ? end - length : 0,
    truncated: end > maxBytes,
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

/**
 * Yields lines containing a token newest first, including an unterminated last line. Discards
 * the first fragment if the byte limit cuts into the file. Follows symlinks like
 * the transcript reader. Strict reads throw if the file changed identity or cannot be read.
 */
export function* matchingLinesFromEnd(
  path: string,
  maxBytes: number,
  token: string,
  strict = false,
  expected?: FileIdentity,
): Generator<Buffer> {
  if (!token || token.includes('\n') || maxBytes <= 0) return;
  const flags = openFlags(path, { followSymlinks: true });
  if (flags === null) {
    if (strict) throw new Error('Cannot read transcript.');
    return;
  }
  let fd: number;
  try {
    fd = openSync(path, flags);
  } catch (error) {
    if (strict) throw error;
    return;
  }
  try {
    const stat = fstatSync(fd, { bigint: true });
    const size = Number(stat.size);
    if (
      expected &&
      (expected.file !== String(stat.dev) + '/' + String(stat.ino) || size < expected.size)
    )
      throw new Error('Transcript replaced or truncated.');
    if (!stat.isFile()) {
      if (strict) throw new Error('Not a regular file.');
      return;
    }
    const start = Math.max(0, size - maxBytes);
    let end = size;
    const buffer = Buffer.allocUnsafe(Math.min(128 * 1024, end - start));
    // Keep split lines as bytes until complete. A block can start inside a UTF-8 character.
    const parts: Buffer[] = [];
    while (end > start) {
      const length = Math.min(buffer.length, end - start);
      end -= length;
      const block = buffer.subarray(0, length);
      let read = 0;
      while (read < length) {
        const n = readSync(fd, block, read, length - read, end + read);
        if (n === 0) {
          if (strict) throw new Error('Incomplete file read.');
          return;
        }
        read += n;
      }
      const first = block.indexOf(10);
      if (first === -1) {
        parts.push(Buffer.from(block));
        continue;
      }
      let right = block.lastIndexOf(10);
      const tail = block.subarray(right + 1);
      const line = parts.length ? Buffer.concat([tail, ...parts.reverse()]) : tail;
      parts.length = 0;
      if (line.includes(token)) yield line === tail ? Buffer.from(line) : line;

      // Skip whole runs of unrelated records without allocating one buffer per line.
      while (right > first) {
        const match = block.lastIndexOf(token, right - 1);
        if (match <= first) break;
        right = block.lastIndexOf(10, match);
        yield Buffer.from(block.subarray(right + 1, block.indexOf(10, match)));
      }
      if (first > 0) parts.push(Buffer.from(block.subarray(0, first)));
    }
    if (start === 0 && parts.length) {
      const line = Buffer.concat(parts.reverse());
      if (line.includes(token)) yield line;
    }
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
