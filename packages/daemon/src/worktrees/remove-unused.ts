import { resolve } from 'node:path';
import type { CreatedWorktree } from '@sessionhub/protocol';
import { git } from '../git/git.ts';
import { SESSION_BRANCH_PREFIX } from './session-worktree-names.ts';

/** The trimmed output of git, or null when git fails. */
async function tryGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await git(cwd, args)).trim();
  } catch {
    return null;
  }
}

/**
 * Removes a session worktree and its branch when the session left no trace in it: HEAD is
 * still the base commit, nothing is uncommitted (ignored files aside), the branch is still
 * `created.branch`, checked out there and without an upstream, and `inUseByOtherSession` is
 * false. It also keeps both when HEAD of the main checkout does not contain the base commit,
 * because `git branch -d` then refuses the branch. Never forces a removal: when a check or a
 * git step fails, it returns 'kept', and what is left stays on disk.
 */
export async function removeUnusedWorktree(
  created: CreatedWorktree,
  inUseByOtherSession: boolean,
): Promise<'removed' | 'kept'> {
  if (inUseByOtherSession || !(await isUnused(created))) return 'kept';
  const commonDir = await tryGit(created.path, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ]);
  if (!commonDir) return 'kept';
  // The commands run in the repository's git folder, because the worktree folder goes away.
  const gitDir = resolve(commonDir);
  // Checked before the folder goes, so that a refused `git branch -d` leaves both in place.
  const merged = await tryGit(gitDir, [
    'merge-base',
    '--is-ancestor',
    `refs/heads/${created.branch}`,
    'HEAD',
  ]);
  if (merged === null) return 'kept';
  if ((await tryGit(gitDir, ['worktree', 'remove', created.path])) === null) return 'kept';
  if ((await tryGit(gitDir, ['branch', '-d', '--', created.branch])) === null) return 'kept';
  return 'removed';
}

async function isUnused({ path, branch, baseCommit }: CreatedWorktree): Promise<boolean> {
  if (!branch.startsWith(SESSION_BRANCH_PREFIX)) return false;
  if ((await tryGit(path, ['rev-parse', '--verify', 'HEAD'])) !== baseCommit) return false;
  if ((await tryGit(path, ['symbolic-ref', '-q', 'HEAD'])) !== `refs/heads/${branch}`) return false;
  const upstream = await tryGit(path, [
    'for-each-ref',
    '--format=%(upstream)',
    `refs/heads/${branch}`,
  ]);
  if (upstream !== '') return false;
  return (await tryGit(path, ['status', '--porcelain', '--untracked-files=all'])) === '';
}
