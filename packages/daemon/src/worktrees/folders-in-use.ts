import { execFile } from 'node:child_process';
import { readdirSync, readlinkSync } from 'node:fs';
import { windowsProcesses, windowsProcessFolder } from '@sessionhub/protocol/windows';
import { isWithin, realPathOrSame } from '../fs/folders.ts';

/**
 * The current folder of each process of the machine that the daemon may read, but its
 * own: from /proc on Linux, from the memory of each process on Windows, and from `lsof`
 * elsewhere. Rejects when it cannot list the processes.
 */
export async function processFolders(): Promise<string[]> {
  if (process.platform === 'win32') return foldersFromWindows();
  return process.platform === 'linux' ? foldersFromProc() : foldersFromLsof();
}

function foldersFromWindows(): string[] {
  return windowsProcesses().flatMap(({ pid }) => {
    const folder = pid === process.pid ? null : windowsProcessFolder(pid);
    // The folder has the form that the program used, which can be a short name.
    return folder === null ? [] : [realPathOrSame(folder)];
  });
}

function foldersFromProc(): string[] {
  const folders: string[] = [];
  const entries = readdirSync('/proc');
  for (const entry of entries) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    try {
      folders.push(readlinkSync(`/proc/${entry}/cwd`));
    } catch {
      // A process of another user, or one that ended while the list was read.
    }
  }
  return folders;
}

function foldersFromLsof(): Promise<string[]> {
  return new Promise((resolve, reject) => {
    execFile(
      'lsof',
      ['-w', '-n', '-d', 'cwd', '-F', 'pn'],
      { maxBuffer: 16 * 1024 * 1024, timeout: 10_000 },
      (error, stdout) => {
        // lsof exits 1 when it could not read some processes, with the rest in stdout.
        if (error && !stdout) return reject(error);
        const folders: string[] = [];
        let pid = 0;
        for (const line of (stdout ?? '').split('\n')) {
          if (line.startsWith('p')) pid = Number(line.slice(1));
          else if (line.startsWith('n') && pid !== process.pid) folders.push(line.slice(1));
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
