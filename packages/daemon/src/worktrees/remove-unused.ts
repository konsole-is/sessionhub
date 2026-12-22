import { existsSync } from 'node:fs';
import { lstat, mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { CreatedWorktree } from '@sessionhub/protocol';
import { ignoredFiles, tryGit, withoutRepoFilters } from '../git/git.ts';
import { SESSION_BRANCH_PREFIX } from './session-worktree-names.ts';
import { folderIdentity, isWithin, pathFromGit, realPathOrSame } from '../fs/folders.ts';
import { MARKER_FILE, readMarker } from './hooks.ts';

/**
 * Removes the worktree and branch only at the base commit on the original branch, with
 * no upstream, local edits, checked-out submodules or other sessions using it. Supply the
 * identity check for a cancelled launch to retain the branch and any ignored files.
 * Never forces removal. 'kept' retains the checkout. It returns 'branch-kept'
 * when git removed the folder but not the branch, and 'holds-worktree', with nothing
 * changed, when the folder contains another checkout.
 */
export async function removeUnusedWorktree(
  created: CreatedWorktree,
  inUseByOtherSession: boolean,
  unchanged?: () => boolean,
): Promise<'removed' | 'kept' | 'branch-kept' | 'holds-worktree'> {
  if (inUseByOtherSession) return 'kept';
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
  // Git can check the tip at deletion, but a new checkout or same-tip replacement can race rollback.
  if (unchanged)
    return (await removeCancelledWorktree(gitDir, created, env, unchanged))
      ? 'branch-kept'
      : 'kept';
  if ((await tryGit(gitDir, ['worktree', 'remove', created.path], env)) === null) return 'kept';
  return (await deleteBranchAt(gitDir, created.branch, created.baseCommit, env))
    ? 'removed'
    : 'branch-kept';
}

/** Git removes ignored files even without force. Only remove from a private path. */
export async function removeCancelledWorktree(
  repo: string,
  { path, branch, baseCommit }: Pick<CreatedWorktree, 'path' | 'branch' | 'baseCommit'>,
  env: NodeJS.ProcessEnv,
  unchanged: () => boolean,
): Promise<boolean> {
  const stage = await mkdtemp(join(dirname(path), '.sessionhub-')).catch(() => null);
  if (!stage) return false;
  const moved = join(stage, 'checkout');
  try {
    const dir = await tryGit(path, ['rev-parse', '--absolute-git-dir'], env);
    if (!dir || (await ignoredFiles(path)).length) return false;
    const privateDir = pathFromGit(dir);
    const marker = join(privateDir, MARKER_FILE);
    const owner = readMarker(marker);
    const original = folderIdentity(path);
    const registration = folderIdentity(privateDir);
    if (
      !original ||
      !registration ||
      !unchanged() ||
      (await tryGit(repo, ['worktree', 'move', path, moved], env)) === null
    )
      return false;
    if (
      folderIdentity(moved) !== original ||
      (await tryGit(moved, ['rev-parse', '--absolute-git-dir', 'HEAD'], env)) !==
        `${dir}\n${baseCommit}` ||
      (await tryGit(moved, ['symbolic-ref', '-q', 'HEAD'], env)) !== `refs/heads/${branch}` ||
      (await tryGit(moved, ['ls-files', '--others', '-z'], env)) !== '' ||
      folderIdentity(moved) !== original ||
      folderIdentity(privateDir) !== registration ||
      readMarker(marker) !== owner
    )
      return false;
    return (await tryGit(repo, ['worktree', 'remove', moved], env)) !== null;
  } catch {
    return false;
  } finally {
    if (existsSync(moved)) {
      const free = await lstat(path).then(
        () => false,
        (err: NodeJS.ErrnoException) => err.code === 'ENOENT',
      );
      if (free) await tryGit(repo, ['worktree', 'move', moved, path], env);
      if (existsSync(moved)) process.stderr.write(`Kept cancelled worktree at ${moved}\n`);
    }
    await rmdir(stage).catch(() => {});
  }
}

/**
 * For ordinary archive only. Checks for other checkouts before asking Git to delete the
 * branch at `commit`. Returns whether Git deleted it.
 */
export async function deleteBranchAt(
  cwd: string,
  branch: string,
  commit: string,
  env?: NodeJS.ProcessEnv,
): Promise<boolean> {
  // `update-ref -d` also deletes a branch that another worktree has checked out.
  const worktrees = await worktreeList(cwd, env);
  if (!worktrees || worktrees.some((tree) => tree.branch === `refs/heads/${branch}`)) return false;
  const ref = `refs/heads/${branch}`;
  // `git branch -d` would compare with HEAD of the main checkout, which a base from a fresh
  // fetch is often ahead of. Deleting with the expected old value needs no such check.
  return (await tryGit(cwd, ['update-ref', '--no-deref', '-d', ref, commit])) !== null;
}

/**
 * Whether the folder contains another checkout, or null when Git or the directory
 * scan fails. Ignored checkouts do not show in the outer repository's status.
 */
export async function holdsWorktree(
  path: string,
  env?: NodeJS.ProcessEnv,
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
