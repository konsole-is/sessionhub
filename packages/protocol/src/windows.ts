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

/** A group of programs: those that were added, and every program that one of them starts. */
export interface WindowsJob {
  /** Adds the process `pid`. Nothing happens when it already ended. */
  add(pid: number): void;
  /** Ends all programs of the job. */
  end(): void;
  /** Lets the programs run on without the job. Call it once, as the last call. */
  close(): void;
}

/** Creates a job. Create it before its program starts, so that no program of it is missed. */
export function windowsJob(): WindowsJob {
  const { open, close, createJob, assignToJob, endJob } = (api ??= load());
  const job = createJob(null, null) as number;
  return {
    add: (pid) => {
      const handle = open(PROCESS_TERMINATE | PROCESS_SET_QUOTA, false, pid) as number;
      if (handle === 0) return;
      assignToJob(job, handle);
      close(handle);
    },
    end: () => void endJob(job, 1),
    close: () => void close(job),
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
