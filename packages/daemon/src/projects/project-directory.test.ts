import { type BigIntStats, lstatSync } from 'node:fs';
import { createRequire } from 'node:module';
import type * as Koffi from 'koffi';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const koffi = createRequire(import.meta.url)('koffi') as typeof Koffi;
const bind = vi.fn();

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(koffi, 'load').mockReturnValue({ func: bind } as unknown as ReturnType<
    typeof koffi.load
  >);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  bind.mockReset();
});

async function windowsDirectory(fileSystem?: string) {
  const { pinDirectory } = await import('./project-directory.ts');
  const expected = {
    dev: 2n,
    ino: 7n,
    isDirectory: () => true,
    isFile: () => false,
  } as BigIntStats;
  let next = 0;
  const close = vi.fn();
  const setInfo = vi.fn(() => 1);
  const file = { size: 0, created: 1n, modified: 1n };
  bind.mockImplementation((signature: string, method?: string) => {
    if (method === 'NtCreateFile')
      return (out: number[], ...args: unknown[]) => {
        if (args[0] === (0x00100000 | 0x80 | 0x01)) {
          expect(args[5]).toBe(1);
          return -1;
        }
        if (args[5] !== 7 || args[0] !== (0x00100000 | 0x80 | 0x100)) return -1;
        out[0] = 3;
        return 0;
      };
    if (signature.includes('CreateFileW')) return () => ++next;
    if (signature.includes('CloseHandle')) return close;
    if (signature.includes('SetFileInformationByHandle')) return setInfo;
    if (signature.includes('GetVolumeInformationByHandleW'))
      return (...args: unknown[]) => {
        const name = args[6] as Uint16Array;
        expect(args[7]).toBe(name.length);
        name.set(Array.from(fileSystem ?? '', (letter) => letter.charCodeAt(0)));
        return 1;
      };
    if (signature.includes('GetFileInformationByHandleEx'))
      return (handle: number, kind: number, data: Buffer, size: number) => {
        expect(kind).toBe(18);
        expect(size).toBe(24);
        if (fileSystem && fileSystem !== 'NTFS') return 0;
        data.writeBigUInt64LE(2n, 0);
        data.writeBigUInt64LE(7n, 8);
        data.writeBigUInt64LE(fileSystem === 'NTFS' ? 0n : BigInt(handle), 16);
        return 1;
      };
    if (signature.includes('GetFileInformationByHandle'))
      return (handle: number, data: Buffer) => {
        data.writeUInt32LE(handle === 3 ? 0x20 : 0x10, 0);
        if (handle === 3) {
          data.writeUInt32LE(file.size, 36);
          data.writeBigUInt64LE(file.created, 4);
          data.writeBigUInt64LE(file.modified, 20);
        }
        data.writeUInt32LE(2, 28);
        data.writeUInt32LE(1, 40);
        data.writeUInt32LE(7, 48);
        return 1;
      };
    return vi.fn();
  });
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }));
  return { pin: () => pinDirectory('C:\\work', expected), close, setInfo, file };
}

it('rejects directories with matching low file IDs but different ReFS identities', async () => {
  const { pin, close } = await windowsDirectory();
  expect(pin).toThrow(/changed/);
  expect(close).toHaveBeenCalledTimes(2);
});

it.each(['FAT', 'FAT32', 'exFAT', 'UDF', 'UDFS'])(
  'accepts verified legacy IDs on %s',
  async (fs) => {
    const { pin, close } = await windowsDirectory(fs);
    pin().close();
    expect(close).toHaveBeenCalledTimes(2);
  },
);

it.each(['ReFS', 'CDFS', 'unknown'])('refuses a missing full file ID on %s', async (fs) => {
  const { pin, close } = await windowsDirectory(fs);
  expect(pin).toThrow(/identity/);
  expect(close).toHaveBeenCalledTimes(1);
});

const regular = {
  dev: 2n,
  ino: 7n,
  size: 0n,
  isDirectory: () => false,
  isFile: () => true,
} as BigIntStats;

it.each([{ size: 3 }, { created: 2n }, { modified: 2n }])(
  'rejects a reused FAT slot with changed metadata %o during recovery',
  async (change) => {
    const { pin, file, setInfo } = await windowsDirectory('FAT32');
    const directory = pin();
    if (directory.kind !== 'windows') throw new Error('Expected a Windows handle');
    const { handle, api } = directory;
    try {
      const id = api.pathIdentity('C:\\work\\plan.md', regular);
      Object.assign(file, change);
      expect(() => api.setReadOnly(handle, 'plan.md', regular, id, true)).toThrow(/changed/);
      expect(setInfo).not.toHaveBeenCalled();
    } finally {
      directory.close();
    }
  },
);

it('allows a busy writer during permission recovery but excludes it from snapshot reads', async () => {
  const { pin, setInfo, close, file } = await windowsDirectory('NTFS');
  const directory = pin();
  if (directory.kind !== 'windows') throw new Error('Expected a Windows handle');
  const { handle, api } = directory;
  try {
    const id = api.pathIdentity('C:\\work\\plan.md', regular);
    await expect(api.readFile(handle, 'plan.md', regular, id)).rejects.toThrow(/Cannot open/);
    file.size = 12;
    expect(() => api.setReadOnly(handle, 'plan.md', regular, 'different', true)).toThrow(/changed/);
    expect(setInfo).not.toHaveBeenCalled();
    api.setReadOnly(handle, 'plan.md', regular, id, true);
    const basic = Buffer.alloc(40);
    basic.writeUInt32LE(0x21, 32);
    expect(setInfo).toHaveBeenCalledWith(3, 0, basic, 40);
    expect(close).toHaveBeenCalledWith(3);
  } finally {
    directory.close();
  }
});

it('declares the macOS mkdirat mode with the width of Darwin mode_t', async () => {
  const { pinDirectory } = await import('./project-directory.ts');
  const path = process.cwd();
  const stats = lstatSync(path, { bigint: true });
  bind.mockReturnValue(() => -1);
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
  expect(() => pinDirectory(path, stats, { fd: 0, name: 'child' })).toThrow();
  expect(bind).toHaveBeenCalledWith('int mkdirat(int, str, uint16)');
});
