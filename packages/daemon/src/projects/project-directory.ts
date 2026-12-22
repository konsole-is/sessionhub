import { closeSync, constants, fstatSync, openSync, type BigIntStats } from 'node:fs';
import { createRequire } from 'node:module';
import { toNamespacedPath } from 'node:path';
import type * as Koffi from 'koffi';

const native = () => createRequire(import.meta.url)('koffi') as typeof Koffi;

function posixApi() {
  const koffi = native();
  const libc = koffi.load(null);
  const open = libc.func('int openat(int, str, int, ...)');
  const mode = process.platform === 'darwin' ? 'uint16' : 'uint32';
  const mkdir = libc.func(`int mkdirat(int, str, ${mode})`);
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
    source: (fd: number, name: string) =>
      checked(
        open(fd, name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | cloexec),
      ),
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
  const read = kernel.func(
    'int __stdcall ReadFile(intptr, _Out_ uint8_t *, uint32, _Out_ uint32 *, void *)',
  );
  const close = kernel.func('int __stdcall CloseHandle(intptr)');
  const open = kernel.func(
    'intptr __stdcall CreateFileW(str16, uint32, uint32, void *, uint32, uint32, intptr)',
  );
  const info = kernel.func('int __stdcall GetFileInformationByHandle(intptr, _Out_ uint8 *)');
  const infoEx = kernel.func(
    'int __stdcall GetFileInformationByHandleEx(intptr, int, _Out_ uint8 *, uint32)',
  );
  const setInfo = kernel.func(
    'int __stdcall SetFileInformationByHandle(intptr, int, const uint8 *, uint32)',
  );
  const volumeInfo = kernel.func(
    'int __stdcall GetVolumeInformationByHandleW(intptr, void *, uint32, void *, void *, void *, _Out_ uint16 *, uint32)',
  );
  const shareRead = 1;
  const shareWrite = 2;
  const shareDelete = 4;
  const readAttributes = 0x80;
  const writeAttributes = 0x100;
  const readOnly = 1;
  const openReparsePoint = 0x00200000;
  const openExisting = 3;
  const backupSemantics = 0x02000000;
  function identity(handle: number, volume: bigint, id: bigint, size: bigint, details: Buffer) {
    // ReFS needs the full 128-bit file ID alongside the volume serial number.
    const fileIdInfo = 18;
    const data = Buffer.alloc(24);
    if (infoEx(handle, fileIdInfo, data, data.length)) return data.toString('hex');
    const name = new Uint16Array(261);
    if (volumeInfo(handle, null, 0, null, null, null, name, name.length)) {
      const fs = String.fromCharCode(...name)
        .split('\0')[0]!
        .toUpperCase();
      if (fs === 'UDF' || fs === 'UDFS') return `${fs}/${volume}/${id}`;
      if (fs === 'FAT' || fs === 'FAT32' || fs === 'EXFAT') {
        // FAT can reuse the file ID when another file takes the same directory slot.
        const created = details.readBigUInt64LE(4);
        const modified = details.readBigUInt64LE(20);
        return `${fs}/${volume}/${id}/${size}/${created}/${modified}`;
      }
    }
    throw new Error('Cannot verify project file identity.');
  }
  function pathIdentity(path: string, expected: BigIntStats) {
    const handle = open(
      toNamespacedPath(path),
      readAttributes,
      shareRead | shareWrite | shareDelete,
      null,
      openExisting,
      backupSemantics | openReparsePoint,
      0,
    ) as number;
    if (handle === -1) throw new Error('Cannot inspect project file.');
    try {
      return checkedInfo(handle, expected).id;
    } finally {
      close(handle);
    }
  }
  function relativeFile(root: number, name: string, mode: 'read' | 'create' | 'permissions') {
    const genericWrite = 0x40000000;
    const readData = 0x01;
    const synchronize = 0x00100000;
    const caseInsensitive = 0x40;
    const fileOpen = 1;
    const createNew = 2;
    const nonDirectoryFile = 0x40;
    const synchronousIoNonAlert = 0x20;
    const writeThrough = 0x02;
    const length = Buffer.byteLength(name, 'utf16le');
    if (
      !length ||
      length > 65532 ||
      /[\\/:]/.test(name) ||
      name.includes('\0') ||
      name === '.' ||
      name === '..'
    )
      throw new Error('Invalid project file name.');
    const output = [0];
    const existing = mode !== 'create';
    const sharing = mode === 'permissions' ? shareRead | shareWrite | shareDelete : shareRead;
    const access =
      mode === 'permissions' ? readAttributes | writeAttributes : readData | readAttributes;
    const status = create(
      output,
      (existing ? access : genericWrite) | synchronize,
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
      existing ? 0 : readOnly,
      existing ? sharing : 0,
      existing ? fileOpen : createNew,
      nonDirectoryFile | synchronousIoNonAlert | (existing ? openReparsePoint : writeThrough),
      null,
      0,
    );
    if (status !== 0) throw new Error('Cannot open project file: ' + status);
    return output[0]!;
  }
  function checkedInfo(handle: number, expected: BigIntStats, checkSize = true) {
    const data = Buffer.alloc(52);
    if (!info(handle, data)) throw new Error('Cannot verify project file.');
    const flags = data.readUInt32LE(0);
    const directory = 0x10;
    const reparsePoint = 0x400;
    const volume = BigInt(data.readUInt32LE(28));
    const size = (BigInt(data.readUInt32LE(32)) << 32n) | BigInt(data.readUInt32LE(36));
    const links = data.readUInt32LE(40);
    const id = (BigInt(data.readUInt32LE(44)) << 32n) | BigInt(data.readUInt32LE(48));
    if (
      flags & reparsePoint ||
      Boolean(flags & directory) !== expected.isDirectory() ||
      volume !== BigInt.asUintN(32, expected.dev) ||
      id !== BigInt.asUintN(64, expected.ino) ||
      (expected.isFile() && (links !== 1 || (checkSize && size !== expected.size)))
    )
      throw new Error('Project file changed.');
    return { id: identity(handle, volume, id, size, data), flags };
  }
  function checkedFile(
    root: number,
    name: string,
    expected: BigIntStats,
    id: string,
    mode: 'read' | 'replace' | 'restore',
  ) {
    const handle = relativeFile(root, name, mode === 'read' ? 'read' : 'permissions');
    try {
      const current = checkedInfo(handle, expected, mode !== 'restore');
      if (current.id !== id) throw new Error('Project file changed.');
      return { handle, flags: current.flags };
    } catch (error) {
      close(handle);
      throw error;
    }
  }
  async function transfer(operation: 'read' | 'write', handle: number, bytes: Buffer) {
    if (!bytes.length) return;
    const count = [0];
    const fn = operation === 'read' ? read : write;
    const ok = await new Promise<number>((resolve, reject) => {
      fn.async(handle, bytes, bytes.length, count, null, (err: Error | null, result: number) =>
        err ? reject(err) : resolve(result),
      );
    });
    if (!ok || count[0] !== bytes.length)
      throw new Error('Incomplete project file ' + operation + '.');
  }
  return {
    close,
    pathIdentity,
    setReadOnly(root: number, name: string, expected: BigIntStats, id: string, enabled: boolean) {
      const { handle, flags } = checkedFile(
        root,
        name,
        expected,
        id,
        enabled ? 'restore' : 'replace',
      );
      try {
        const normal = 0x80;
        const basicInfo = 0;
        const attributes = enabled ? (flags & ~normal) | readOnly : flags & ~readOnly || normal;
        // Zero timestamps leave the file times unchanged in FILE_BASIC_INFO.
        const data = Buffer.alloc(40);
        data.writeUInt32LE(attributes >>> 0, 32);
        if (!setInfo(handle, basicInfo, data, data.length))
          throw new Error('Cannot update project file permissions.');
      } finally {
        close(handle);
      }
    },
    directory(path: string, expected: BigIntStats) {
      const id = pathIdentity(path, expected);
      // Attribute-only access would not enforce the sharing restrictions.
      const listDirectory = 0x01;
      const traverse = 0x20;
      const handle = open(
        toNamespacedPath(path),
        listDirectory | traverse | readAttributes,
        // Renaming a child needs write sharing. Deny delete sharing to pin this directory.
        shareRead | shareWrite,
        null,
        openExisting,
        backupSemantics | openReparsePoint,
        0,
      ) as number;
      if (handle === -1) throw new Error('Cannot pin project directory.');
      try {
        if (checkedInfo(handle, expected).id !== id) throw new Error('Project directory changed.');
        return handle;
      } catch (error) {
        close(handle);
        throw error;
      }
    },
    create(root: number, name: string) {
      return relativeFile(root, name, 'create');
    },
    async readFile(root: number, name: string, expected: BigIntStats, id: string) {
      const { handle } = checkedFile(root, name, expected, id, 'read');
      try {
        const bytes = Buffer.alloc(Number(expected.size));
        await transfer('read', handle, bytes);
        if (checkedInfo(handle, expected).id !== id) throw new Error('Project file changed.');
        return bytes;
      } finally {
        close(handle);
      }
    },
    write: (handle: number, bytes: Buffer) => transfer('write', handle, bytes),
  };
}

let posix: ReturnType<typeof posixApi> | undefined;
let windows: ReturnType<typeof windowsApi> | undefined;

export function fileIdentity(path: string, info: BigIntStats): string {
  if (process.platform === 'win32') return (windows ??= windowsApi()).pathIdentity(path, info);
  return `${info.dev}/${info.ino}`;
}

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
