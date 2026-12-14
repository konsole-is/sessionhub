import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** The parent process id of a process, read from /proc. Null when /proc does not have it. */
export function parentOf(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // The command name in field 2 can hold spaces and parentheses, so read after the last ")".
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const parent = Number(fields[1]);
    return Number.isFinite(parent) && parent > 0 ? parent : null;
  } catch {
    return null;
  }
}

/**
 * Every process id mapped to its parent process id, read with one `ps` call.
 * Empty when `ps` fails or takes over 2 seconds.
 */
export function parentsFromPs(): Map<number, number> {
  const parents = new Map<number, number>();
  try {
    const output = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], {
      encoding: 'utf8',
      timeout: 2000,
      killSignal: 'SIGKILL',
    });
    for (const line of output.split('\n')) {
      const [pid, ppid] = line.trim().split(/\s+/).map(Number);
      if (pid && ppid) parents.set(pid, ppid);
    }
  } catch {
    // No process table: the chain ends at the first process.
  }
  return parents;
}

/**
 * Process ids from `pid` up to init, nearest first. It reads /proc on Linux,
 * and the output of `ps` on systems without /proc, such as macOS.
 */
export function ancestors(pid: number = process.ppid, limit = 32): number[] {
  let parent: (pid: number) => number | null = parentOf;
  if (process.platform !== 'linux') {
    const parents = parentsFromPs();
    parent = (child) => parents.get(child) ?? null;
  }
  const chain: number[] = [];
  let current: number | null = pid;
  while (current !== null && current > 1 && chain.length < limit) {
    chain.push(current);
    current = parent(current);
  }
  return chain;
}
