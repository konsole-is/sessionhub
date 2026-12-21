import { closeSync, constants, fstatSync, openSync, type BigIntStats } from 'node:fs';
import { createRequire } from 'node:module';
import { toNamespacedPath } from 'node:path';
import type * as Koffi from 'koffi';

const native = () => createRequire(import.meta.url)('koffi') as typeof Koffi;

function posixApi() {
  const koffi = native();
  const libc = koffi.load(null);
  const open = libc.func('int openat(int, str, int, ...)');
  const mkdir = libc.func('int mkdirat(int, str, uint32)');
  const rename = libc.func('int renameat(int, str, int, str)');
  const unlink = libc.func('int unlinkat(int, str, int)');
  const cloexec = process.platform === 'darwin' ? 0x01000000 : 0x80000;
  const removeDir = process.platform === 'darwin' ? 0x80 : 0x200;
  function checked(result: number) {
    if (result === -1) {
      const errno = koffi.errno();
      const code = Object.keys(koffi.os.errno).find((key) => koffi.os.errno[key] === errno);
      throw Object.assign(new Error('Project file operation failed: ' + (code ?? errno)), { code });
    }
    return result;
  }
  return {
    child: (fd: number, name: string) =>
      checked(open(fd, name, constants.O_DIRECTORY | constants.O_NOFOLLOW | cloexec)),
    create: (fd: number, name: string) =>
      checked(
        open(
          fd,
          name,
          constants.O_CREAT |
            constants.O_EXCL |
            constants.O_WRONLY |
            constants.O_NOFOLLOW |
            cloexec,
          'int',
          0o600,
        ),
      ),
    mkdir: (fd: number, name: string) => checked(mkdir(fd, name, 0o700)),
    rename: (fd: number, name: string, dest: number, target: string) =>
      checked(rename(fd, name, dest, target)),
    unlink: (fd: number, name: string, directory: boolean) =>
      checked(unlink(fd, name, directory ? removeDir : 0)),
  };
}

function windowsApi() {
  const koffi = native();
  const kernel = koffi.load('kernel32.dll');
  const nt = koffi.load('ntdll.dll');
  const unicode = koffi.struct({ length: 'uint16', capacity: 'uint16', buffer: 'str16' });
  const attributes = koffi.struct({
    length: 'uint32',
    root: 'intptr',
    name: koffi.pointer(unicode),
    flags: 'uint32',
    security: 'void *',
    quality: 'void *',
  });
  const create = nt.func('__stdcall', 'NtCreateFile', 'int32', [
    koffi.out(koffi.pointer('intptr')),
    'uint32',
    koffi.pointer(attributes),
    'void *',
    'void *',
    'uint32',
    'uint32',
    'uint32',
    'uint32',
    'void *',
    'uint32',
  ]);
  const write = kernel.func(
    'int __stdcall WriteFile(intptr, const uint8_t *, uint32, _Out_ uint32 *, void *)',
  );
  const close = kernel.func('int __stdcall CloseHandle(intptr)');
  const open = kernel.func(
    'intptr __stdcall CreateFileW(str16, uint32, uint32, void *, uint32, uint32, intptr)',
  );
  const info = kernel.func('int __stdcall GetFileInformationByHandle(intptr, _Out_ uint8 *)');
  return {
    close,
    directory(path: string, expected: BigIntStats) {
      // Attribute-only access would not enforce the sharing restrictions.
      const listDirectory = 0x01;
      const traverse = 0x20;
      const readAttributes = 0x80;
      const shareRead = 1;
      const openExisting = 3;
      const backupSemantics = 0x02000000;
      const openReparsePoint = 0x00200000;
      const handle = open(
        toNamespacedPath(path),
        listDirectory | traverse | readAttributes,
        shareRead,
        null,
        openExisting,
        backupSemantics | openReparsePoint,
        0,
      ) as number;
      if (handle === -1) throw new Error('Cannot pin project directory.');
      const data = Buffer.alloc(52);
      const valid = info(handle, data);
      const flags = data.readUInt32LE(0);
      const id = (BigInt(data.readUInt32LE(44)) << 32n) | BigInt(data.readUInt32LE(48));
      if (!valid || !(flags & 0x10) || flags & 0x400 || id !== BigInt.asUintN(64, expected.ino)) {
        close(handle);
        throw new Error('Project file directory changed.');
      }
      return handle;
    },
    create(root: number, name: string) {
      const genericWrite = 0x40000000;
      const synchronize = 0x00100000;
      const caseInsensitive = 0x40;
      const readOnly = 1;
      const createNew = 2;
      const nonDirectoryFile = 0x40;
      const synchronousIoNonAlert = 0x20;
      const writeThrough = 0x02;
      const length = Buffer.byteLength(name, 'utf16le');
      const output = [0];
      const status = create(
        output,
        genericWrite | synchronize,
        {
          length: koffi.sizeof(attributes),
          root,
          name: { length, capacity: length + 2, buffer: name },
          flags: caseInsensitive,
          security: null,
          quality: null,
        },
        Buffer.alloc(16),
        null,
        readOnly,
        0,
        createNew,
        nonDirectoryFile | synchronousIoNonAlert | writeThrough,
        null,
        0,
      );
      if (status !== 0) throw new Error('Cannot create project file: ' + status);
      return output[0]!;
    },
    async write(handle: number, bytes: Buffer) {
      const count = [0];
      const ok = await new Promise<number>((resolve, reject) => {
        write.async(
          handle,
          bytes,
          bytes.length,
          count,
          null,
          (err: Error | null, result: number) => (err ? reject(err) : resolve(result)),
        );
      });
      if (!ok || count[0] !== bytes.length) throw new Error('Incomplete project file write.');
    },
  };
}

let posix: ReturnType<typeof posixApi> | undefined;
let windows: ReturnType<typeof windowsApi> | undefined;

export type PinnedDirectory = ReturnType<typeof pinDirectory>;

export function pinDirectory(
  path: string,
  expected: BigIntStats,
  parent?: { fd: number; name: string },
) {
  if (process.platform === 'win32') {
    const api = (windows ??= windowsApi());
    const handle = api.directory(path, expected);
    return { kind: 'windows' as const, handle, api, close: () => api.close(handle) };
  }
  if (process.platform !== 'darwin' && process.platform !== 'linux')
    throw new Error('Unsupported project file platform.');
  const api = (posix ??= posixApi());
  const fd = parent
    ? api.child(parent.fd, parent.name)
    : openSync(path, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const actual = fstatSync(fd, { bigint: true });
    if (actual.dev !== expected.dev || actual.ino !== expected.ino)
      throw new Error('Project file directory changed.');
    return { kind: 'posix' as const, fd, api, close: () => closeSync(fd) };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
