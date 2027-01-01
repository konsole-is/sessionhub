import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { macProcessInfo } from '@sessionhub/protocol/node';
import { windowsProcesses } from '@sessionhub/protocol/windows';

interface ProcessInfo {
  parent: number;
  name: string;
}

/** The parent process id and the name of a process, read from /proc. Null when /proc does not have it. */
export function processFromProc(pid: number): ProcessInfo | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // The command name in field 2 can hold spaces and parentheses, so read after the last ")".
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const parent = Number(fields[1]);
    const name = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'));
    return Number.isFinite(parent) && parent > 0 ? { parent, name } : null;
  } catch {
    return null;
  }
}

/**
 * Every process id mapped to its parent process id and its name, read with one `ps` call.
 * Empty when `ps` fails or takes over 1 second.
 */
export function processesFromPs(): Map<number, ProcessInfo> {
  const processes = new Map<number, ProcessInfo>();
  try {
    const output = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], {
      encoding: 'utf8',
      timeout: 1000,
      killSignal: 'SIGKILL',
    });
    for (const line of output.split('\n')) {
      const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (!match) continue;
      const [, pid, parent, comm] = match;
      processes.set(Number(pid), { parent: Number(parent), name: basename(comm!.trim()) });
    }
  } catch {
    // On macOS the hook can still follow the parent chain without ps.
  }
  return processes;
}

function processFromMac(pid: number): ProcessInfo | null {
  try {
    const info = macProcessInfo(pid);
    return info ? { parent: info.ppid, name: info.name ?? '' } : null;
  } catch {
    return null;
  }
}

/** The same as `processesFromPs`, from Windows itself, with each name without `.exe`. */
export function processesFromWindows(): Map<number, ProcessInfo> {
  try {
    return new Map(windowsProcesses().map(({ pid, ppid, name }) => [pid, { parent: ppid, name }]));
  } catch {
    return new Map();
  }
}

/**
 * Process ids from `pid` toward init, nearest first, at most `limit` of them, with the
 * name of each at the same index, empty when it cannot be read.
 */
export function ancestry(
  pid: number = process.ppid,
  limit = 32,
): { pids: number[]; names: string[] } {
  let read: (pid: number) => ProcessInfo | null = processFromProc;
  if (process.platform !== 'linux') {
    const processes = process.platform === 'win32' ? processesFromWindows() : processesFromPs();
    read =
      process.platform === 'darwin' && !processes.has(pid)
        ? processFromMac
        : (child) => processes.get(child) ?? null;
  }
  const pids: number[] = [];
  const names: string[] = [];
  let current: number | null = pid;
  // On Windows, the id of a parent that ended can belong to a newer process below it.
  while (current !== null && current > 1 && pids.length < limit && !pids.includes(current)) {
    const info = read(current);
    pids.push(current);
    names.push(info?.name ?? '');
    current = info?.parent ?? null;
  }
  return { pids, names };
}
