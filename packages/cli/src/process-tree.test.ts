import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { ancestry, processFromProc, processesFromPs } from './process-tree.ts';

/** Runs `fn` with the pid of a `sleep` child of this process. */
async function withSleep(fn: (pid: number) => void): Promise<void> {
  const child = spawn('sleep', ['30']);
  try {
    await new Promise((resolve) => child.once('spawn', resolve));
    fn(child.pid!);
  } finally {
    child.kill('SIGKILL');
  }
}

describe('ancestry', () => {
  it('lists ancestors nearest first, without init, with their names', async () => {
    await withSleep((pid) => {
      const { pids, names } = ancestry(pid);
      expect(pids.slice(0, 2)).toEqual([pid, process.pid]);
      expect(pids).not.toContain(1);
      expect(names).toHaveLength(pids.length);
      expect(names[0]).toBe('sleep');
    });
  });

  it('stops at the limit', () => {
    expect(ancestry(process.pid, 1).pids).toEqual([process.pid]);
  });
});

describe('processesFromPs', () => {
  it('maps a process to its parent and its name', async () => {
    await withSleep((pid) => {
      expect(processesFromPs().get(pid)).toEqual({ parent: process.pid, name: 'sleep' });
    });
  });
});

describe.runIf(process.platform === 'linux')('processFromProc', () => {
  it('reads the parent of a process', () => {
    expect(processFromProc(process.pid)?.parent).toBe(process.ppid);
  });

  it('returns null for a process that does not exist', () => {
    expect(processFromProc(2 ** 22 + 1)).toBeNull();
  });
});
