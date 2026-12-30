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
