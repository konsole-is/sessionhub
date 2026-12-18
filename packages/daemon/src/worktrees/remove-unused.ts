import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { CreatedWorktree } from '@sessionhub/protocol';
import { tryGit, withoutRepoFilters } from '../git/git.ts';
import { SESSION_BRANCH_PREFIX } from './session-worktree-names.ts';
import { isWithin, realPathOrSame } from '../fs/folders.ts';

/**
 * Removes a session worktree and its branch when the session left no trace in it: HEAD is
 * still the base commit, nothing is uncommitted (ignored files aside), the branch is still
 * `created.branch`, checked out there and without an upstream, no submodule is checked
 * out in it, and `inUseByOtherSession` is false. Never forces a removal. 'kept' means that nothing changed. It returns 'branch-kept'
 * when git removed the folder but not the branch, and 'holds-worktree', with nothing
 * changed, when another worktree of the repository is inside the folder.
 */
export async function removeUnusedWorktree(
  created: CreatedWorktree,
  inUseByOtherSession: boolean,
): Promise<'removed' | 'kept' | 'branch-kept' | 'holds-worktree'> {
  if (inUseByOtherSession) return 'kept';
  // A filter program of the repository's configuration would run in the daemon when git
  // reads the files of the worktree.
  const env = await withoutRepoFilters(created.path).catch(() => null);
  if (!env || !(await isUnused(created, env))) return 'kept';
  const nested = await holdsWorktree(created.path, env);
  if (nested === null) return 'kept';
  if (nested) return 'holds-worktree';
  const commonDir = await tryGit(created.path, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ]);
  if (!commonDir) return 'kept';
  // The commands run in the repository's git folder, because the worktree folder goes away.
  const gitDir = resolve(commonDir);
  if ((await tryGit(gitDir, ['worktree', 'remove', created.path], env)) === null) return 'kept';
  // `update-ref -d` also deletes a branch that another worktree has checked out.
  const others = await worktreeList(gitDir, env);
  if (others === null || others.some(({ branch }) => branch === `refs/heads/${created.branch}`))
    return 'branch-kept';
  return (await deleteBranchAt(gitDir, created.branch, created.baseCommit))
    ? 'removed'
    : 'branch-kept';
}

/**
 * Deletes the branch called `branch` of the repository that holds the folder `cwd`, only
 * while the branch still points at `commit`. Returns whether git deleted it.
 */
export async function deleteBranchAt(
  cwd: string,
  branch: string,
  commit: string,
): Promise<boolean> {
  // `git branch -d` would compare with HEAD of the main checkout, which a base from a fresh
  // fetch is often ahead of. Deleting with the expected old value needs no such check.
  return (await tryGit(cwd, ['update-ref', '-d', `refs/heads/${branch}`, commit])) !== null;
}

/**
 * Whether another worktree of the repository of `path` lies inside it, or null when git
 * fails. Its files do not show in the status of `path`.
 */
async function holdsWorktree(path: string, env: NodeJS.ProcessEnv): Promise<boolean | null> {
  const worktrees = await worktreeList(path, env);
  if (worktrees === null) return null;
  const root = realPathOrSame(path);
  return worktrees
    .map((worktree) => realPathOrSame(worktree.path))
    .some((folder) => folder !== root && isWithin(root, folder));
}

/** The worktrees that git lists for the repository of `cwd`, or null when git fails. */
async function worktreeList(
  cwd: string,
  env: NodeJS.ProcessEnv,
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
