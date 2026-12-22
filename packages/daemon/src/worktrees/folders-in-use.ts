import { execFile } from 'node:child_process';
import { readdirSync, readlinkSync, renameSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { windowsProcesses, windowsProcessFolder } from '@sessionhub/protocol/windows';
import { isWithin, realPathOrSame } from '../fs/folders.ts';

/**
 * The current folder of each readable process except the daemon and, when supplied,
 * the shell with PID `shellPid`. Rejects when it cannot list the processes.
 */
export async function processFolders(shellPid?: number): Promise<string[]> {
  const include = (pid: number) => pid !== process.pid && pid !== shellPid;
  if (process.platform === 'win32') return foldersFromWindows(include);
  return process.platform === 'linux' ? foldersFromProc(include) : foldersFromLsof(include);
}

/**
 * Whether a program holds the folder or something in it open, on Windows. There, git deletes
 * the files of such a worktree before it fails on the folder. `processFolders` does not see
 * a program that runs as administrator. False on other systems, where an open folder can go.
 */
export function isHeldOpen(folder: string): boolean {
  if (process.platform !== 'win32') return false;
  const name = basename(folder);
  const other = name.replace(/[a-z]/i, (letter) =>
    letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase(),
  );
  if (other === name) return false;
  // Windows refuses to rename a folder that is in use. Only the case of a letter changes, so
  // the path leads to the folder also when the second rename fails.
  const renamed = join(dirname(folder), other);
  try {
    renameSync(folder, renamed);
  } catch {
    return true;
  }
  try {
    renameSync(renamed, folder);
    return false;
  } catch {
    return true;
  }
}

function foldersFromWindows(include: (pid: number) => boolean): string[] {
  return windowsProcesses().flatMap(({ pid }) => {
    const folder = include(pid) ? windowsProcessFolder(pid) : null;
    // The folder has the form that the program used, which can be a short name.
    return folder === null ? [] : [realPathOrSame(folder)];
  });
}

function foldersFromProc(include: (pid: number) => boolean): string[] {
  const folders: string[] = [];
  const entries = readdirSync('/proc');
  for (const entry of entries) {
    if (!/^\d+$/.test(entry) || !include(Number(entry))) continue;
    try {
      folders.push(readlinkSync(`/proc/${entry}/cwd`));
    } catch {
      // A process of another user, or one that ended while the list was read.
    }
  }
  return folders;
}

function foldersFromLsof(include: (pid: number) => boolean): Promise<string[]> {
  return new Promise((resolve, reject) => {
    execFile(
      'lsof',
      ['-w', '-n', '-d', 'cwd', '-F', 'pn'],
      { maxBuffer: 16 * 1024 * 1024, timeout: 10_000 },
      (error, stdout) => {
        // lsof exits 1 when it could not read some processes, with the rest in stdout.
        if (error && (error.code !== 1 || error.killed || error.signal || !stdout))
          return reject(error);
        const folders: string[] = [];
        let pid = 0;
        for (const line of (stdout ?? '').split('\n')) {
          if (line.startsWith('p')) pid = Number(line.slice(1));
          else if (line.startsWith('n') && include(pid)) folders.push(line.slice(1));
        }
        resolve(folders);
      },
    );
  });
}

/**
 * Whether the folder or a declared folder of the session is `folder` or inside it. `folder`
 * is a real path. A session folder that is gone counts by its stored path.
 */
export function sessionUsesFolder(
  session: { cwd: string; workspaces: string[] },
  folder: string,
): boolean {
  return [session.cwd, ...session.workspaces].some((dir) => isWithin(folder, realPathOrSame(dir)));
}
