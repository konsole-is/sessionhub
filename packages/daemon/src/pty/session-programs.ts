import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { RpcError } from '@sessionhub/protocol';
import { macProcessInfo, macProcessVariable } from '@sessionhub/protocol/node';
import {
  endWindowsProgram,
  windowsProcessEnvironment,
  windowsProcessStart,
  windowsProgramsAtStop,
} from '@sessionhub/protocol/windows';
import { linuxProcess, readProcesses } from './background-commands.ts';

const OWNER = 'SESSIONHUB_PROCESS_OWNER=';
const GRACE_MS = 500;
const STOP_MS = 2000;

let lastScan = Promise.resolve();
let queuedScan: ReturnType<typeof scan> | undefined;

async function processesAtStop() {
  if (process.platform === 'win32') return windowsProgramsAtStop();
  const rows = await readProcesses();
  if (process.platform !== 'darwin') return rows;
  // macOS ps rounds start times to seconds. A PID can be reused within that second.
  return rows.flatMap((row) => {
    const info = macProcessInfo(row.pid);
    return info ? [{ ...row, ...info }] : [];
  });
}

async function scan() {
  const rows = await processesAtStop();
  if (!rows.some((row) => row.pid === process.pid))
    throw new RpcError('Could not list processes.', 'unavailable');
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
    return [{ pid, ppid, started, marker }];
  });
}

/** The creation time used in a Stop scan, or undefined if the process is unreadable. */
export function currentStart(pid: number) {
  if (process.platform === 'win32') return windowsProcessStart(pid);
  if (process.platform === 'darwin') return macProcessInfo(pid)?.started;
  return linuxProcess(pid)?.started;
}

function nextScan() {
  // A bulk archive can exhaust file descriptors with one ps per session. Only share a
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

type Shell = { pid: number; started: string };

async function programs(variable: string, known: Map<number, string>, shells: Shell[] = []) {
  const windows = process.platform === 'win32';
  const rows = await nextScan();

  const own = new Map<number, string>();
  const unmarked: { pid: number; ppid: number; started: string }[] = [];
  for (const { pid, ppid, started, marker } of rows) {
    if (marker && marker !== OWNER && marker !== variable) continue;
    if (
      marker === variable ||
      known.get(pid) === started ||
      (!windows &&
        ppid === process.pid &&
        shells.some((shell) => shell.pid === pid && shell.started === started))
    ) {
      own.set(pid, started);
    } else unmarked.push({ pid, ppid, started });
  }
  const children = Map.groupBy(unmarked, (row) => row.ppid);
  const numericStarts = windows || process.platform === 'linux' || process.platform === 'darwin';
  // A Map iterator also visits the children added during the walk.
  for (const [pid, started] of own) {
    const candidates = children.get(pid);
    if (!candidates || (numericStarts && currentStart(pid) !== started)) continue;
    for (const child of candidates) {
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
 * Reuse the same map on retry. A child that cleared its environment loses its parent
 * when the terminal exits. Detached servers can still carry the owner variable.
 */
export async function trackSessionPrograms(
  sessionId: string,
  shells: Shell[],
  known: Map<number, string>,
): Promise<() => Promise<void>> {
  const variable = OWNER + sessionId;
  await programs(variable, known, shells);

  return async () => {
    let start: number | undefined;
    let forced = false;
    const signaled = new Map<number, string>();
    for (;;) {
      let current = await programs(variable, known);
      // A launcher can exit while the scan runs, before it sees the new server.
      if (!current.size) current = await programs(variable, known);
      if (!current.size) return;
      const starts = process.platform === 'win32' ? null : await programs(variable, known);
      const now = performance.now();
      start ??= now;
      if (forced && now - start >= STOP_MS) {
        if (starts?.size === 0 && !(await programs(variable, known)).size) return;
        break;
      }
      forced = process.platform === 'win32' || now - start >= GRACE_MS;
      for (const [pid, started] of current) {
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
