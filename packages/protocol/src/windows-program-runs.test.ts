import { createRequire } from 'node:module';
import type * as Koffi from 'koffi';
import { afterEach, expect, it, vi } from 'vitest';

const koffi = createRequire(import.meta.url)('koffi') as typeof Koffi;

const SYNCHRONIZE = 0x100000;

afterEach(() => {
  vi.restoreAllMocks();
});

function mockWindows(calls: Record<string, (...args: never[]) => unknown>) {
  const func = (signature: string) =>
    Object.entries(calls).find(([name]) => signature.includes(` ${name}(`))?.[1];
  vi.spyOn(koffi, 'load').mockReturnValue({ func } as unknown as ReturnType<typeof koffi.load>);
  vi.spyOn(koffi, 'struct').mockReturnValue('uint32' as never);
  vi.resetModules();
  return import('./windows.ts');
}

it('uses the parent and name from the Windows snapshot taken while the id is pinned', async () => {
  const closed: number[] = [];
  let pinned = false;
  let snapshot = 0;
  let index = 0;
  const next = (_handle: number, entry: object) => {
    const rows = pinned
      ? [
          { th32ProcessID: 20, th32ParentProcessID: 1, szExeFile: 'node.exe' },
          { th32ProcessID: 21, th32ParentProcessID: 20, szExeFile: 'agy.exe' },
        ]
      : [{ th32ProcessID: 20, th32ParentProcessID: 10, szExeFile: 'sh.exe' }];
    const row = rows[index++];
    if (!row) return 0;
    Object.assign(entry, row);
    return 1;
  };
  const { windowsProcessesWithStartTimes, windowsProgramsAtStop } = await mockWindows({
    CreateToolhelp32Snapshot: () => {
      index = 0;
      return ++snapshot;
    },
    Process32FirstW: next,
    Process32NextW: next,
    OpenProcess: () => {
      pinned = true;
      return 7;
    },
    GetProcessTimes: (_handle: number, start: Buffer) => start.writeBigUInt64LE(30n),
    CloseHandle: (handle: number) => {
      if (handle === 7) pinned = false;
      closed.push(handle);
    },
  });
  expect(windowsProcessesWithStartTimes()).toEqual([
    { pid: 20, ppid: 1, name: 'node', started: '30' },
    { pid: 21, ppid: 20, name: 'agy', started: undefined },
  ]);
  expect(closed).toEqual([1, 2, 7]);
  expect(windowsProgramsAtStop()).toEqual([{ pid: 20, ppid: 1, started: '30' }]);
});

it('distinguishes Windows job nonmembers from failed identity and membership checks', async () => {
  const { windowsSessionJob } = await mockWindows({
    CreateJobObjectW: () => 1,
    OpenProcess: (_access: number, _inherit: number, pid: number) => pid,
    GetProcessTimes: (_handle: number, start: Buffer) => start.writeBigUInt64LE(10n),
    IsProcessInJob: (handle: number, _job: number, result: Int32Array) => {
      result[0] = Number(handle === 20);
      return Number(handle !== 22);
    },
    GetExitCodeProcess: (_handle: number, code: Uint32Array) => {
      code[0] = 259;
      return 1;
    },
    WaitForSingleObject: () => 258,
    AssignProcessToJobObject: () => 1,
    CloseHandle: vi.fn(),
  });
  const job = windowsSessionJob();
  try {
    expect(job.membership(20, '10')).toBe(true);
    expect(job.membership(21, '10')).toBe(false);
    expect(job.membership(21, undefined)).toBe(false);
    expect(job.membership(22, '10')).toBeNull();
    expect(job.membership(0, undefined)).toBeNull();
    expect(job.membership(21, '9')).toBeNull();
    expect(job.includes(20, '9')).toBe(false);
    expect(job.add(21, '10')).toBe(true);
  } finally {
    job.close();
  }
  expect(job.membership(21, '10')).toBeNull();
});

it.each([
  ['running', 259, 258, true],
  ['exiting before the signal', 0, 258, false],
  ['exited with code 259', 259, 0, false],
  ['unreadable exit code', null, 258, false],
  ['failed wait', 259, 0xffffffff, false],
] as const)(
  'checks Windows job liveness on the same handle (%s)',
  async (_state, exit, wait, live) => {
    const opened: number[] = [];
    const closed: number[] = [];
    const { windowsSessionJob } = await mockWindows({
      CreateJobObjectW: () => 99,
      OpenProcess: (access: number) => opened.push(access),
      GetProcessTimes: (handle: number, start: Buffer) => {
        expect(handle).toBe(1);
        return start.writeBigUInt64LE(10n);
      },
      IsProcessInJob: (handle: number, _job: number, result: Int32Array) => {
        expect(handle).toBe(1);
        result[0] = 1;
        return 1;
      },
      GetExitCodeProcess: (handle: number, code: Uint32Array) => {
        expect(handle).toBe(1);
        if (exit === null) return 0;
        code[0] = exit;
        return 1;
      },
      WaitForSingleObject: (handle: number, timeout: number) => {
        expect([handle, timeout]).toEqual([1, 0]);
        return wait;
      },
      CloseHandle: (handle: number) => closed.push(handle),
    });
    const job = windowsSessionJob();
    try {
      expect(job.includes(20, '10')).toBe(live);
      expect(opened).toHaveLength(1);
      expect(opened[0]! & SYNCHRONIZE).toBe(SYNCHRONIZE);
    } finally {
      job.close();
    }
    expect(closed).toEqual([1, 99]);
  },
);

it('allows a Windows snapshot membership check only while the matching handle is open', async () => {
  let open = false;
  let snapshot = 0;
  let index = 0;
  const next = (_handle: number, entry: object) => {
    if (++index > snapshot) return 0;
    Object.assign(entry, {
      th32ProcessID: 20 + index,
      th32ParentProcessID: 1,
      szExeFile: 'agy.exe',
    });
    return 1;
  };
  const { windowsProcessesWithStartTimes } = await mockWindows({
    CreateToolhelp32Snapshot: () => {
      index = 0;
      return ++snapshot;
    },
    Process32FirstW: next,
    Process32NextW: next,
    OpenProcess: () => {
      open = true;
      return 7;
    },
    GetProcessTimes: () => 0,
    CloseHandle: (handle: number) => {
      if (handle === 7) open = false;
    },
  });
  const checked: number[] = [];
  const rows = windowsProcessesWithStartTimes(({ pid }) => {
    expect(open).toBe(true);
    checked.push(pid);
  });
  expect(rows.map((row) => row.pid)).toEqual([21, 22]);
  expect(checked).toEqual([21]);
  expect(open).toBe(false);
});

it('reads Windows job totals and live counts together and distinguishes an unavailable count', async () => {
  let active = 3;
  const { windowsSessionJob } = await mockWindows({
    CreateJobObjectW: () => 99,
    QueryInformationJobObject: (job: number, kind: number, data: Buffer, size: number) => {
      expect([job, kind, size]).toEqual([99, 1, 48]);
      if (active < 0) return 0;
      data.writeUInt32LE(7, 36);
      data.writeUInt32LE(active, 40);
      return 1;
    },
    CloseHandle: vi.fn(),
  });
  const job = windowsSessionJob();
  try {
    expect(job.counts()).toEqual({ total: 7, active: 3 });
    expect(job.remain()).toBe(true);
    active = 0;
    expect(job.remain()).toBe(false);
    active = -1;
    expect(job.counts()).toBeNull();
    expect(() => job.remain()).toThrow('Could not check the session job');
  } finally {
    job.close();
  }
  active = 1;
  expect(job.counts()).toBeNull();
});

it.each([
  { exit: 'has exit code 0 before its exit is signaled', code: 0, signaled: false, runs: false },
  { exit: 'has exit code 259 and no signal', code: 259, signaled: false, runs: true },
  { exit: 'exited with code 259', code: 259, signaled: true, runs: false },
  { exit: 'has exit code 259 and denies a wait', code: 259, signaled: null, runs: true },
])('says $runs for a program that $exit', async ({ code, signaled, runs }) => {
  const opened: number[] = [];
  const closed: number[] = [];
  const calls: Record<string, (...args: never[]) => unknown> = {
    OpenProcess: (access: number) => {
      if (access & SYNCHRONIZE && signaled === null) return 0;
      return opened.push(access);
    },
    CloseHandle: (handle: number) => closed.push(handle),
    GetProcessTimes: (_handle: number, start: Buffer) => start.writeBigUInt64LE(10n),
    GetExitCodeProcess: (_handle: number, out: Uint32Array) => {
      out[0] = code;
      return 1;
    },
    WaitForSingleObject: (_handle: number, timeout: number) => {
      expect(timeout).toBe(0);
      return signaled ? 0 : 258;
    },
  };
  const { windowsProgramRuns } = await mockWindows(calls);

  expect(windowsProgramRuns(7, '10')).toBe(runs);
  expect(closed.toSorted()).toEqual(opened.map((_access, index) => index + 1));
});
