import { spawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import * as protocol from '@sessionhub/protocol/node';
import { ancestry, processFromProc, processesFromPs } from './process-tree.ts';

/** The name and the arguments of a program that waits. */
const WAITING: [string, string[]] =
  process.platform === 'win32' ? ['ping', ['-n', '30', '127.0.0.1']] : ['sleep', ['30']];

/** Runs `fn` with the pid of a waiting child of this process. */
async function withChild(fn: (pid: number) => void): Promise<void> {
  const child = spawn(...WAITING);
  try {
    await new Promise((resolve) => child.once('spawn', resolve));
    fn(child.pid!);
  } finally {
    child.kill('SIGKILL');
  }
}

describe('ancestry', () => {
  it('lists ancestors nearest first, without init, with their names', async () => {
    await withChild((pid) => {
      const { pids, names } = ancestry(pid);
      expect(pids.slice(0, 2)).toEqual([pid, process.pid]);
      expect(pids).not.toContain(1);
      expect(names).toHaveLength(pids.length);
      expect(names[0]?.toLowerCase()).toBe(WAITING[0]);
    });
  });

  it('stops at the limit', () => {
    expect(ancestry(process.pid, 1).pids).toEqual([process.pid]);
  });

  it('keeps the agent and its terminal shell in a macOS hook when ps fails', () => {
    const platform = process.platform;
    const read = vi.spyOn(protocol, 'macProcessInfo').mockImplementation((pid) => {
      if (pid === 103) return { ppid: 102, name: 'claude', started: '3' };
      if (pid === 102) return { ppid: 1, name: 'sh', started: '2' };
    });
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      vi.stubEnv('PATH', process.execPath);
      expect(ancestry(103)).toEqual({ pids: [103, 102], names: ['claude', 'sh'] });
      read.mockImplementationOnce(() => {
        throw new Error('native process lookup unavailable');
      });
      expect(ancestry(103)).toEqual({ pids: [103], names: [''] });
    } finally {
      vi.unstubAllEnvs();
      Object.defineProperty(process, 'platform', { value: platform });
      read.mockRestore();
    }
  });

  it.runIf(process.platform === 'darwin')('finds the real parent without ps on macOS', async () => {
    await withChild((pid) => {
      try {
        vi.stubEnv('PATH', process.execPath);
        expect(ancestry(pid, 2).pids).toEqual([pid, process.pid]);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });
});

describe.skipIf(process.platform === 'win32')('processesFromPs', () => {
  it('maps a process to its parent and its name', async () => {
    await withChild((pid) => {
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
