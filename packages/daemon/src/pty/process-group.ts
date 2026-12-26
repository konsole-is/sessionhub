import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';

/**
 * Reads the foreground process group of the terminal of each process in `pids`. Gives null when
 * the read failed, which tells nothing about the processes.
 */
export type ForegroundGroupReader = (pids: number[]) => Promise<Map<number, number> | null>;

/** The foreground process group of the terminal of a process, or null when it cannot be read. Linux only. */
export function foregroundGroupFromProc(pid: number): number | null {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // tpgid is field 8 in proc_pid_stat(5). The command name is field 2, in parentheses.
    const value = Number(text.slice(text.lastIndexOf(')') + 2).split(' ')[5]);
    return Number.isInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/** One `ps` call for all of `pids`. A process that `ps` does not list is left out. */
export const foregroundGroupsFromPs: ForegroundGroupReader = (pids) =>
  new Promise((resolve) => {
    execFile(
      'ps',
      ['-o', 'pid=,tpgid=', '-p', pids.join(',')],
      { timeout: 1000, killSignal: 'SIGKILL' },
      (error, stdout, stderr) => {
        // ps also exits with an error code, but prints no error, when a process does not exist.
        if (error && (error.killed || typeof error.code !== 'number' || String(stderr).trim())) {
          resolve(null);
          return;
        }
        const groups = new Map<number, number>();
        for (const line of String(stdout ?? '').split('\n')) {
          const [pid, group] = line.trim().split(/\s+/).map(Number);
          if (pid && group && group > 0) groups.set(pid, group);
        }
        resolve(groups);
      },
    );
  });
