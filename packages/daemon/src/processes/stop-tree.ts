import { execFile, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

/**
 * How to start a program so that `stopTree` can stop it with every program that it starts:
 * in a process group of its own, or on Windows, which has none, without a console window.
 */
export const TREE_OPTIONS =
  process.platform === 'win32' ? { windowsHide: true } : { detached: true };

/**
 * Kills a program that started with `TREE_OPTIONS`, and every program that it started. On
 * Windows it does nothing once the program itself ended, because nothing then leads to the
 * programs that it left.
 */
export function stopTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    execFile(taskkill, ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {
      // It also fails for a program that ended in the meantime.
    });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // The group is already gone.
  }
}
