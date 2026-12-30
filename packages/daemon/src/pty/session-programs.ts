import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { RpcError } from '@sessionhub/protocol';
import {
  macProcessIds,
  macProcessInfo,
  macProcessVariable,
  watchMacForks,
} from '@sessionhub/protocol/node';
import {
  endWindowsProgram,
  windowsProcessEnvironment,
  windowsProcesses,
  windowsProcessStart,
  windowsProgramRuns,
  windowsProgramsAtStop,
  type windowsSessionJob,
} from '@sessionhub/protocol/windows';
import { linuxProcess, readProcesses, type ProcessRow } from './background-commands.ts';

const OWNER = 'SESSIONHUB_PROCESS_OWNER=';
const GRACE_MS = 500;
const STOP_MS = 2000;

let lastScan = Promise.resolve();
let queuedScan: ReturnType<typeof scan> | undefined;

type Program = Pick<ProcessRow, 'pid' | 'ppid' | 'started' | 'zombie'> & {
  uniqueId?: bigint;
  parentId?: bigint;
};

async function processesAtStop(): Promise<Program[]> {
  if (process.platform === 'win32') return windowsProgramsAtStop();
  if (process.platform !== 'darwin') return readProcesses();
  // On a slow Mac, ps can run into its time limit, and Stop would fail without a list.
  return macProcessIds().flatMap((pid) => {
    const info = macProcessInfo(pid);
    return info ? [{ pid, ...info }] : [];
  });
}

async function scan() {
  let rows = await processesAtStop();
  const isDaemon = (row: Program) => row.pid === process.pid;
  if (!rows.some(isDaemon)) {
    if (process.platform === 'darwin') rows = await processesAtStop();
    if (!rows.some(isDaemon)) throw new RpcError('Could not list processes.', 'unavailable');
  }
  return rows.flatMap((row) => {
    const { pid, ppid, started } = row;
    if (
      !started ||
      ('zombie' in row && row.zombie) ||
      !Number.isSafeInteger(pid) ||
      pid <= 1 ||
      pid === process.pid
    )
      return [];
    const marker = owner(pid);
    // A replacement's marker must never give us the previous process's children.
    if (marker && marker !== OWNER && currentStart(pid) !== started) return [];
    return [{ pid, ppid, started, marker, uniqueId: row.uniqueId, parentId: row.parentId }];
  });
}

/** The creation time used in a Stop scan, or undefined if the process is unreadable. */
export function currentStart(pid: number) {
  if (process.platform === 'win32') return windowsProcessStart(pid);
  if (process.platform === 'darwin') return macProcessInfo(pid)?.started;
  return linuxProcess(pid)?.started;
}

function nextScan() {
  // A bulk archive would otherwise read every process once per session. Only share a
  // scan that has not started yet, so it includes programs launched before the request.
  if (!queuedScan) {
    queuedScan = lastScan.then(() => {
      queuedScan = undefined;
      return scan();
    });
    lastScan = queuedScan.then(
      () => {},
      () => {},
    );
  }
  return queuedScan;
}

function owner(pid: number): string | undefined {
  if (process.platform === 'win32')
    return windowsProcessEnvironment(pid)?.find((entry) => entry.startsWith(OWNER));
  if (process.platform === 'darwin') return macProcessVariable(pid, OWNER);
  try {
    const env = readFileSync(`/proc/${pid}/environ`);
    const offset = env.indexOf('\0' + OWNER);
    if (offset < 0 && env.toString('utf8', 0, OWNER.length) !== OWNER) return;
    const start = offset + 1;
    return env.toString('utf8', start, env.indexOf(0, start));
  } catch {
    // The process ended or belongs to another user.
    return undefined;
  }
}

function terminalMarker(pid: number) {
  return windowsProcessEnvironment(pid)?.find((v) => /^SESSIONHUB_TERMINAL=.+/.test(v));
}

export function isCodexOrClaude({ name }: Pick<ProcessRow, 'name'>) {
  return /^(claude|codex)$/i.test(name ?? '');
}

export class ProcessFamily {
  readonly known = new Map<number, string>();
  readonly closedShells = new Map<number, string>();
  readonly reapers = new Map<number, string>();
  readonly macParents = new Set<bigint>();
  job?: ReturnType<typeof windowsSessionJob>;
  failed = false;

  private readonly macWatches = new Set<() => void>();

  attachMacShell(pid: number, uniqueId: bigint, sessionId: string) {
    this.macParents.add(uniqueId);
    const close = watchMacForks(pid, uniqueId, (child, parentId) => {
      const info = macProcessInfo(child);
      if (!info?.uniqueId || info.parentId !== parentId) return;
      const marker = macProcessVariable(child, OWNER);
      if (marker && marker !== OWNER && marker !== OWNER + sessionId) return;
      if (macProcessInfo(child)?.uniqueId !== info.uniqueId) return;
      this.macParents.add(info.uniqueId);
      return info.uniqueId;
    });
    this.macWatches.add(close);
  }

  close() {
    for (const close of this.macWatches) close();
    this.macWatches.clear();
    this.job?.close();
  }

  /** Start before listing processes. Recheck the counts before writing, even with the full list. */
  windowsInputScan(launcher: number) {
    const job = this.job;
    if (!job) return;
    const before = job.counts();
    const unchanged = () => {
      if (!before?.active || job !== this.job) return false;
      // A replacement can keep the active count unchanged, but increases the lifetime total.
      const after = job.counts();
      return after?.active === before.active && after.total === before.total;
    };
    const filter = (rows: ProcessRow[]) => {
      if (!before?.active) return rows;
      const children = Map.groupBy(rows, (row) => row.ppid);
      const branches = (roots: number[]) => {
        const tree = new Set(roots);
        for (const pid of tree) {
          for (const child of children.get(pid) ?? []) tree.add(child.pid);
        }
        return tree;
      };
      const attached = branches([launcher]);
      const verified = new Set<number>();
      for (const { pid, started } of rows) {
        if (attached.has(pid) && started && job.includes(pid, started)) verified.add(pid);
      }
      // Git Bash can leave a shell and its client in the job after their parent exits.
      if (verified.size < before.active) {
        for (const { pid, started } of rows) {
          if (attached.has(pid) || !started || !job.includes(pid, started)) continue;
          verified.add(pid);
          if (verified.size === before.active) break;
        }
      }
      if (verified.size !== before.active || !unchanged()) return rows;
      const keep = branches([launcher, ...verified]);
      return rows.filter((row) => keep.has(row.pid));
    };
    return { filter, unchanged };
  }

  /** The Windows job covers all terminals. Null if either terminal cannot be verified. */
  sameWindowsTerminal(shell: ProcessRow | undefined, client: ProcessRow) {
    const job = this.job;
    if (!job || !shell) return null;
    const live = (row: ProcessRow) => !!row.started && job.includes(row.pid, row.started);
    if (!live(shell) || !live(client)) return null;
    const marker = terminalMarker(shell.pid);
    const other = terminalMarker(client.pid);
    if (!marker || !other || !live(shell) || !live(client)) return null;
    return marker === other;
  }

  /** Links detached clients to their terminal. Retry before input for uncertain clients or wrappers. */
  windowsTerminalRows(
    rows: ProcessRow[],
    launcher: number,
    interactive: number,
    checks: {
      failedRechecks: Set<number>;
      incomplete: Map<number, ProcessRow>;
      foreground: (rows: ProcessRow[]) => ReadonlyMap<number, ProcessRow>;
    },
  ) {
    const { failedRechecks, incomplete } = checks;
    const job = this.job;
    if (!job) return rows;
    const shell = rows.find((row) => row.pid === interactive);
    if (!shell?.started || !job.includes(interactive, shell.started)) return rows;
    const marker = terminalMarker(interactive);
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    const children = Map.groupBy(rows, (row) => row.ppid);
    // A live wrapper can still point to a reused ID further up the client's parent chain.
    const uncertainAncestry = (client: ProcessRow) => {
      const seen = new Set<number>();
      let row: ProcessRow | undefined = client;
      while (row) {
        if (!row.started || seen.has(row.pid)) return true;
        if (row.pid === interactive || row.pid === launcher) break;
        seen.add(row.pid);
        row = byPid.get(row.ppid);
      }
      return false;
    };
    const detached = rows.filter((row) => {
      const parent = byPid.get(row.ppid);
      if (!parent || (isCodexOrClaude(row) && uncertainAncestry(row))) return true;
      return parent.started && row.started && BigInt(parent.started) > BigInt(row.started);
    });
    const roots = new Set<ProcessRow>();
    const localClients = new Set<ProcessRow>();
    const pending = detached.map((row) => ({ row, unverifiedParent: false }));
    while (pending.length) {
      const { row, unverifiedParent } = pending.pop()!;
      if (row.pid === launcher || row.pid === interactive) continue;
      const member = row.started ? job.membership(row.pid, row.started) : null;
      if (member === false) continue;
      // The system list includes inaccessible services as well as agents.
      if (
        unverifiedParent &&
        (row.started ||
          byPid.get(row.ppid)?.started ||
          isCodexOrClaude(row) ||
          /^agy$/i.test(row.name ?? '') ||
          windowsProcessEnvironment(row.pid))
      ) {
        if (member === null || this.sameWindowsTerminal(shell, row) !== false)
          failedRechecks.add(row.ppid);
        continue;
      }
      if (member && row.started) {
        const terminal = terminalMarker(row.pid);
        if (!job.includes(row.pid, row.started) || !job.includes(interactive, shell.started)) {
          failedRechecks.add(row.pid);
          continue;
        }
        if (!marker) {
          incomplete.set(row.pid, row);
          continue;
        }
        if (terminal) {
          if (terminal === marker) {
            if (isCodexOrClaude(row)) localClients.add(row);
            else roots.add(row);
          }
          continue;
        }
      }
      const reader = isCodexOrClaude(row) || (member && /^node(?:js)?$/i.test(row.name ?? ''));
      if (reader && (!row.started || BigInt(row.started) >= BigInt(shell.started)))
        incomplete.set(row.pid, row);
      for (const child of children.get(row.pid) ?? []) {
        if (row.started && child.started && BigInt(child.started) < BigInt(row.started)) continue;
        pending.push({ row: child, unverifiedParent: member === null });
      }
      children.delete(row.pid);
    }
    const linked = rows.map((row) => (roots.has(row) ? { ...row, ppid: interactive } : row));
    if (!localClients.size) return linked;
    const visible = checks.foreground(linked);
    return linked.map((row) =>
      localClients.has(row) && !visible.has(row.pid) ? { ...row, ppid: interactive } : row,
    );
  }

  /** Identity of the Bash reading the startup file, or false until it joins the job. */
  attachWindowsShell(pid: number, variable: string): Shell | false {
    if (!this.job) return false;
    let attached: Shell | false = false;
    // Git's bin/bash.exe launches usr/bin/bash.exe. Adding only the launcher is too late.
    for (const row of windowsProcesses()) {
      if (row.pid !== pid && !/^bash$/i.test(row.name)) continue;
      const started = windowsProcessStart(row.pid);
      if (!started || !windowsProcessEnvironment(row.pid)?.includes(variable)) continue;
      if (this.job.add(row.pid, started) && row.pid === pid) attached = { pid, started };
    }
    return attached;
  }
}

type Shell = { pid: number; started: string };

async function programs(variable: string, family: ProcessFamily, shells: Shell[] = []) {
  const { known, macParents, reapers } = family;
  const windows = process.platform === 'win32';
  const rows = await nextScan();

  const own = new Map<number, string>();
  const unmarked: typeof rows = [];
  for (const row of rows) {
    const { pid, ppid, started, marker, parentId } = row;
    if (marker && marker !== OWNER && marker !== variable) continue;
    if (
      marker === variable ||
      known.get(pid) === started ||
      reapers.get(pid) === started ||
      family.job?.includes(pid, started) ||
      (parentId && macParents.has(parentId)) ||
      (!windows &&
        ppid === process.pid &&
        (family.closedShells.get(pid) === started ||
          shells.some((shell) => shell.pid === pid && shell.started === started)))
    ) {
      own.set(pid, started);
    } else unmarked.push(row);
  }
  const children = Map.groupBy(unmarked, (row) => row.ppid);
  const macIds = new Map<number, bigint>();
  if (process.platform === 'darwin') {
    for (const row of rows) if (row.uniqueId) macIds.set(row.pid, row.uniqueId);
  }
  const numericStarts = windows || process.platform === 'linux' || process.platform === 'darwin';
  // A Map iterator also visits the children added during the walk.
  for (const [pid, started] of own) {
    const uniqueId = macIds.get(pid);
    if (uniqueId) macParents.add(uniqueId);
    const candidates = children.get(pid);
    if (!candidates || (numericStarts && currentStart(pid) !== started)) continue;
    for (const child of candidates) {
      if (child.parentId && child.parentId !== uniqueId) continue;
      // Parent IDs can outlive the parent on Windows or be reused mid-scan on Unix.
      if (numericStarts && BigInt(child.started) < BigInt(started)) continue;
      own.set(child.pid, child.started);
    }
  }
  for (const [pid, started] of own) known.set(pid, started);
  return own;
}

/**
 * Call before closing the terminals, then call the returned function after they exit.
 * Reuse the family from launch on retry, even after the terminals have exited.
 */
export async function trackSessionPrograms(
  sessionId: string,
  shells: Shell[],
  family: ProcessFamily,
): Promise<() => Promise<void>> {
  const variable = OWNER + sessionId;
  const initial = await programs(variable, family, shells);
  if (family.job) {
    for (const [pid, started] of initial) {
      if (family.job.includes(pid, started) || family.job.add(pid, started)) continue;
      if (windowsProgramRuns(pid, started))
        throw new RpcError('Could not track a session program before closing.', 'unavailable');
    }
  }

  return async () => {
    let start: number | undefined;
    let forced = false;
    const signaled = new Map<number, string>();
    for (;;) {
      let current = await programs(variable, family);
      // A launcher can exit while the scan runs, before it sees the new server.
      if (!current.size) current = await programs(variable, family);
      if (!current.size && !family.job?.remain() && !family.reapers.size) return;
      const starts = process.platform === 'win32' ? null : await programs(variable, family);
      const now = performance.now();
      start ??= now;
      if (forced && now - start >= STOP_MS) {
        if (starts?.size === 0 && !family.reapers.size && !(await programs(variable, family)).size)
          return;
        break;
      }
      forced = process.platform === 'win32' || now - start >= GRACE_MS;
      for (const [pid, started] of current) {
        if (family.reapers.get(pid) === started) continue;
        if (!starts) {
          endWindowsProgram(pid, started);
        } else {
          if (starts.get(pid) !== started) continue;
          if (!forced && signaled.get(pid) === started) continue;
          if (
            (process.platform === 'linux' || process.platform === 'darwin') &&
            currentStart(pid) !== started
          )
            continue;
          try {
            process.kill(pid, forced ? 'SIGKILL' : 'SIGTERM');
            signaled.set(pid, started);
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== 'ESRCH' && code !== 'EPERM') throw error;
          }
        }
      }
      await sleep(50);
    }
    throw new RpcError(
      'Some programs are still running. Try stopping the session again.',
      'unavailable',
    );
  };
}
