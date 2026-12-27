import { createRequire } from 'node:module';
import type * as Koffi from 'koffi';
import { afterEach, expect, it, vi } from 'vitest';

const koffi = createRequire(import.meta.url)('koffi') as typeof Koffi;

const SYNCHRONIZE = 0x100000;

afterEach(() => {
  vi.restoreAllMocks();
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
  const func = (signature: string) =>
    Object.entries(calls).find(([name]) => signature.includes(` ${name}(`))?.[1];
  vi.spyOn(koffi, 'load').mockReturnValue({ func } as unknown as ReturnType<typeof koffi.load>);
  vi.spyOn(koffi, 'struct').mockReturnValue('uint32' as never);
  vi.resetModules();
  const { windowsProgramRuns } = await import('./windows.ts');

  expect(windowsProgramRuns(7, '10')).toBe(runs);
  expect(closed.toSorted()).toEqual(opened.map((_access, index) => index + 1));
});
