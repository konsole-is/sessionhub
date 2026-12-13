import { readFileSync } from 'node:fs';

/** The parent process id of a process, read from /proc on Linux. Null elsewhere. */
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

/** Process ids from `pid` up to init, nearest first. */
export function ancestors(pid: number = process.ppid, limit = 32): number[] {
  const chain: number[] = [];
  let current: number | null = pid;
  while (current !== null && current > 1 && chain.length < limit) {
    chain.push(current);
    current = parentOf(current);
  }
  return chain;
}
