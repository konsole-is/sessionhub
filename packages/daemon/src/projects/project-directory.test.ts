import { type BigIntStats, lstatSync } from 'node:fs';
import { createRequire } from 'node:module';
import type * as Koffi from 'koffi';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { pinDirectory } from './project-directory.ts';

const koffi = createRequire(import.meta.url)('koffi') as typeof Koffi;
const bind = vi.fn();

beforeEach(() => {
  vi.spyOn(koffi, 'load').mockReturnValue({ func: bind } as unknown as ReturnType<
    typeof koffi.load
  >);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  bind.mockReset();
});

it('rejects directories with matching low file IDs but different ReFS identities', () => {
  const expected = {
    dev: 2n,
    ino: 7n,
    isDirectory: () => true,
    isFile: () => false,
  } as BigIntStats;
  let next = 0;
  const close = vi.fn();
  bind.mockImplementation((signature: string) => {
    if (signature.includes('CreateFileW')) return () => ++next;
    if (signature.includes('CloseHandle')) return close;
    if (signature.includes('GetFileInformationByHandleEx'))
      return (handle: number, kind: number, data: Buffer, size: number) => {
        expect(kind).toBe(18);
        expect(size).toBe(24);
        data.writeBigUInt64LE(2n, 0);
        data.writeBigUInt64LE(7n, 8);
        data.writeBigUInt64LE(BigInt(handle), 16);
        return 1;
      };
    if (signature.includes('GetFileInformationByHandle'))
      return (_handle: number, data: Buffer) => {
        data.writeUInt32LE(0x10, 0);
        data.writeUInt32LE(2, 28);
        data.writeUInt32LE(7, 48);
        return 1;
      };
    return vi.fn();
  });
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }));
  expect(() => pinDirectory('C:\\work', expected)).toThrow(/changed/);
  expect(close).toHaveBeenCalledTimes(2);
});

it('declares the macOS mkdirat mode with the width of Darwin mode_t', () => {
  const path = process.cwd();
  const stats = lstatSync(path, { bigint: true });
  bind.mockReturnValue(() => -1);
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
  expect(() => pinDirectory(path, stats, { fd: 0, name: 'child' })).toThrow();
  expect(bind).toHaveBeenCalledWith('int mkdirat(int, str, uint16)');
});
