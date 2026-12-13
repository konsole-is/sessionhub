import { describe, expect, it } from 'vitest';
import { ancestors, parentOf } from './process-tree.ts';

describe.runIf(process.platform === 'linux')('process tree', () => {
  it('reads the parent of a process', () => {
    expect(parentOf(process.pid)).toBe(process.ppid);
  });

  it('lists ancestors nearest first, without init', () => {
    const chain = ancestors(process.pid);
    expect(chain.slice(0, 2)).toEqual([process.pid, process.ppid]);
    expect(chain).not.toContain(1);
  });

  it('returns null for a process that does not exist', () => {
    expect(parentOf(2 ** 22 + 1)).toBeNull();
  });
});
