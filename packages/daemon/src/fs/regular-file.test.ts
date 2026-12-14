import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { waitingFifo } from '../../test/helpers.ts';
import { readRegularFile, readRegularFileAsync } from './regular-file.ts';

describe('readRegularFile', () => {
  it('reads the start of a file, or its end', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-read-')), 'a.txt');
    writeFileSync(file, 'abcdef');
    expect(readRegularFile(file, 4)).toEqual({ bytes: Buffer.from('abcd'), truncated: true });
    expect(readRegularFile(file, 4, { fromEnd: true })).toEqual({
      bytes: Buffer.from('cdef'),
      truncated: true,
    });
    expect(await readRegularFileAsync(file, 10, { fromEnd: true })).toEqual({
      bytes: Buffer.from('abcdef'),
      truncated: false,
    });
  });

  it('does not open a FIFO', async () => {
    const { fifo, opened } = waitingFifo();
    expect(readRegularFile(fifo, 10)).toBeNull();
    expect(await readRegularFileAsync(fifo, 10)).toBeNull();
    expect(await opened()).toBe(false);
  });
});
