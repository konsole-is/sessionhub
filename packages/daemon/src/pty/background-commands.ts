import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { macProcessIds, macProcessInfo } from '@sessionhub/protocol/node';
import {
  windowsProcesses,
  windowsProcessesWithStartTimes,
  type WindowsProcess,
} from '@sessionhub/protocol/windows';
import { isAgyExecutableName } from '@sessionhub/protocol';
import { isGeminiCheck } from '../agents/gemini-process.ts';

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
  /** Start time when available, to distinguish processes that reuse an id. */
  started?: string;
  /** Linux can give a new stack to a program that replaces itself with exec. */
  stackStart?: string;
  /** The program name. On Windows the process groups are zero. */
  name?: string;
  /** For a live agy that confirmAgy read: whether it only asks for information, as a status check does. */
  agyCheck?: boolean;
}

/**
 * Whether an agent on Windows, which has no process groups, still runs commands that it
 * started. Claude Code runs each command in a shell, and starts its helpers, such as MCP
 * servers, directly or through `cmd`. So a shell other than `cmd` below the agent counts.
 */
function runsShellBelowAgent(rows: ProcessRow[], shellPid: number): boolean {
  const children = Map.groupBy(rows, (row) => row.ppid);
  const isShell = (row: ProcessRow) => /^(bash|sh|zsh|pwsh|powershell)$/i.test(row.name ?? '');
  // Ids of processes that ended are in use again, so the parents can form a ring.
  const seen = new Set([shellPid]);
  const pending = [{ pid: shellPid, belowAgent: false }];
  while (pending.length > 0) {
    const { pid, belowAgent } = pending.pop()!;
    for (const child of children.get(pid) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      // Git Bash itself is more than one `bash` process, so a shell above the agent is skipped.
      if (belowAgent && isShell(child)) return true;
      pending.push({ pid: child.pid, belowAgent: belowAgent || !isShell(child) });
    }
  }
  return false;
}

/** Live agy IDs or null for an unknown job. Records Windows clients that need a second scan. */
export function antigravityProcesses(
  rows: ProcessRow[],
  shellPid: number,
  platform: NodeJS.Platform = process.platform,
  incomplete?: Map<number, ProcessRow>,
): number[] | null {
  const shell = rows.find((row) => row.pid === shellPid);
  if (!shell) return null;
  const agents = rows.filter((row) => !row.zombie && /^agy(?:\.exe)?$/i.test(row.name ?? ''));
  if (platform !== 'win32') {
    if (shell.tpgid <= 0) return null;
    if (!rows.some((row) => row.pgid === shell.tpgid && !row.zombie)) return null;
    return agents.filter((row) => row.pgid === shell.tpgid).map((row) => row.pid);
  }
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const belowShell = (agent: ProcessRow) => {
    const seen = new Set([agent.pid]);
    let child = agent;
    let started = child.started;
    let missingTime = !started;
    while (child.ppid && !seen.has(child.ppid)) {
      const parent = byPid.get(child.ppid);
      if (!parent) break;
      if (started && parent.started && BigInt(started) < BigInt(parent.started)) break;
      started = parent.started ?? started;
      missingTime ||= !parent.started;
      seen.add(parent.pid);
      if (parent.pid === shellPid) {
        if (missingTime) incomplete?.set(agent.pid, agent);
        return true;
      }
      child = parent;
    }
    incomplete?.set(agent.pid, agent);
    return false;
  };
  return agents.filter(belowShell).map((row) => row.pid);
}

/**
 * Whether the foreground job of a terminal shell, such as an agent, still runs commands
 * that it started: processes below the job in a process group of their own. Claude Code
 * keeps its helpers, such as MCP servers, in its own group, and starts each command in a
 * new one. False when the shell runs no job in the foreground. The shell's own jobs and
 * helpers, such as a prompt's worker, do not count.
 */
export function runsBackgroundCommands(
  rows: ProcessRow[],
  shellPid: number,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === 'win32') return runsShellBelowAgent(rows, shellPid);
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
 * Local processes or an empty list on failure. Input uses live macOS data and Windows start times.
 * On Windows the callback runs while a process with no readable start time is pinned.
 */
export async function readProcesses(
  forInput = false,
  checkPinned?: (row: WindowsProcess) => void,
): Promise<ProcessRow[]> {
  if (process.platform === 'win32') return processesFromWindows(forInput, checkPinned);
  if (forInput && process.platform === 'darwin') {
    const rows = macProcessIds().flatMap((pid) => macProcess(pid) ?? []);
    return confirmAgyRows(rows);
  }
  if (process.platform !== 'linux') return processesFromPs();
  const rows = processesFromProc();
  return forInput ? confirmAgyRows(rows) : rows;
}

function macProcess(pid: number): ProcessRow | undefined {
  const info = macProcessInfo(pid);
  return info && { pid, ...info, pgid: info.pgid ?? 0, tpgid: info.tpgid ?? 0 };
}

export const AGY_READ_ATTEMPTS = 20;

const isLiveAgy = (row: ProcessRow) => !row.zombie && isAgyExecutableName(row.name ?? '');

async function confirmAgyRows(rows: ProcessRow[]): Promise<ProcessRow[]> {
  const current = await Promise.all(rows.map((row) => (isLiveAgy(row) ? confirmAgy(row) : row)));
  return current.filter((row) => row !== undefined);
}

/**
 * The current entry of a process that was listed as a live agy, with `agyCheck` if it still is
 * one, or undefined if the process ended. An agy whose arguments stay unreadable is no check.
 * Only for Linux and macOS.
 */
export async function confirmAgy(listed: ProcessRow): Promise<ProcessRow | undefined> {
  const read = process.platform === 'darwin' ? macProcess : linuxProcess;
  for (let attempt = 1; ; attempt++) {
    const check = isGeminiCheck(listed.pid);
    // A child of agy keeps that name until it runs its own program. The entry must come after the
    // arguments, so that the arguments of the new program do not count as those of agy.
    const row = read(listed.pid);
    if (!row || !isLiveAgy(row)) return row;
    // The arguments are empty for a moment while a process starts its program. A process can also
    // replace its program between the reads. A client that ends now still counts.
    const again = isGeminiCheck(listed.pid);
    const agyCheck = !!check && !!again;
    if (agyCheck || (check === false && !again) || attempt === AGY_READ_ATTEMPTS)
      return { ...row, agyCheck };
    await sleep(1);
  }
}

function processesFromWindows(
  forInput: boolean,
  checkPinned?: (row: WindowsProcess) => void,
): ProcessRow[] {
  try {
    const rows = forInput ? windowsProcessesWithStartTimes(checkPinned) : windowsProcesses();
    return rows.map((row) => ({ ...row, pgid: 0, tpgid: 0 }));
  } catch {
    return [];
  }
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
    const row = linuxProcess(Number(entry));
    if (row) rows.push(row);
  }
  return rows;
}

/** A fresh /proc entry, or undefined if the process exited or cannot be read. */
export function linuxProcess(pid: number): ProcessRow | undefined {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // proc_pid_stat(5): the command name is field 2, in parentheses. The state, ppid,
    // pgrp, session, tty_nr and tpgid follow it.
    const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
    return {
      pid,
      name: text.slice(text.indexOf('(') + 1, text.lastIndexOf(')')),
      ppid: Number(fields[1]),
      pgid: Number(fields[2]),
      tpgid: Number(fields[5]),
      zombie: fields[0] === 'Z',
      started: fields[19],
      stackStart: fields[25], // startstack is field 28 in proc_pid_stat(5).
    };
  } catch {
    return undefined;
  }
}

function processesFromPs(): Promise<ProcessRow[]> {
  return new Promise((resolve) => {
    execFile(
      'ps',
      ['-A', '-o', 'pid=,ppid=,pgid=,tpgid=,stat=,lstart=,comm='],
      {
        env: { ...process.env, LC_ALL: 'C' },
        timeout: 2000,
        killSignal: 'SIGKILL',
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout) => {
        if (error) return resolve([]);
        const rows: ProcessRow[] = [];
        for (const line of String(stdout ?? '').split('\n')) {
          const [pid, ppid, pgid, tpgid, stat, ...rest] = line.trim().split(/\s+/);
          if (!pid || !ppid || !pgid) continue;
          rows.push({
            pid: Number(pid),
            started: rest.slice(0, 5).join(' '),
            name: basename(rest.slice(5).join(' ')),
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
