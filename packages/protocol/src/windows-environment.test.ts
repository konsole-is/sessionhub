import { createRequire } from 'node:module';
import type * as Koffi from 'koffi';
import { afterEach, expect, it, vi } from 'vitest';

const koffi = createRequire(import.meta.url)('koffi') as typeof Koffi;
const marker = 'SESSIONHUB_TERMINAL=current';
const environment = Buffer.from(`NAME=Jón\0${marker}\0\0`, 'utf16le');

afterEach(() => {
  vi.restoreAllMocks();
});

async function readEnvironment(size: bigint) {
  const close = vi.fn();
  let fetched = false;
  const calls: Record<string, (...args: never[]) => unknown> = {
    OpenProcess: () => 7,
    CloseHandle: close,
    NtQueryInformationProcess: (_handle: number, _kind: number, basic: Buffer) => {
      basic.writeBigUInt64LE(0x1000n, 8);
      return 0;
    },
    ReadProcessMemory: (_handle: number, address: bigint, out: Buffer) => {
      if (address === 0x1020n) return out.writeBigUInt64LE(0x2000n);
      if (address === 0x2080n) return out.writeBigUInt64LE(0x3000n);
      if (address === 0x23f0n) return out.writeBigUInt64LE(size);
      if (address === 0x3000n) {
        fetched = true;
        return out.length === environment.length ? environment.copy(out) : 0;
      }
      throw new Error(`Unexpected address ${address}`);
    },
  };
  const func = (signature: string) =>
    Object.entries(calls).find(([name]) => signature.includes(` ${name}(`))?.[1];
  vi.spyOn(koffi, 'load').mockReturnValue({ func } as unknown as ReturnType<typeof koffi.load>);
  vi.spyOn(koffi, 'struct').mockReturnValue('uint32' as never);
  vi.resetModules();
  const { windowsProcessEnvironment } = await import('./windows.ts');
  const result = windowsProcessEnvironment(42);
  expect(close).toHaveBeenCalledExactlyOnceWith(7);
  return { result, fetched };
}

it.each([23_644_589_538_869_400n, 16n * 1024n * 1024n + 2n, 3n, 0n])(
  'treats a Windows environment of %s bytes as unreadable without fetching it',
  async (size) => {
    expect(await readEnvironment(size)).toEqual({ result: null, fetched: false });
  },
);

it('attempts a read at 16 MiB and returns null if the read fails', async () => {
  expect(await readEnvironment(16n * 1024n * 1024n)).toEqual({ result: null, fetched: true });
});

it('reads the terminal marker and Unicode values from a valid environment', async () => {
  const { result } = await readEnvironment(BigInt(environment.length));
  expect(result).toContain('NAME=Jón');
  expect(result).toContain(marker);
});
