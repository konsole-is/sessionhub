import { createRequire } from 'node:module';
import type * as Koffi from 'koffi';

export function windowsSearchPath(env: NodeJS.ProcessEnv): string {
  const name = Object.keys(env)
    .sort()
    .find((each) => each.toUpperCase() === 'PATH');
  return (name && env[name]) ?? '';
}

export function windowsPathEntries(path: string, separator = ';'): string[] {
  const entries: string[] = [];
  let quoted = false;
  let dir = '';
  for (const char of path) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === separator) {
      entries.push(dir);
      dir = '';
    } else dir += char;
  }
  entries.push(quoted ? '' : dir);
  return entries;
}

/** A process of the computer. `name` is the file name of its program, without `.exe`. */
export interface WindowsProcess {
  pid: number;
  /** The process that started it. That process can be gone, and its id can be in use again. */
  ppid: number;
  name: string;
}

let api: ReturnType<typeof load> | undefined;

/**
 * The calls to Windows. They load on first use so other systems never load kernel32. A
 * call takes less than a millisecond, where a start of PowerShell takes 300 ms or more.
 */
function load() {
  const koffi = createRequire(import.meta.url)('koffi') as typeof Koffi;
  const kernel32 = koffi.load('kernel32.dll');
  const ntdll = koffi.load('ntdll.dll');
  // Win32 BOOL is a 32-bit integer. A nonzero result can have a zero low byte.
  const openProcess = kernel32.func('intptr __stdcall OpenProcess(uint32, int32, uint32)');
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
    first: kernel32.func('int32 __stdcall Process32FirstW(intptr, _Inout_ PROCESSENTRY32W*)'),
    next: kernel32.func('int32 __stdcall Process32NextW(intptr, _Inout_ PROCESSENTRY32W*)'),
    close: kernel32.func('int32 __stdcall CloseHandle(intptr)'),
    open: (access: number, pid: number) => openProcess(access, 0, pid) as number,
    wait: kernel32.func('uint32 __stdcall WaitForSingleObject(intptr, uint32)'),
    read: kernel32.func(
      'int32 __stdcall ReadProcessMemory(intptr, uint64, _Out_ uint8*, uintptr, void*)',
    ),
    createJob: kernel32.func('intptr __stdcall CreateJobObjectW(void*, void*)'),
    assignToJob: kernel32.func('int32 __stdcall AssignProcessToJobObject(intptr, intptr)'),
    inJob: kernel32.func('int32 __stdcall IsProcessInJob(intptr, intptr, _Out_ int32*)'),
    jobInfo: kernel32.func(
      'int32 __stdcall QueryInformationJobObject(intptr, int32, _Out_ uint8*, uint32, void*)',
    ),
    endJob: kernel32.func('int32 __stdcall TerminateJobObject(intptr, uint32)'),
    terminate: kernel32.func('int32 __stdcall TerminateProcess(intptr, uint32)'),
    exitCode: kernel32.func('int32 __stdcall GetExitCodeProcess(intptr, _Out_ uint32*)'),
    times: kernel32.func(
      'int32 __stdcall GetProcessTimes(intptr, _Out_ uint8*, _Out_ uint8*, _Out_ uint8*, _Out_ uint8*)',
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
const SYNCHRONIZE = 0x100000;
const WAIT_OBJECT_0 = 0;
const WAIT_TIMEOUT = 258;
const STILL_ACTIVE = 259;

/** Pins the process id until disposal. The wait blocks and succeeds only when the process exits. */
export function windowsProcessExit(pid: number) {
  const { open, wait, close } = (api ??= load());
  const handle = open(SYNCHRONIZE, pid);
  if (!handle) throw new Error(`Windows could not open process ${pid} to wait for its exit`);
  return {
    wait: (timeoutMs: number) => wait(handle, timeoutMs) === WAIT_OBJECT_0,
    [Symbol.dispose]: () => void close(handle),
  };
}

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
    const handle = open(access, pid);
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

/** Tracks detached descendants after their console and parent disappear. */
export function windowsSessionJob() {
  const { open, close, createJob, inJob, jobInfo, assignToJob, times, exitCode, wait } = (api ??=
    load());
  const job = createJob(null, null) as number;
  if (!job) throw new Error('Could not create a session job.');
  let closed = false;
  function member(pid: number, started: string | undefined, add: boolean) {
    if (closed) return null;
    const access =
      PROCESS_QUERY_LIMITED_INFORMATION |
      (add ? PROCESS_TERMINATE | PROCESS_SET_QUOTA : SYNCHRONIZE);
    const handle = open(access, pid);
    if (!handle) return null;
    try {
      if (started !== undefined && startTime(times, handle)?.toString() !== started) return null;
      const result = new Int32Array(1);
      const checked = inJob(handle, job, result);
      if (add) return !!(checked && result[0]) || assignToJob(job, handle) !== 0;
      // An exited process can still belong to the job and can even exit with STILL_ACTIVE.
      const code = new Uint32Array(1);
      if (
        !checked ||
        !exitCode(handle, code) ||
        code[0] !== STILL_ACTIVE ||
        wait(handle, 0) !== WAIT_TIMEOUT
      )
        return null;
      return !!result[0];
    } finally {
      close(handle);
    }
  }
  function counts() {
    // JobObjectBasicAccountingInformation includes processes missing from the snapshot.
    const accounting = Buffer.alloc(48);
    if (closed || !jobInfo(job, 1, accounting, accounting.length, null)) return null;
    return { total: accounting.readUInt32LE(36), active: accounting.readUInt32LE(40) };
  }
  return {
    add: (pid: number, started: string) => member(pid, started, true) === true,
    includes: (pid: number, started: string) => member(pid, started, false) === true,
    /** Null on failure or exit. Without a start time, the caller must keep the PID pinned. */
    membership: (pid: number, started: string | undefined) => member(pid, started, false),
    /** The lifetime and current process counts, or null if Windows cannot report them. */
    counts,
    remain() {
      const current = counts();
      if (!current) throw new Error('Could not check the session job.');
      return current.active !== 0;
    },
    close() {
      if (!closed) close(job);
      closed = true;
    },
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
/** The age, in units of 100 ns, at which a program that did not run yet will never run. */
const NEVER_RAN_AGE = 10_000_000n;

/**
 * Whether a process started late enough to be a program of the terminal whose console host
 * started at `hostStart`. Windows names the parent of a program without a console as its console
 * host. That parent can be gone, and the console host can have its id now: without this check,
 * a closed terminal ended winlogon, and Windows went down.
 */
export function startedInTerminal(start: bigint | null, hostStart: bigint): boolean {
  return start !== null && start >= hostStart;
}

/**
 * The age of the process of `handle` when it did not run yet, and null when it did. A program
 * that starts while its terminal closes can stay like this forever, and locks its folder.
 */
function ageBeforeFirstRun(times: ReturnType<typeof load>['times'], handle: number): bigint | null {
  const [start, exit, kernel, user] = [8, 8, 8, 8].map((size) => Buffer.alloc(size));
  if (!times(handle, start, exit, kernel, user)) return null;
  if (kernel!.readBigUInt64LE() + user!.readBigUInt64LE() > 0n) return null;
  // Windows counts from the year 1601.
  return BigInt(Date.now() + 11_644_473_600_000) * 10_000n - start!.readBigUInt64LE();
}

/**
 * The programs of the terminal that this process opened last, or null when Windows does not
 * tell. Call it right after the terminal opened, before this process opens another one.
 * `variable` is a `NAME=value` from the environment of the terminal that no other terminal has.
 */
export function windowsTerminalPrograms(variable: string): WindowsTerminalPrograms | null {
  const { open, close, query, terminate, times } = (api ??= load());
  // Each terminal has a console host, a process that is a child of the one that opened it.
  // An open handle keeps its id from other processes.
  let hostPid = 0;
  let hostHandle = 0;
  let hostStart = 0n;
  for (const { pid, ppid, name } of windowsProcesses()) {
    if (ppid !== process.pid || !/^(conhost|openconsole)$/i.test(name)) continue;
    const handle = open(PROCESS_QUERY_LIMITED_INFORMATION, pid);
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
  /** False when `pid` is newer than its child `handle`, so that it is the id of a later process. */
  const isParent = (pid: number, handle: number): boolean => {
    const parent = open(PROCESS_QUERY_LIMITED_INFORMATION, pid);
    if (parent === 0) return true;
    const [started, childStarted] = [startTime(times, parent), startTime(times, handle)];
    close(parent);
    return started === null || childStarted === null || started <= childStarted;
  };
  /**
   * Calls `use` with a handle of each program of the terminal, and gives their number. Until a
   * program connects to its terminal, Windows names its parent as its console host. Only its
   * environment then tells its terminal. `use` gets such a program once it can no longer start.
   */
  const each = (access: number, use: (handle: number) => void): number => {
    if (hostHandle === 0) return 0;
    let found = 0;
    const processes = windowsProcesses();
    const pids = new Set(processes.map(({ pid }) => pid));
    for (const { pid, ppid } of processes) {
      const handle = open(access, pid);
      if (handle === 0) continue;
      const bytes = Buffer.alloc(8);
      if (
        startedInTerminal(startTime(times, handle), hostStart) &&
        query(handle, PROCESS_CONSOLE_HOST, bytes, bytes.length, null) === 0
      ) {
        // The two low bits are flags.
        const host = Number(bytes.readBigUInt64LE() & ~3n);
        let age: bigint | null = null;
        if (host === ppid && !(pids.has(ppid) && isParent(ppid, handle)))
          age = ageBeforeFirstRun(times, handle);
        if (age !== null && !windowsProcessEnvironment(pid)?.includes(variable)) age = null;
        if (host === hostPid || age !== null) found++;
        if (host === hostPid || (age !== null && age > NEVER_RAN_AGE)) use(handle);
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

type Memory = (address: bigint, length: number) => Buffer | null;

/**
 * Gives `use` a reader of the memory of the process `pid` and the address of its start
 * parameters. Null when this user cannot read them, such as for a process of another user.
 * Windows has no call for what they hold. Their layout is the same in every 64-bit Windows.
 */
function readParameters<T>(
  pid: number,
  use: (memory: Memory, parameters: bigint) => T | null,
): T | null {
  api ??= load();
  const { read, query } = api;
  const handle = api.open(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, pid);
  if (handle === 0) return null;
  const memory: Memory = (address, length) => {
    const bytes = Buffer.alloc(length);
    return address !== 0n && read(handle, address, bytes, length, null) ? bytes : null;
  };
  try {
    // PROCESS_BASIC_INFORMATION holds the address of the process environment block (PEB).
    const basic = Buffer.alloc(48);
    if (query(handle, 0, basic, basic.length, null) !== 0) return null;
    // PEB.ProcessParameters
    const parameters = memory(basic.readBigUInt64LE(8) + 0x20n, 8);
    return parameters && use(memory, parameters.readBigUInt64LE());
  } finally {
    api.close(handle);
  }
}

function processString(pid: number, offset: bigint): string | null {
  return readParameters(pid, (memory, parameters) => {
    const field = memory(parameters + offset, 16);
    const length = field?.readUInt16LE() ?? 0;
    const text = length > 0 && field ? memory(field.readBigUInt64LE(8), length) : null;
    return text?.toString('utf16le') ?? null;
  });
}

/** The current folder of the process `pid`, or null when this user cannot read it. */
export function windowsProcessFolder(pid: number): string | null {
  return processString(pid, 0x38n); // CurrentDirectory.DosPath
}

/** The original command line with quoting intact, or null when unreadable. */
export function windowsProcessCommand(pid: number): string | null {
  return processString(pid, 0x70n); // CommandLine
}

const MAX_ENVIRONMENT_BYTES = 16n * 1024n * 1024n;

/**
 * The environment of the process `pid` as `NAME=value` texts. Returns null when this user
 * cannot read it or the byte count is zero, odd or greater than 16 MiB.
 */
export function windowsProcessEnvironment(pid: number): string[] | null {
  return readParameters(pid, (memory, parameters) => {
    const address = memory(parameters + 0x80n, 8)?.readBigUInt64LE();
    const size = memory(parameters + 0x3f0n, 8)?.readBigUInt64LE();
    // Another process supplies the byte count for this UTF-16 block.
    if (!address || !size || size > MAX_ENVIRONMENT_BYTES || size % 2n !== 0n) return null;
    const text = memory(address, Number(size));
    return text ? text.toString('utf16le').split('\0') : null;
  });
}

/**
 * All processes in one snapshot. Times count 100 ns units since 1601. Throws if listing fails.
 * The callback runs only for processes with an open handle but no readable start time.
 */
export function windowsProcessesWithStartTimes(checkPinned?: (row: WindowsProcess) => void) {
  const { open, close, times } = (api ??= load());
  const handles = new Map<number, number>();
  try {
    // Pin the ids before reading parent ids. A later process can reuse an id in a snapshot.
    for (const { pid } of windowsProcesses()) {
      const handle = open(PROCESS_QUERY_LIMITED_INFORMATION, pid);
      if (handle) handles.set(pid, handle);
    }
    return windowsProcesses().map((row) => {
      const handle = handles.get(row.pid);
      const started = handle && startTime(times, handle);
      if (handle && !started) checkPinned?.(row);
      return { ...row, started: started ? String(started) : undefined };
    });
  } finally {
    for (const handle of handles.values()) close(handle);
  }
}

/** Lists processes with readable creation times, in units of 100 ns since 1601. */
export function windowsProgramsAtStop() {
  return windowsProcessesWithStartTimes().flatMap(({ pid, ppid, started }) =>
    started ? [{ pid, ppid, started }] : [],
  );
}

/**
 * The creation time in the units of windowsProgramsAtStop, if readable. It stays readable after
 * the process exits, until every handle to the process closes.
 */
export function windowsProcessStart(pid: number): string | undefined {
  const { open, close, times } = (api ??= load());
  const handle = open(PROCESS_QUERY_LIMITED_INFORMATION, pid);
  if (!handle) return;
  try {
    return startTime(times, handle)?.toString();
  } finally {
    close(handle);
  }
}

/** Whether the program with this creation time still runs. False when Windows cannot open it. */
export function windowsProgramRuns(pid: number, started: string): boolean {
  const { open, close, times, exitCode, wait } = (api ??= load());
  const handle = open(PROCESS_QUERY_LIMITED_INFORMATION, pid);
  if (!handle) return false;
  let exit = 0;
  try {
    if (startTime(times, handle)?.toString() !== started) return false;
    // Windows sets the exit code before it signals the exit. A wait for the exit would miss a
    // program that is closing down, which can no longer join a job.
    const code = new Uint32Array(1);
    if (exitCode(handle, code) && code[0] !== STILL_ACTIVE) return false;
    // A program can also exit with this code. Only its signal tells the two apart.
    exit = open(SYNCHRONIZE, pid);
    return !exit || wait(exit, 0) !== WAIT_OBJECT_0;
  } finally {
    if (exit) close(exit);
    close(handle);
  }
}

/** Ends the program only if its creation time still matches the one from windowsProgramsAtStop. */
export function endWindowsProgram(pid: number, started: string): void {
  const { open, close, times, terminate } = (api ??= load());
  const handle = open(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, pid);
  if (!handle) return;
  try {
    if (startTime(times, handle) === BigInt(started)) terminate(handle, 1);
  } finally {
    close(handle);
  }
}
