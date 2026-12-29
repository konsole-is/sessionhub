import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { waitingFifo } from '../../test/helpers.ts';
import { matchingLinesFromEnd, readRegularFile, readRegularFileAsync } from './regular-file.ts';

describe('matchingLinesFromEnd', () => {
  it('finds a split token and emits each matching record once, newest first', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-read-')), 'a.txt');
    const tail = 'ken\nother\nnew token token\n';
    const split = 'to' + tail.padEnd(128 * 1024, 'x');
    writeFileSync(file, 'token one\n\ntoken two\n' + split);
    const matches = [...matchingLinesFromEnd(file, 200_000, 'token')];
    expect(matches.map(String)).toEqual(['new token token', 'token', 'token two', 'token one']);
  });

  it('drops the oldest partial line even if its suffix matches', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-read-')), 'a.txt');
    writeFileSync(file, 'cut token\nwhole token');
    expect([...matchingLinesFromEnd(file, 18, 'token')].map(String)).toEqual(['whole token']);
  });
});

describe('readRegularFile', () => {
  it('reads the start of a file, or its end', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-read-')), 'a.txt');
    writeFileSync(file, 'abcdef');
    expect(readRegularFile(file, 4)).toEqual({ bytes: Buffer.from('abcd'), truncated: true });
    expect(readRegularFile(file, 4, { fromEnd: true })).toEqual({
      bytes: Buffer.from('cdef'),
      truncated: true,
    });
    expect(readRegularFile(file, 2, { fromEnd: true, endAt: 4 })).toEqual({
      bytes: Buffer.from('cd'),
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
