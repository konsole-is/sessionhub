import { describe, expect, it } from 'vitest';
import { FolderReads } from './folder-reads.ts';

const nextTick = () => new Promise((resolve) => setTimeout(resolve));

/** Starts reads that finish only when the test says so, and records the order of their starts. */
function reads() {
  const line = new FolderReads();
  const started: string[] = [];
  const finish = new Map<string, () => void>();
  const add = (root: string, details = false) => {
    const name = details ? `${root} details` : root;
    const abort = new AbortController();
    const result = line.run({ root, details, signal: abort.signal }, () => {
      started.push(name);
      return new Promise<string>((resolve) => finish.set(name, () => resolve(name)));
    });
    return { result, abort: () => abort.abort(new Error('left')) };
  };
  const end = async (name: string) => {
    finish.get(name)!();
    await nextTick();
  };
  return { line, started, add, end };
}

describe('FolderReads', () => {
  it('reads four folders at a time, in the order that they came', async () => {
    const { started, add, end } = reads();
    for (const root of ['a', 'b', 'c', 'd', 'e', 'f']) void add(root);
    await nextTick();
    expect(started).toEqual(['a', 'b', 'c', 'd']);
    await end('b');
    expect(started).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('reads a preferred folder before the folders that came earlier', async () => {
    const { line, started, add, end } = reads();
    for (const root of ['a', 'b', 'c', 'd', 'e', 'f']) void add(root);
    await nextTick();
    line.prefer(['f']);
    await end('a');
    expect(started.at(-1)).toBe('f');
  });

  it('gives a preferred folder one of the first places when many reads start together', async () => {
    const { line, started, add } = reads();
    line.prefer(['f']);
    for (const root of ['a', 'b', 'c', 'd', 'e', 'f']) void add(root);
    await nextTick();
    expect(started).toEqual(['f', 'a', 'b', 'c']);
  });

  it('reads details one at a time, after the summaries of all folders', async () => {
    const { started, add, end } = reads();
    for (const root of ['a', 'b', 'c', 'd']) void add(root);
    void add('a', true);
    void add('b', true);
    void add('e');
    await nextTick();
    await end('a');
    await end('b');
    await end('c');
    expect(started.slice(4)).toEqual(['e', 'a details']);
    await end('a details');
    expect(started.at(-1)).toBe('b details');
  });

  it('drops an aborted read that waits, and counts one that runs until it ends', async () => {
    const { started, add, end } = reads();
    const [first] = ['a', 'b', 'c', 'd'].map((root) => add(root));
    const waiting = add('e');
    void add('f');
    await nextTick();
    waiting.abort();
    await expect(waiting.result).rejects.toThrow('left');
    first!.abort();
    await expect(first!.result).rejects.toThrow('left');
    expect(started).toEqual(['a', 'b', 'c', 'd']);
    await end('a');
    expect(started).toEqual(['a', 'b', 'c', 'd', 'f']);
  });

  it('goes on after a read that fails', async () => {
    const line = new FolderReads();
    const { signal } = new AbortController();
    const fail = () => Promise.reject(new Error('no folder'));
    for (let i = 0; i < 4; i++)
      await expect(line.run({ root: 'a', details: false, signal }, fail)).rejects.toThrow();
    await expect(line.run({ root: 'b', details: false, signal }, async () => 'read')).resolves.toBe(
      'read',
    );
  });
});
