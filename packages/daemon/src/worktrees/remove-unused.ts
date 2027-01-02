import { existsSync, lstatSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { CreatedWorktree } from '@sessionhub/protocol';
import { git, tryGit, withoutRepoFilters } from '../git/git.ts';
import { SESSION_BRANCH_PREFIX } from './session-worktree-names.ts';
import { isWithin, realPathOrSame } from '../fs/folders.ts';
import { readRegularFile } from '../fs/regular-file.ts';

/**
 * Removes the worktree and branch only at the base commit on the original branch, with
 * no upstream, local edits, checked-out submodules or other sessions using it.
 * Cancelled launches keep the checkout for explicit cleanup.
 * The caller can veto removal after the Git checks if a session resumed work.
 * Never forces removal. 'kept' retains the checkout, as does 'holds-worktree' for
 * nested checkouts. 'branch-kept' means Git removed only the folder.
 */
export async function removeUnusedWorktree(
  created: CreatedWorktree,
  inUseByOtherSession: boolean,
  cancelled = false,
  mayRemove?: () => boolean,
  refresh?: () => Promise<boolean>,
): Promise<'removed' | 'kept' | 'branch-kept' | 'holds-worktree'> {
  if (cancelled || inUseByOtherSession) return 'kept';
  // A filter program of the repository's configuration would run in the daemon when git
  // reads the files of the worktree.
  const env = await withoutRepoFilters(created.path).catch(() => null);
  if (!env || !(await isUnused(created, env))) return 'kept';
  const commonDir = await tryGit(created.path, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ]);
  if (!commonDir) return 'kept';
  // The commands run in the repository's git folder, because the worktree folder goes away.
  const gitDir = resolve(commonDir);
  const nested = await holdsWorktree(created.path, env);
  if (nested === null) return 'kept';
  if (nested) return 'holds-worktree';
  // Both the directory walk and the process scan can take time. Recheck Git after
  // refreshing the holders, including nested repositories unknown to Git.
  if (refresh) {
    if (!(await refresh()) || !(await isUnused(created, env))) return 'kept';
    const unchanged = await captureWorktreeDirectories(created.path, env);
    if (!unchanged || !(await refresh()) || !unchanged()) return 'kept';
  }
  if (mayRemove && !mayRemove()) return 'kept';
  if ((await tryGit(gitDir, ['worktree', 'remove', created.path], env)) === null) return 'kept';
  return (await deleteBranchAt(gitDir, created.branch, created.baseCommit, env))
    ? 'removed'
    : 'branch-kept';
}

/** Deletes the branch only at `commit` and after checking for other checkouts. */
export async function deleteBranchAt(
  cwd: string,
  branch: string,
  commit: string,
  env?: NodeJS.ProcessEnv,
): Promise<boolean> {
  // `update-ref -d` also deletes a branch that another worktree has checked out.
  const ref = `refs/heads/${branch}`;
  const worktrees = await worktreeList(cwd, env);
  if (!worktrees?.length || worktrees.some((tree) => tree.branch === ref)) return false;
  // A rebase or bisect reserves the original branch even if HEAD switches to another.
  const common = await tryGit(
    cwd,
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    env,
  );
  if (!common) return false;
  const dirs = [common];
  if (worktrees.length > 1) {
    const root = join(common, 'worktrees');
    const names = await readdir(root).catch(() => null);
    if (!names) return false;
    for (const name of names) dirs.push(join(root, name));
  }
  for (const dir of dirs) {
    for (const name of [
      'BISECT_START',
      'rebase-merge/head-name',
      'rebase-apply/head-name',
      'rebase-merge/update-refs',
    ]) {
      const path = join(dir, name);
      if (!existsSync(path)) continue;
      const file = readRegularFile(path, 256 * 1024);
      if (!file || file.truncated) return false;
      const lines = file.bytes.toString('utf8').split(/\r?\n/);
      if (lines.includes(ref) || (name === 'BISECT_START' && lines.includes(branch))) return false;
    }
  }
  if (!isDeepStrictEqual(worktrees, await worktreeList(cwd, env))) return false;
  // `git branch -d` would compare with HEAD of the main checkout, which a base from a fresh
  // fetch is often ahead of. Deleting with the expected old value needs no such check.
  return (await tryGit(cwd, ['update-ref', '--no-deref', '-d', ref, commit])) !== null;
}

function directoryStamp(path: string) {
  const info = lstatSync(path, { bigint: true });
  if (!info.isDirectory()) throw new Error('Worktree directory was replaced');
  return [info.dev, info.ino, info.nlink, info.size, info.mtimeNs, info.ctimeNs].join('/');
}

/**
 * Returns null for a nested checkout or a failed scan. Call the returned check
 * after the last process scan to catch new checkouts in existing subfolders.
 */
export async function captureWorktreeDirectories(path: string, env?: NodeJS.ProcessEnv) {
  const directories = new Map<string, string>();
  const nested = await holdsWorktree(path, env, (dir) => directories.set(dir, directoryStamp(dir)));
  if (nested !== false) return null;
  return () => {
    try {
      for (const [dir, stamp] of directories) {
        if (directoryStamp(dir) !== stamp) return false;
      }
      return true;
    } catch {
      return false;
    }
  };
}

/**
 * Whether the folder contains another checkout, or null when Git or the directory
 * scan fails. Ignored checkouts do not show in the outer repository's status.
 */
export async function holdsWorktree(
  path: string,
  env?: NodeJS.ProcessEnv,
  visit?: (dir: string) => void,
): Promise<boolean | null> {
  const worktrees = await worktreeList(path, env);
  if (worktrees === null) return null;
  const root = realPathOrSame(path);
  const registered = worktrees
    .map((worktree) => realPathOrSame(worktree.path))
    .some((folder) => folder !== root && isWithin(root, folder));
  if (registered) return true;
  // Git lists only worktrees of its own repository.
  const pending = [root];
  try {
    while (pending.length) {
      const dir = pending.pop()!;
      visit?.(dir);
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.name.toLowerCase() === '.git') {
          if (dir !== root || !entry.isFile()) return true;
        } else if (entry.isDirectory()) pending.push(join(dir, entry.name));
      }
    }
    return false;
  } catch {
    return null;
  }
}

/** The worktrees that git lists for the repository of `cwd`, or null when git fails. */
async function worktreeList(
  cwd: string,
  env?: NodeJS.ProcessEnv,
): Promise<{ path: string; branch: string | null }[] | null> {
  const out = await tryGit(cwd, ['worktree', 'list', '--porcelain', '-z'], env);
  if (out === null) return null;
  const worktrees: { path: string; branch: string | null }[] = [];
  for (const field of out.split('\0')) {
    if (field.startsWith('worktree '))
      worktrees.push({ path: field.slice('worktree '.length), branch: null });
    else if (field.startsWith('branch ') && worktrees.length > 0)
      worktrees.at(-1)!.branch = field.slice('branch '.length);
  }
  return worktrees;
}

async function isUnused(
  { path, branch, baseCommit }: CreatedWorktree,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  if (!branch.startsWith(SESSION_BRANCH_PREFIX)) return false;
  if ((await tryGit(path, ['rev-parse', '--verify', 'HEAD'])) !== baseCommit) return false;
  if ((await tryGit(path, ['symbolic-ref', '-q', 'HEAD'])) !== `refs/heads/${branch}`) return false;
  const upstream = await tryGit(path, [
    'for-each-ref',
    '--format=%(upstream)',
    `refs/heads/${branch}`,
  ]);
  if (upstream !== '') return false;
  if (await holdsSubmodule(path)) return false;
  // A changed file of a submodule would show only through the submodule's own filters.
  const status = ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=dirty'];
  return (await tryGit(path, status, env)) === '';
}

/** Whether a submodule is checked out in the worktree `path`, or git cannot list them. */
async function holdsSubmodule(path: string): Promise<boolean> {
  const staged = await tryGit(path, ['ls-files', '--stage', '-z']);
  if (staged === null) return true;
  return staged
    .split('\0')
    .filter((entry) => entry.startsWith('160000 '))
    .some((entry) => existsSync(join(path, entry.slice(entry.indexOf('\t') + 1), '.git')));
}

// Directory times miss staging and in-place edits. Only removal gets a final Git check.
export async function captureTrackedFiles(root: string) {
  const index = await tryGit(root, ['rev-parse', '--path-format=absolute', '--git-path', 'index']);
  if (!index) return () => false;
  const stamp = (path: string) => {
    try {
      const file = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (path === index && !file?.isFile()) return null;
      return (
        file && [file.dev, file.ino, file.mode, file.size, file.mtimeNs, file.ctimeNs].join('/')
      );
    } catch {
      return null;
    }
  };
  const indexBefore = stamp(index);
  if (!indexBefore) return () => false;
  const output = await git(root, ['ls-files', '--cached', '-z']).catch(() => null);
  if (output === null) return () => false;
  const paths = output
    .split('\0')
    .filter(Boolean)
    .map((file) => join(root, file));
  const before = paths.map(stamp);
  return () =>
    paths.every((path, i) => before[i] !== null && stamp(path) === before[i]) &&
    stamp(index) === indexBefore;
}
