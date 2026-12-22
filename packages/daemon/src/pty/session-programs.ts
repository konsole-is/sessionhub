import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { RpcError } from '@sessionhub/protocol';
import { macProcessVariable } from '@sessionhub/protocol/node';
import { endWindowsPrograms } from '@sessionhub/protocol/windows';
import { readProcesses } from './background-commands.ts';

const OWNER = 'SESSIONHUB_PROCESS_OWNER=';
const GRACE_MS = 500;
const STOP_MS = 2000;

function owner(pid: number): string | undefined {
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

async function unixPrograms(variable: string, known: Map<number, string>, shells: number[] = []) {
  const rows = await readProcesses();
  if (!rows.some((row) => row.pid === process.pid))
    throw new RpcError('Could not list processes.', 'unavailable');

  const own = new Map<number, string>();
  const unmarked: { pid: number; ppid: number; started: string }[] = [];
  for (const { pid, ppid, started, zombie } of rows) {
    if (!started || zombie || !Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid)
      continue;
    const marker = owner(pid);
    if (marker && marker !== variable) continue;
    if (
      marker === variable ||
      known.get(pid) === started ||
      (ppid === process.pid && shells.includes(pid))
    ) {
      own.set(pid, started);
    } else unmarked.push({ pid, ppid, started });
  }
  const children = Map.groupBy(unmarked, (row) => row.ppid);
  // A Map iterator also visits the children added during the walk.
  for (const pid of own.keys()) {
    for (const child of children.get(pid) ?? []) own.set(child.pid, child.started);
  }
  return own;
}

/**
 * Call before closing the terminals, then call the returned function after they exit.
 * A child can clear its environment, so remember descendants while the parents still
 * run. A detached server can lose its parent before Stop but keep the owner variable.
 */
export async function trackSessionPrograms(
  sessionId: string,
  shells: number[],
): Promise<() => Promise<void>> {
  const variable = OWNER + sessionId;
  let known =
    process.platform === 'win32'
      ? new Map<number, string>()
      : await unixPrograms(variable, new Map(), shells);

  return async () => {
    const start = performance.now();
    const signaled = new Map<number, string>();
    do {
      if (process.platform === 'win32') {
        if (!endWindowsPrograms(variable)) return;
      } else {
        known = await unixPrograms(variable, known);
        if (!known.size) return;
        const force = performance.now() - start >= GRACE_MS;
        for (const [pid, started] of known) {
          if (!force && signaled.get(pid) === started) continue;
          try {
            process.kill(pid, force ? 'SIGKILL' : 'SIGTERM');
            signaled.set(pid, started);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
          }
        }
      }
      await sleep(50);
    } while (performance.now() - start < STOP_MS);
    throw new RpcError(
      'Some programs are still running. Try stopping the session again.',
      'unavailable',
    );
  };
}
