import { createRequire } from 'node:module';
import type * as Koffi from 'koffi';

function load() {
  const koffi = createRequire(import.meta.url)('koffi') as typeof Koffi;
  const libc = koffi.load('/usr/lib/libSystem.B.dylib');
  const libproc = koffi.load('/usr/lib/libproc.dylib');
  return {
    sysctl: libc.func('int sysctl(int*, unsigned int, void*, size_t*, void*, size_t)'),
    kqueue: libc.func('int kqueue(void)'),
    close: libc.func('int close(int)'),
    events: libc.func('int kevent64(int, void*, int, void*, int, unsigned int, void*)'),
    pids: libproc.func('int proc_listallpids(void*, int)'),
    children: libproc.func('int proc_listchildpids(int, void*, int)'),
    pidinfo: libproc.func('int proc_pidinfo(int, int, uint64_t, void*, int)'),
  };
}

let api: ReturnType<typeof load> | undefined;
const CTL_KERN = 1;
const KERN_PROCARGS2 = 49;
const PROC_PIDT_BSDINFOWITHUNIQID = 18;
const SZOMB = 5;

/** The id of every macOS process, or an empty list if the system did not list them. */
export function macProcessIds(): number[] {
  api ??= load();
  let ids = new Int32Array(2048);
  for (;;) {
    const count = api.pids(ids, ids.byteLength) as number;
    // A full buffer can mean that macOS left out the processes that did not fit.
    if (count < ids.length) return [...ids.subarray(0, Math.max(0, count))];
    ids = new Int32Array(ids.length * 2);
  }
}

/** macOS process details, or undefined if unreadable. Start time is in microseconds. */
export function macProcessInfo(pid: number):
  | {
      ppid: number;
      name?: string;
      pgid?: number;
      tpgid?: number;
      started: string;
      zombie?: boolean;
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
  const tpgid = info.readInt32LE(112);
  const name =
    info.toString('utf8', 64, 96).split('\0')[0] || info.toString('utf8', 48, 64).split('\0')[0];
  return {
    ppid: info.readUInt32LE(16),
    ...(name && { name }),
    pgid: info.readUInt32LE(100),
    ...(tpgid > 0 && { tpgid }),
    started: String(seconds * 1_000_000n + micros),
    zombie: info.readUInt32LE(4) === SZOMB,
    uniqueId: info.readBigUInt64LE(152),
    parentId: info.readBigUInt64LE(160),
  };
}

function processParameters(pid: number) {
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
  const argv = start;
  for (let left = data.readInt32LE(); left > 0; left--) {
    start = data.indexOf(0, start) + 1;
    if (!start) return undefined;
  }
  return { data, argv, environment: start };
}

/** Includes argv[0]. Returns undefined if the process arguments are unreadable. */
export function macProcessArgs(pid: number): string[] | undefined {
  const params = processParameters(pid);
  if (!params || params.argv === params.environment) return undefined;
  return params.data.toString('utf8', params.argv, params.environment - 1).split('\0');
}

/** On macOS, returns the NAME=value entry for a prefix of the form NAME=, if readable. */
export function macProcessVariable(pid: number, prefix: string): string | undefined {
  const params = processParameters(pid);
  return params?.data
    .toString('utf8', params.environment)
    .split('\0')
    .find((entry) => entry.startsWith(prefix));
}

const EVFILT_PROC = -5;
const EV_ADD = 1;
const EV_DELETE = 2;
const EV_CLEAR = 0x20;
const NOTE_FORK = 0x40000000;
const NOTE_EXIT = 0x80000000;
const EVENT_SIZE = 48;
// Koffi borrows the timespec pointer until the asynchronous kevent64 call returns.
const FORK_WAIT_TIMEOUT = new BigInt64Array([0n, 250_000_000n]);

type ObserveChild = (pid: number, parentId: bigint) => bigint | undefined;
type Watch = { uniqueId: bigint; observe: ObserveChild };
const watches = new Map<number, Watch>();
let queue = -1;
let waiting = false;

function change(pid: number, uniqueId: bigint, flags: number) {
  const event = Buffer.alloc(EVENT_SIZE);
  event.writeBigUInt64LE(BigInt(pid));
  event.writeInt16LE(EVFILT_PROC, 8);
  event.writeUInt16LE(flags, 10);
  event.writeUInt32LE(NOTE_FORK + NOTE_EXIT, 12);
  event.writeBigUInt64LE(uniqueId, 24);
  return api!.events(queue, event, 1, null, 0, 0, null) === 0;
}

function follow(pid: number, watch: Watch) {
  if (watches.get(pid)?.uniqueId === watch.uniqueId) return;
  if (!change(pid, watch.uniqueId, EV_ADD | EV_CLEAR)) return;
  watches.set(pid, watch);
  discover(pid, watch);
}

function discover(pid: number, watch: Watch) {
  // Darwin coalesces fork notifications and does not support NOTE_TRACK.
  let children = new Int32Array(32);
  for (;;) {
    const count = api!.children(pid, children, children.byteLength) as number;
    if (count < 0) return;
    if (count < children.length) {
      for (const child of children.subarray(0, count)) {
        const uniqueId = watch.observe(child, watch.uniqueId);
        if (uniqueId) follow(child, { uniqueId, observe: watch.observe });
      }
      return;
    }
    children = new Int32Array(children.length * 2);
  }
}

// One outstanding wait serves all terminals. The timeout releases the descriptor
// after the last watch closes without closing it under an asynchronous native call.
function waitForForks() {
  if (waiting || queue < 0) return;
  if (!watches.size) {
    api!.close(queue);
    queue = -1;
    return;
  }
  const events = Buffer.alloc(EVENT_SIZE * 64);
  waiting = true;
  api!.events.async(
    queue,
    null,
    0,
    events,
    64,
    0,
    FORK_WAIT_TIMEOUT,
    (error: Error | null, count: number) => {
      waiting = false;
      if (error || count < 0) {
        setTimeout(waitForForks, 100).unref();
        return;
      }
      for (let offset = 0; offset < count * EVENT_SIZE; offset += EVENT_SIZE) {
        const pid = Number(events.readBigUInt64LE(offset));
        const watch = watches.get(pid);
        if (!watch || watch.uniqueId !== events.readBigUInt64LE(offset + 24)) continue;
        const flags = events.readUInt32LE(offset + 12);
        if (flags & NOTE_FORK) discover(pid, watch);
        if (flags & NOTE_EXIT) watches.delete(pid);
      }
      waitForForks();
    },
  );
}

/** Return a child's unique ID to follow its forks. Call the result when the session ends. */
export function watchMacForks(pid: number, uniqueId: bigint, observe: ObserveChild) {
  api ??= load();
  if (queue < 0) queue = api.kqueue();
  if (queue < 0) throw new Error('Could not watch macOS process creation.');
  follow(pid, { uniqueId, observe });
  waitForForks();
  return () => {
    for (const [child, watch] of watches) {
      if (watch.observe !== observe) continue;
      change(child, watch.uniqueId, EV_DELETE);
      watches.delete(child);
    }
  };
}
