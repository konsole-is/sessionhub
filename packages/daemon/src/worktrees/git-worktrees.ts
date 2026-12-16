import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { git } from '../git/git.ts';
import { MARKER_FILE } from './hooks.ts';

/** A linked worktree of a repository, as git lists it. */
export interface LinkedWorktree {
  /** The real path of the worktree's folder. */
  path: string;
  /** The checked-out branch, such as "feat/b", or null for a detached HEAD. */
  branch: string | null;
  head: string | null;
  /** The session id in its marker, or null without one. */
  madeBy: string | null;
  /** When git made the worktree, in ms. */
  createdAt: number;
  locked: boolean;
}

/**
 * The folder of the main worktree of the repository that `dir` is in, and its linked
 * worktrees, from `git worktree list`, without worktrees whose folder is gone. Null
 * outside a repository.
 */
export async function linkedWorktrees(
  dir: string,
): Promise<{ main: string; worktrees: LinkedWorktree[] } | null> {
  let common: string;
  let out: string;
  try {
    common = (await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
    out = await git(dir, ['worktree', 'list', '--porcelain', '-z']);
  } catch {
    return null;
  }
  const admin = adminFolders(common);
  const records: string[][] = [[]];
  for (const field of out.split('\0')) {
    if (field === '') records.push([]);
    else records.at(-1)!.push(field);
  }
  const valueOf = (record: string[], key: string) =>
    record.find((field) => field === key || field.startsWith(`${key} `))?.slice(key.length + 1);
  const main = realPath(valueOf(records[0]!, 'worktree') ?? '') ?? dirname(common);
  const found: LinkedWorktree[] = [];
  for (const record of records.slice(1)) {
    const value = (key: string) => valueOf(record, key);
    const listed = value('worktree');
    if (!listed || value('prunable') !== undefined || value('bare') !== undefined) continue;
    const path = realPath(listed);
    if (!path) continue;
    const folder = admin.get(path);
    const branch = value('branch');
    found.push({
      path,
      branch: branch?.startsWith('refs/heads/') ? branch.slice('refs/heads/'.length) : null,
      head: value('HEAD') ?? null,
      madeBy: folder ? readMarker(folder) : null,
      createdAt: folder ? createdAt(folder) : 0,
      locked: value('locked') !== undefined,
    });
  }
  return { main, worktrees: found };
}

/** The private git folder of each linked worktree, by the real path of its folder. */
function adminFolders(common: string): Map<string, string> {
  const folders = new Map<string, string>();
  let names: string[];
  try {
    names = readdirSync(join(common, 'worktrees'));
  } catch {
    return folders;
  }
  for (const name of names) {
    const folder = join(common, 'worktrees', name);
    try {
      // `gitdir` holds the path of the worktree's `.git` file.
      const target = readFileSync(join(folder, 'gitdir'), 'utf8').trim();
      const path = realPath(dirname(isAbsolute(target) ? target : resolve(folder, target)));
      if (path) folders.set(path, folder);
    } catch {
      // A folder that git is still writing, or one that is not a worktree's.
    }
  }
  return folders;
}

/** The session id in the marker of the linked worktree at `root`, or null without one. */
export async function worktreeMaker(root: string): Promise<string | null> {
  try {
    const gitDir = (await git(root, ['rev-parse', '--path-format=absolute', '--git-dir'])).trim();
    return readMarker(gitDir);
  } catch {
    return null;
  }
}

function readMarker(folder: string): string | null {
  try {
    return readFileSync(join(folder, MARKER_FILE), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

/** `commondir` is written when git makes the worktree and never changes after. */
function createdAt(folder: string): number {
  try {
    return statSync(join(folder, 'commondir')).mtimeMs;
  } catch {
    return 0;
  }
}

function realPath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}
