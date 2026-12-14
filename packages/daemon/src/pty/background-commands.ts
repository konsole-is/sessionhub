import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

/**
 * One process: its id, its parent, its process group, the foreground group of its
 * terminal (0 or less for none), and whether it is a zombie that its parent did not reap.
 */
export interface ProcessRow {
  pid: number;
  ppid: number;
  pgid: number;
  tpgid: number;
  zombie?: boolean;
}

/**
 * Whether the foreground job of a terminal shell, such as an agent, still runs commands
 * that it started: processes below the job in a process group of their own. Claude Code
 * keeps its helpers, such as MCP servers, in its own group, and starts each command in a
 * new one. False when the shell runs no job in the foreground. The shell's own jobs and
 * helpers, such as a prompt's worker, do not count.
 */
export function runsBackgroundCommands(rows: ProcessRow[], shellPid: number): boolean {
  const shell = rows.find((row) => row.pid === shellPid);
  if (!shell || shell.tpgid <= 0 || shell.tpgid === shell.pgid) return false;
  const job = shell.tpgid;
  const children = Map.groupBy(rows, (row) => row.ppid);
  const pending = rows.filter((row) => row.pgid === job);
  while (pending.length > 0) {
    const row = pending.pop()!;
    for (const child of children.get(row.pid) ?? []) {
      if (child.pgid !== job && !child.zombie) return true;
      pending.push(child);
    }
  }
  return false;
}

/**
 * Every process of the machine, from /proc on Linux and from `ps` elsewhere. Empty when
 * neither can be read.
 */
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
      // proc_pid_stat(5): the command name is field 2, in parentheses. The state, ppid,
      // pgrp, session, tty_nr and tpgid follow it.
      const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
      rows.push({
        pid: Number(entry),
        ppid: Number(fields[1]),
        pgid: Number(fields[2]),
        tpgid: Number(fields[5]),
        zombie: fields[0] === 'Z',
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
      ['-A', '-o', 'pid=,ppid=,pgid=,tpgid=,stat='],
      { timeout: 2000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 },
      (_error, stdout) => {
        const rows: ProcessRow[] = [];
        for (const line of String(stdout ?? '').split('\n')) {
          const [pid, ppid, pgid, tpgid, stat] = line.trim().split(/\s+/);
          if (!pid || !ppid || !pgid) continue;
          rows.push({
            pid: Number(pid),
            ppid: Number(ppid),
            pgid: Number(pgid),
            tpgid: Number(tpgid ?? 0),
            zombie: (stat ?? '').startsWith('Z'),
          });
        }
        resolve(rows);
      },
    );
  });
}
