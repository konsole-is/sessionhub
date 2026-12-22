import { createRequire } from 'node:module';
import type * as Koffi from 'koffi';

function load() {
  const koffi = createRequire(import.meta.url)('koffi') as typeof Koffi;
  const libc = koffi.load('/usr/lib/libSystem.B.dylib');
  const libproc = koffi.load('/usr/lib/libproc.dylib');
  return {
    sysctl: libc.func('int sysctl(int*, unsigned int, void*, size_t*, void*, size_t)'),
    pidinfo: libproc.func('int proc_pidinfo(int, int, uint64_t, void*, int)'),
  };
}

let api: ReturnType<typeof load> | undefined;
const CTL_KERN = 1;
const KERN_PROCARGS2 = 49;
const PROC_PIDT_BSDINFOWITHUNIQID = 18;

/** The macOS parent and start time in microseconds, or undefined if unreadable. */
export function macProcessInfo(pid: number):
  | {
      ppid: number;
      started: string;
      uniqueId?: bigint;
      parentId?: bigint;
    }
  | undefined {
  api ??= load();
  // Darwin's proc_bsdinfowithuniqid appends proc_uniqidentifierinfo to proc_bsdinfo.
  const info = Buffer.alloc(136 + 56);
  if (api.pidinfo(pid, PROC_PIDT_BSDINFOWITHUNIQID, 0, info, info.length) !== info.length)
    return undefined;
  const seconds = info.readBigUInt64LE(120);
  const micros = info.readBigUInt64LE(128);
  return {
    ppid: info.readUInt32LE(16),
    started: String(seconds * 1_000_000n + micros),
    uniqueId: info.readBigUInt64LE(152),
    parentId: info.readBigUInt64LE(160),
  };
}

/** On macOS, returns the NAME=value entry for a prefix of the form NAME=, if readable. */
export function macProcessVariable(pid: number, prefix: string): string | undefined {
  api ??= load();
  const { sysctl } = api;
  const mib = new Int32Array([CTL_KERN, KERN_PROCARGS2, pid]);
  const size = Buffer.alloc(8);
  if (sysctl(mib, mib.length, null, size, null, 0) !== 0) return undefined;
  const bytes = Buffer.alloc(Number(size.readBigUInt64LE()));
  if (sysctl(mib, mib.length, bytes, size, null, 0) !== 0) return undefined;
  const data = bytes.subarray(0, Number(size.readBigUInt64LE()));
  if (data.length < 5) return undefined;
  // KERN_PROCARGS2 gives argc, the executable path, padding, argv and then the environment.
  let start = data.indexOf(0, 4);
  if (start < 0) return undefined;
  while (data[start] === 0) start++;
  for (let left = data.readInt32LE(); left > 0; left--) {
    start = data.indexOf(0, start) + 1;
    if (!start) return undefined;
  }
  return data
    .toString('utf8', start)
    .split('\0')
    .find((entry) => entry.startsWith(prefix));
}
