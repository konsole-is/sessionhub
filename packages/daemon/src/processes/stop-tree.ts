import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { windowsJob, type WindowsJob } from '@sessionhub/protocol/windows';

const jobs = new WeakMap<ChildProcess, WindowsJob>();

/**
 * Starts a program so that `stopTree` can stop it with every program that it starts: in a
 * process group of its own, or on Windows, which has none, in a job. Call `stopTree` also
 * when the program ended, because it lets go of the job.
 */
export function spawnTree(command: string, args: string[], options: SpawnOptions): ChildProcess {
  if (process.platform !== 'win32') return spawn(command, args, { ...options, detached: true });
  const job = windowsJob();
  const child = spawn(command, args, { ...options, windowsHide: true });
  if (child.pid) {
    job.add(child.pid);
    jobs.set(child, job);
  } else job.close();
  return child;
}

/** Kills a program that `spawnTree` started, and every program that it started and left. */
export function stopTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    const job = jobs.get(child);
    jobs.delete(child);
    job?.end();
    job?.close();
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // The group is already gone.
  }
}
