import { createRequire } from 'node:module';
import type * as Koffi from 'koffi';

/** A process of the computer. `name` is the file name of its program, without `.exe`. */
export interface WindowsProcess {
  pid: number;
  /** The process that started it. That process can be gone, and its id can be in use again. */
  ppid: number;
  name: string;
}

let api: ReturnType<typeof load> | undefined;

/**
 * The calls to Windows. They load on first use, so that other systems never load koffi. A
 * call takes less than a millisecond, where a start of PowerShell takes 300 ms or more.
 */
function load() {
  const koffi = createRequire(import.meta.url)('koffi') as typeof Koffi;
  const kernel32 = koffi.load('kernel32.dll');
  const ntdll = koffi.load('ntdll.dll');
  const entry = koffi.struct('PROCESSENTRY32W', {
    dwSize: 'uint32',
    cntUsage: 'uint32',
    th32ProcessID: 'uint32',
    th32DefaultHeapID: 'uintptr',
    th32ModuleID: 'uint32',
    cntThreads: 'uint32',
    th32ParentProcessID: 'uint32',
    pcPriClassBase: 'int32',
    dwFlags: 'uint32',
    szExeFile: koffi.array('char16', 260, 'String'),
  });
  return {
    entrySize: koffi.sizeof(entry),
    snapshot: kernel32.func('intptr __stdcall CreateToolhelp32Snapshot(uint32, uint32)'),
    first: kernel32.func('bool __stdcall Process32FirstW(intptr, _Inout_ PROCESSENTRY32W*)'),
    next: kernel32.func('bool __stdcall Process32NextW(intptr, _Inout_ PROCESSENTRY32W*)'),
    close: kernel32.func('bool __stdcall CloseHandle(intptr)'),
    open: kernel32.func('intptr __stdcall OpenProcess(uint32, bool, uint32)'),
    read: kernel32.func(
      'bool __stdcall ReadProcessMemory(intptr, uint64, _Out_ uint8*, uintptr, void*)',
    ),
    createJob: kernel32.func('intptr __stdcall CreateJobObjectW(void*, void*)'),
    assignToJob: kernel32.func('bool __stdcall AssignProcessToJobObject(intptr, intptr)'),
    endJob: kernel32.func('bool __stdcall TerminateJobObject(intptr, uint32)'),
    terminate: kernel32.func('bool __stdcall TerminateProcess(intptr, uint32)'),
    times: kernel32.func(
      'bool __stdcall GetProcessTimes(intptr, _Out_ uint8*, _Out_ uint8*, _Out_ uint8*, _Out_ uint8*)',
    ),
    query: ntdll.func(
      'int32 __stdcall NtQueryInformationProcess(intptr, uint32, _Out_ uint8*, uint32, void*)',
    ),
  };
}

const TH32CS_SNAPPROCESS = 0x2;
const INVALID_HANDLE = -1;

/** Every process of the computer. Throws when Windows does not give the list. */
export function windowsProcesses(): WindowsProcess[] {
  api ??= load();
  const snapshot = api.snapshot(TH32CS_SNAPPROCESS, 0) as number;
  if (snapshot === INVALID_HANDLE) throw new Error('Windows did not list the processes');
  try {
    const processes: WindowsProcess[] = [];
    const entry = { dwSize: api.entrySize } as {
      dwSize: number;
      th32ProcessID: number;
      th32ParentProcessID: number;
      szExeFile: string;
    };
    for (let more = api.first(snapshot, entry); more; more = api.next(snapshot, entry))
      processes.push({
        pid: entry.th32ProcessID,
        ppid: entry.th32ParentProcessID,
        name: entry.szExeFile.replace(/\.exe$/i, ''),
      });
    return processes;
  } finally {
    api.close(snapshot);
  }
}

const PROCESS_TERMINATE = 0x1;
const PROCESS_SET_QUOTA = 0x100;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

/** A group of programs: those that were added, and every program that one of them starts. */
export interface WindowsJob {
  /**
   * Adds the process `pid` and the programs that it started by now. Call it before Node.js
   * reports the exit of the process, because its id can belong to another program after that.
   */
  add(pid: number): void;
  /** Ends all programs of the job. */
  end(): void;
  /** Lets the programs run on without the job. Call it once, as the last call. */
  close(): void;
}

/** When the process of `handle` started, as a number that grows with the time. */
function startTime(times: ReturnType<typeof load>['times'], handle: number): bigint | null {
  const start = Buffer.alloc(8);
  const other = Buffer.alloc(8);
  return times(handle, start, other, other, other) ? start.readBigUInt64LE() : null;
}

/** Creates a job. Create it before its program starts, because the first job loads koffi. */
export function windowsJob(): WindowsJob {
  const { open, close, createJob, assignToJob, endJob, times } = (api ??= load());
  const job = createJob(null, null) as number;
  /**
   * Adds a process that did not start before `since`, and gives its start time. Its handle
   * goes to `handles`: Windows gives its id to no other process while the handle is open.
   */
  const assign = (pid: number, since: bigint, handles: number[]): bigint | null => {
    const access = PROCESS_TERMINATE | PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION;
    const handle = open(access, false, pid) as number;
    if (handle === 0) return null;
    handles.push(handle);
    const start = startTime(times, handle);
    if (start === null || start < since) return null;
    assignToJob(job, handle);
    return start;
  };
  return {
    add: (pid) => {
      const handles: number[] = [];
      try {
        const start = assign(pid, 0n, handles);
        if (start === null) return;
        // Node.js cannot start a program in a job, so the program can already have started
        // others. A process that is older than its parent belongs to an earlier process with
        // the same id.
        const starts = new Map([[pid, start]]);
        for (let size = 0; size < starts.size;) {
          size = starts.size;
          for (const each of windowsProcesses()) {
            const parentStart = starts.get(each.ppid);
            if (parentStart === undefined || starts.has(each.pid)) continue;
            const own = assign(each.pid, parentStart, handles);
            if (own !== null) starts.set(each.pid, own);
          }
        }
      } finally {
        for (const handle of handles) close(handle);
      }
    },
    end: () => void endJob(job, 1),
    close: () => void close(job),
  };
}

/** The programs of a terminal. A program with a window of its own, such as an editor, is not one. */
export interface WindowsTerminalPrograms {
  /** Whether a program still runs in the terminal, also after it closed. */
  remain(): boolean;
  /** Ends the programs that still run in the terminal, also after it closed. */
  end(): void;
  /** Lets go of the terminal. After that, the others find no program. */
  close(): void;
}

const PROCESS_CONSOLE_HOST = 49;

/**
 * The programs of the terminal that this process opened last, or null when Windows does not
 * tell. Call it right after the terminal opened, before this process opens another one.
 */
export function windowsTerminalPrograms(): WindowsTerminalPrograms | null {
  const { open, close, query, terminate, times } = (api ??= load());
  // Each terminal has a console host, a process that is a child of the one that opened it.
  // An open handle keeps its id from other processes.
  let hostPid = 0;
  let hostHandle = 0;
  let hostStart = 0n;
  for (const { pid, ppid, name } of windowsProcesses()) {
    if (ppid !== process.pid || !/^(conhost|openconsole)$/i.test(name)) continue;
    const handle = open(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) as number;
    if (handle === 0) continue;
    const start = startTime(times, handle) ?? 0n;
    if (start <= hostStart) {
      close(handle);
      continue;
    }
    if (hostHandle !== 0) close(hostHandle);
    [hostPid, hostHandle, hostStart] = [pid, handle, start];
  }
  if (hostHandle === 0) return null;
  /** Calls `use` with a handle of each program of the terminal, and gives their number. */
  const each = (access: number, use: (handle: number) => void): number => {
    if (hostHandle === 0) return 0;
    let found = 0;
    for (const { pid } of windowsProcesses()) {
      const handle = open(access, false, pid) as number;
      if (handle === 0) continue;
      const bytes = Buffer.alloc(8);
      // The two low bits are flags.
      if (query(handle, PROCESS_CONSOLE_HOST, bytes, bytes.length, null) === 0)
        if (Number(bytes.readBigUInt64LE() & ~3n) === hostPid) {
          found++;
          use(handle);
        }
      close(handle);
    }
    return found;
  };
  return {
    remain: () => each(PROCESS_QUERY_LIMITED_INFORMATION, () => {}) > 0,
    end: () => {
      each(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, (handle) => terminate(handle, 1));
    },
    close: () => {
      if (hostHandle !== 0) close(hostHandle);
      hostHandle = 0;
    },
  };
}

const PROCESS_QUERY_INFORMATION = 0x400;
const PROCESS_VM_READ = 0x10;

/**
 * The current folder of the process `pid`, or null when this user cannot read it, such as
 * for a process of another user. Windows has no call for it, so it comes from the start
 * parameters in the memory of the process. Their place is the same in every 64-bit Windows.
 */
export function windowsProcessFolder(pid: number): string | null {
  api ??= load();
  const { read, query } = api;
  const handle = api.open(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, false, pid) as number;
  if (handle === 0) return null;
  const memory = (address: bigint, length: number): Buffer | null => {
    const bytes = Buffer.alloc(length);
    return address !== 0n && read(handle, address, bytes, length, null) ? bytes : null;
  };
  try {
    // PROCESS_BASIC_INFORMATION holds the address of the process environment block (PEB).
    const basic = Buffer.alloc(48);
    if (query(handle, 0, basic, basic.length, null) !== 0) return null;
    // PEB.ProcessParameters, and in it CurrentDirectory.DosPath: a length and an address.
    const parameters = memory(basic.readBigUInt64LE(8) + 0x20n, 8);
    const path = parameters && memory(parameters.readBigUInt64LE() + 0x38n, 16);
    const length = path?.readUInt16LE() ?? 0;
    const text = length > 0 && path ? memory(path.readBigUInt64LE(8), length) : null;
    return text?.toString('utf16le') ?? null;
  } finally {
    api.close(handle);
  }
}
