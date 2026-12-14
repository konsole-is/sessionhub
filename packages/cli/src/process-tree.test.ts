import { describe, expect, it } from 'vitest';
import { ancestors, parentOf, parentsFromPs } from './process-tree.ts';

describe('ancestors', () => {
  it('lists ancestors nearest first, without init', () => {
    const chain = ancestors(process.pid);
    expect(chain.slice(0, 2)).toEqual([process.pid, process.ppid]);
    expect(chain).not.toContain(1);
  });

  it('stops at the limit', () => {
    expect(ancestors(process.pid, 1)).toEqual([process.pid]);
  });
});

describe('parentsFromPs', () => {
  it('maps this process to its parent', () => {
    expect(parentsFromPs().get(process.pid)).toBe(process.ppid);
  });
});

describe.runIf(process.platform === 'linux')('parentOf', () => {
  it('reads the parent of a process', () => {
    expect(parentOf(process.pid)).toBe(process.ppid);
  });

  it('returns null for a process that does not exist', () => {
    expect(parentOf(2 ** 22 + 1)).toBeNull();
  });
});
