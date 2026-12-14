import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/**
 * Fields of /proc/<pid>/stat after the command name. Index 2 is the process group, index 5
 * the foreground process group of its terminal (fields 5 and 8 in proc_pid_stat(5)).
 */
function procStat(pid: number): string[] {
  const text = readFileSync(`/proc/${pid}/stat`, 'utf8');
  return text.slice(text.lastIndexOf(')') + 2).split(' ');
}

function psField(pid: number, field: 'pgid' | 'tpgid'): number {
  return Number(
    execFileSync('ps', ['-o', `${field}=`, '-p', String(pid)], { encoding: 'utf8', timeout: 1000 }),
  );
}

function read(pid: number, index: number, field: 'pgid' | 'tpgid'): number | null {
  try {
    const value = process.platform === 'linux' ? Number(procStat(pid)[index]) : psField(pid, field);
    return Number.isInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/** The process group of a process, or null when it cannot be read. */
export function processGroupOf(pid: number): number | null {
  return read(pid, 2, 'pgid');
}

/** The foreground process group of the terminal of a process, or null when it cannot be read. */
export function foregroundGroupOf(pid: number): number | null {
  return read(pid, 5, 'tpgid');
}
