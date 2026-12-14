import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

/** One process: its id, its parent, its process group, and the foreground group of its terminal (0 for none). */
export interface ProcessRow {
  pid: number;
  ppid: number;
  pgid: number;
  tpgid: number;
}

/**
 * Whether the shell of a terminal has processes in a process group of their own besides
 * its foreground job: commands that a program in the terminal, such as an agent, started
 * and that still run. An agent keeps its helpers, such as MCP servers, in its own group,
 * and starts each command in a new one.
 */
export function runsBackgroundCommands(rows: ProcessRow[], shellPid: number): boolean {
  const shell = rows.find((row) => row.pid === shellPid);
  if (!shell) return false;
  const children = Map.groupBy(rows, (row) => row.ppid);
  const pending = [...(children.get(shellPid) ?? [])];
  while (pending.length > 0) {
    const row = pending.pop()!;
    if (row.pgid !== shell.pgid && row.pgid !== shell.tpgid) return true;
    pending.push(...(children.get(row.pid) ?? []));
  }
  return false;
}

/** Every process of the machine, from /proc on Linux and from `ps` elsewhere. Empty when neither can be read. */
export async function readProcesses(): Promise<ProcessRow[]> {
  return process.platform === 'linux' ? processesFromProc() : processesFromPs();
}

function processesFromProc(): ProcessRow[] {
  const rows: ProcessRow[] = [];
  let entries: string[];
  try {
    entries = readdirSync('/proc');
  } catch {
    return rows;
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const text = readFileSync(`/proc/${entry}/stat`, 'utf8');
      // proc_pid_stat(5): the command name is field 2, in parentheses; ppid, pgrp, session,
      // tty_nr and tpgid follow the state.
      const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
      rows.push({
        pid: Number(entry),
        ppid: Number(fields[1]),
        pgid: Number(fields[2]),
        tpgid: Number(fields[5]),
      });
    } catch {
      // The process ended while the list was read.
    }
  }
  return rows;
}

function processesFromPs(): Promise<ProcessRow[]> {
  return new Promise((resolve) => {
    execFile(
      'ps',
      ['-A', '-o', 'pid=,ppid=,pgid=,tpgid='],
      { timeout: 2000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 },
      (_error, stdout) => {
        const rows: ProcessRow[] = [];
        for (const line of String(stdout ?? '').split('\n')) {
          const [pid, ppid, pgid, tpgid] = line.trim().split(/\s+/).map(Number);
          if (pid && ppid !== undefined && pgid) rows.push({ pid, ppid, pgid, tpgid: tpgid ?? 0 });
        }
        resolve(rows);
      },
    );
  });
}
