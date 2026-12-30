import { existsSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CreatedWorktree } from '@sessionhub/protocol';
import * as gitCommands from '../git/git.ts';
import { deleteBranchAt, removeUnusedWorktree } from './remove-unused.ts';
import { gitThatCannotListConfig, testRepo, withFilteredSubmodule } from './test-repo.ts';

describe('removeUnusedWorktree', () => {
  const homes: string[] = [];

  afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });

  /** A repository with a session worktree on a new branch at main, as sessionhub makes one. */
  function sessionWorktree() {
    const repo = testRepo();
    homes.push(repo.home);
    const path = join(repo.home, 'widgets-3f9a2c1d');
    const branch = 'session/3f9a2c1d';
    repo.git(repo.dir, 'worktree', 'add', '-q', '--no-track', '-b', branch, path, 'main');
    const created: CreatedWorktree = {
      path,
      branch,
      baseCommit: repo.git(repo.dir, 'rev-parse', 'main'),
      baseRef: 'main',
    };
    const branchExists = () => repo.git(repo.dir, 'branch', '--list', branch).length > 0;
    return { ...repo, created, branchExists };
  }

  it('removes an unused worktree and its branch', async () => {
    const { created, branchExists } = sessionWorktree();
    expect(await removeUnusedWorktree(created, false)).toBe('removed');
    expect(existsSync(created.path)).toBe(false);
    expect(branchExists()).toBe(false);
  });

  it('keeps a clean checkout and its branch when cancelling a launch', async () => {
    const { created, branchExists } = sessionWorktree();
    expect(await removeUnusedWorktree(created, false, true)).toBe('kept');
    expect(existsSync(created.path)).toBe(true);
    expect(branchExists()).toBe(true);
  });

  it('keeps the worktree when git cannot list the filters of the worktree', async () => {
    const { created, home, branchExists } = sessionWorktree();
    vi.stubEnv(
      'PATH',
      `${gitThatCannotListConfig(home, 'widgets-3f9a2c1d')}${delimiter}${process.env.PATH}`,
    );
    try {
      expect(await removeUnusedWorktree(created, false)).toBe('kept');
    } finally {
      vi.unstubAllEnvs();
    }
    expect(existsSync(created.path)).toBe(true);
    expect(branchExists()).toBe(true);
  });

  it('runs no clean filter that a submodule of the worktree configures, and keeps the worktree', async () => {
    const repo = testRepo();
    homes.push(repo.home);
    const path = join(repo.home, 'widgets-3f9a2c1d');
    const marker = withFilteredSubmodule(repo.home, repo.dir, repo.git, path);
    const created: CreatedWorktree = {
      path,
      branch: 'session/3f9a2c1d',
      baseCommit: repo.git(repo.dir, 'rev-parse', 'main'),
      baseRef: 'main',
    };
    expect(await removeUnusedWorktree(created, false)).toBe('kept');
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(path)).toBe(true);
  });

  it('keeps a worktree with a commit', async () => {
    const { created, git, branchExists } = sessionWorktree();
    writeFileSync(join(created.path, 'new.txt'), 'new\n');
    git(created.path, 'add', '.');
    git(created.path, 'commit', '-q', '-m', 'work');
    expect(await removeUnusedWorktree(created, false)).toBe('kept');
    expect(existsSync(join(created.path, 'new.txt'))).toBe(true);
    expect(branchExists()).toBe(true);
  });

  it('keeps one with an uncommitted change', async () => {
    const { created, branchExists } = sessionWorktree();
    writeFileSync(join(created.path, 'base.txt'), 'changed\n');
    expect(await removeUnusedWorktree(created, false)).toBe('kept');
    expect(existsSync(created.path)).toBe(true);
    expect(branchExists()).toBe(true);
  });

  it('keeps one with a new file that git does not ignore', async () => {
    const { created } = sessionWorktree();
    writeFileSync(join(created.path, 'notes.txt'), 'notes\n');
    expect(await removeUnusedWorktree(created, false)).toBe('kept');
    expect(existsSync(join(created.path, 'notes.txt'))).toBe(true);
  });

  it('keeps one whose branch was renamed', async () => {
    const { created, git } = sessionWorktree();
    git(created.path, 'branch', '-m', 'fix-login');
    expect(await removeUnusedWorktree(created, false)).toBe('kept');
    expect(existsSync(created.path)).toBe(true);
    expect(git(created.path, 'branch', '--list', 'fix-login')).not.toBe('');
  });

  it('keeps one whose branch is not checked out in it', async () => {
    const { created, git, branchExists } = sessionWorktree();
    git(created.path, 'checkout', '-q', '--detach');
    expect(await removeUnusedWorktree(created, false)).toBe('kept');
    expect(existsSync(created.path)).toBe(true);
    expect(branchExists()).toBe(true);
  });

  it('keeps one with an upstream', async () => {
    const { created, git, dir, branchExists } = sessionWorktree();
    git(dir, 'config', `branch.${created.branch}.remote`, '.');
    git(dir, 'config', `branch.${created.branch}.merge`, 'refs/heads/main');
    expect(await removeUnusedWorktree(created, false)).toBe('kept');
    expect(existsSync(created.path)).toBe(true);
    expect(branchExists()).toBe(true);
  });

  it.each([true, false])(
    'keeps an ignored .env only during launch cancellation (starting %s)',
    async (starting) => {
      const { created, git, dir } = sessionWorktree();
      writeFileSync(join(dir, '.gitignore'), '.env\n');
      git(dir, 'add', '.gitignore');
      git(dir, 'commit', '-q', '-m', 'ignore .env');
      git(created.path, 'merge', '-q', '--ff-only', 'main');
      const atMain = { ...created, baseCommit: git(dir, 'rev-parse', 'main') };
      writeFileSync(join(created.path, '.env'), 'TOKEN=1\n');
      const result = await removeUnusedWorktree(atMain, false, starting);
      expect(result).toBe(starting ? 'kept' : 'removed');
      expect(existsSync(created.path)).toBe(starting);
      expect(existsSync(join(created.path, '.env'))).toBe(starting);
    },
  );

  it('keeps one that holds another worktree with uncommitted work', async () => {
    const { created, git, dir, branchExists } = sessionWorktree();
    writeFileSync(join(dir, '.gitignore'), '.claude/\n');
    git(dir, 'add', '.gitignore');
    git(dir, 'commit', '-q', '-m', 'ignore .claude');
    git(created.path, 'merge', '-q', '--ff-only', 'main');
    const atMain = { ...created, baseCommit: git(dir, 'rev-parse', 'main') };
    const nested = join(created.path, '.claude', 'worktrees', 'demo');
    git(dir, 'worktree', 'add', '-q', '-b', 'demo', nested, 'main');
    writeFileSync(join(nested, 'work.txt'), 'work\n');
    expect(await removeUnusedWorktree(atMain, false)).toBe('holds-worktree');
    expect(existsSync(join(nested, 'work.txt'))).toBe(true);
    expect(branchExists()).toBe(true);
  });

  it('keeps the branch when another worktree has it checked out', async () => {
    const { created, git, home, branchExists } = sessionWorktree();
    const sibling = join(home, 'sibling');
    git(created.path, 'worktree', 'add', '-q', '--force', sibling, created.branch);
    expect(await removeUnusedWorktree(created, false)).toBe('branch-kept');
    expect(existsSync(created.path)).toBe(false);
    expect(branchExists()).toBe(true);
    expect(git(sibling, 'rev-parse', '--verify', 'HEAD')).toBe(created.baseCommit);
  });

  it('keeps the branch if the main checkout switches to it during the common directory lookup', async () => {
    const { created, git, dir } = sessionWorktree();
    const run = gitCommands.tryGit;
    const lookup = vi
      .spyOn(gitCommands, 'tryGit')
      .mockImplementation(async (cwd, args, ...rest) => {
        const result = await run(cwd, args, ...rest);
        if (args.includes('--git-common-dir') && !existsSync(created.path))
          git(dir, 'switch', '-q', created.branch);
        return result;
      });
    try {
      expect(await removeUnusedWorktree(created, false)).toBe('branch-kept');
      expect(git(dir, 'branch', '--show-current')).toBe(created.branch);
      expect(git(dir, 'rev-parse', '--verify', 'HEAD')).toBe(created.baseCommit);
    } finally {
      lookup.mockRestore();
    }
  });

  it('keeps one another live session uses', async () => {
    const { created, branchExists } = sessionWorktree();
    expect(await removeUnusedWorktree(created, true)).toBe('kept');
    expect(existsSync(created.path)).toBe(true);
    expect(branchExists()).toBe(true);
  });

  it('keeps one whose branch does not start with the session prefix', async () => {
    const { created, git, dir } = sessionWorktree();
    const path = join(dir, '..', 'widgets-other');
    git(dir, 'worktree', 'add', '-q', '--no-track', '-b', 'feature', path, 'main');
    const other = { ...created, path, branch: 'feature' };
    expect(await removeUnusedWorktree(other, false)).toBe('kept');
    expect(existsSync(path)).toBe(true);
  });

  it('removes one whose base is ahead of HEAD of the main checkout, with its branch', async () => {
    const { created, git, dir, home, branchExists } = sessionWorktree();
    git(dir, 'branch', 'upstream-main');
    const ahead = join(home, 'widgets-ahead');
    git(dir, 'worktree', 'add', '-q', ahead, 'upstream-main');
    writeFileSync(join(ahead, 'next.txt'), 'next\n');
    git(ahead, 'add', '.');
    git(ahead, 'commit', '-q', '-m', 'next');
    git(created.path, 'merge', '-q', '--ff-only', 'upstream-main');
    const beyondMain = { ...created, baseCommit: git(dir, 'rev-parse', 'upstream-main') };
    expect(await removeUnusedWorktree(beyondMain, false)).toBe('removed');
    expect(existsSync(created.path)).toBe(false);
    expect(branchExists()).toBe(false);
  });

  it('returns branch-kept, with the folder gone, when git cannot delete the branch', async () => {
    const { created, dir, branchExists } = sessionWorktree();
    writeFileSync(join(dir, '.git', 'refs', 'heads', `${created.branch}.lock`), '');
    expect(await removeUnusedWorktree(created, false)).toBe('branch-kept');
    expect(existsSync(created.path)).toBe(false);
    expect(branchExists()).toBe(true);
  });

  it('runs no filter program of the repository while it checks and removes', async () => {
    const { created, git, dir, home } = sessionWorktree();
    const marker = join(home, 'filter-ran');
    git(dir, 'config', 'filter.mark.clean', `touch '${marker}'; cat`);
    writeFileSync(join(dir, '.git', 'info', 'attributes'), '* filter=mark\n');
    // A new modification time makes git read the file again, through its clean filter.
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(created.path, 'base.txt'), later, later);
    expect(await removeUnusedWorktree(created, false)).toBe('removed');
    expect(existsSync(marker)).toBe(false);
  });

  it('returns kept, without an error, when the folder is not there', async () => {
    const { created, home, branchExists } = sessionWorktree();
    const gone = { ...created, path: join(home, 'gone') };
    expect(await removeUnusedWorktree(gone, false)).toBe('kept');
    expect(branchExists()).toBe(true);
  });
});

describe('deleteBranchAt', () => {
  const homes: string[] = [];

  afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });

  function repoWithBranch() {
    const repo = testRepo();
    homes.push(repo.home);
    repo.git(repo.dir, 'branch', 'session/3f9a2c1d');
    const commit = repo.git(repo.dir, 'rev-parse', 'main');
    const branchAt = () =>
      repo.git(repo.dir, 'branch', '--list', '--format=%(objectname)', 'session/3f9a2c1d');
    return { ...repo, commit, branchAt };
  }

  it('deletes a branch that still points at the commit', async () => {
    const { dir, commit, branchAt } = repoWithBranch();
    expect(await deleteBranchAt(dir, 'session/3f9a2c1d', commit)).toBe(true);
    expect(branchAt()).toBe('');
  });

  it('keeps a branch when Git cannot refresh worktree claims', async () => {
    const { dir, commit, branchAt } = repoWithBranch();
    const run = gitCommands.tryGit;
    let listed = false;
    const lookup = vi
      .spyOn(gitCommands, 'tryGit')
      .mockImplementation(async (cwd, args, ...rest) => {
        if (args[0] === 'worktree' && args[1] === 'list') {
          if (listed) return null;
          listed = true;
        }
        return run(cwd, args, ...rest);
      });
    try {
      expect(await deleteBranchAt(dir, 'session/3f9a2c1d', commit)).toBe(false);
      expect(branchAt()).toBe(commit);
    } finally {
      lookup.mockRestore();
    }
  });

  it('leaves a branch that moved past the commit', async () => {
    const { dir, git, commit, branchAt } = repoWithBranch();
    git(dir, 'checkout', '-q', 'session/3f9a2c1d');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'work');
    const moved = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'checkout', '-q', 'main');
    expect(await deleteBranchAt(dir, 'session/3f9a2c1d', commit)).toBe(false);
    expect(branchAt()).toBe(moved);
  });
});
