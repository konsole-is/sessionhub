import { execFile } from 'node:child_process';
import { readdirSync, readlinkSync, realpathSync } from 'node:fs';

/**
 * The current folder of each process of the machine that the daemon may read, but its
 * own: from /proc on Linux and from `lsof` elsewhere. Rejects when it cannot list the
 * processes.
 */
export async function processFolders(): Promise<string[]> {
  return process.platform === 'linux' ? foldersFromProc() : foldersFromLsof();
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

/** Whether `folder` is `root` or a folder inside it. Both are real paths. */
export function isWithin(root: string, folder: string): boolean {
  return folder === root || folder.startsWith(root.endsWith('/') ? root : `${root}/`);
}

/**
 * Whether the folder or a declared folder of the session is `folder` or inside it. `folder`
 * is a real path. A session folder that is gone counts by its stored path.
 */
export function sessionUsesFolder(
  session: { cwd: string; workspaces: string[] },
  folder: string,
): boolean {
  return [session.cwd, ...session.workspaces].some((dir) => isWithin(folder, realOrSame(dir)));
}

/** The real path of `path`, or `path` itself when it is gone. */
export function realOrSame(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}
