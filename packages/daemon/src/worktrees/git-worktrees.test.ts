import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { linkedWorktrees } from './git-worktrees.ts';
import { MARKER_FILE } from './hooks.ts';
import { testRepo } from './test-repo.ts';

describe('linkedWorktrees', () => {
  it('lists the linked worktrees with their branch, head and marker, from any of them', async () => {
    const { home, dir, git } = testRepo();
    git(dir, 'worktree', 'add', '-q', join(home, 'feat-a'), '-b', 'feat/a');
    git(dir, 'worktree', 'add', '-q', '--detach', join(home, 'detached'));
    writeFileSync(join(dir, '.git/worktrees/feat-a', MARKER_FILE), 'session-1\n');
    const head = git(dir, 'rev-parse', 'HEAD');
    const found = await linkedWorktrees(join(home, 'detached'));
    expect(found?.main).toBe(dir);
    const byPath = [...found!.worktrees].sort((a, b) => a.path.localeCompare(b.path));
    expect(byPath).toEqual([
      expect.objectContaining({ path: join(home, 'detached'), branch: null, madeBy: null }),
      expect.objectContaining({
        path: join(home, 'feat-a'),
        branch: 'feat/a',
        head,
        madeBy: 'session-1',
        locked: false,
      }),
    ]);
    expect(byPath[1]!.createdAt).toBeGreaterThan(0);
  });

  it('leaves out a worktree whose folder is gone, and marks a locked one', async () => {
    const { home, dir, git } = testRepo();
    git(dir, 'worktree', 'add', '-q', join(home, 'gone'), '-b', 'gone');
    git(dir, 'worktree', 'add', '-q', join(home, 'kept'), '-b', 'kept');
    git(dir, 'worktree', 'lock', join(home, 'kept'));
    rmSync(join(home, 'gone'), { recursive: true });
    const found = await linkedWorktrees(dir);
    expect(found?.worktrees.map((worktree) => [worktree.branch, worktree.locked])).toEqual([
      ['kept', true],
    ]);
  });

  it('is null outside a repository', async () => {
    const { home } = testRepo();
    expect(await linkedWorktrees(home)).toBeNull();
  });
});
