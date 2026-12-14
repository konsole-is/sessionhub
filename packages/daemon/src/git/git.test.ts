import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { currentBranch, fetchBranch, filesOnRef, resolveBase } from './git.ts';

function repo(): { dir: string; git: (...args: string[]) => string } {
  const dir = mkdtempSync(join(tmpdir(), 'sessionhub-git-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(dir, 'base.txt'), 'base\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return { dir, git };
}

function commit(git: (...args: string[]) => string, dir: string, file: string, text: string) {
  writeFileSync(join(dir, file), text);
  git('add', '.');
  git('commit', '-q', '-m', file);
}

describe('resolveBase', () => {
  it('starts a stacked branch at the branch that its pull request merges into', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/a');
    commit(git, dir, 'a.txt', 'a\n');
    const tipOfA = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'b.txt', 'b\n');
    expect(await resolveBase(dir, 'feat/a')).toEqual({ commit: tipOfA, ref: 'feat/a' });
  });

  it('falls back to the default branch when the base branch does not exist here', async () => {
    const { dir, git } = repo();
    const init = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'b.txt', 'b\n');
    expect(await resolveBase(dir, 'feat/gone')).toEqual({ commit: init, ref: 'main' });
    expect(await resolveBase(dir)).toEqual({ commit: init, ref: 'main' });
  });
});

describe('filesOnRef', () => {
  it('finds the files that a squash merge already put on the base branch', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'a.txt', 'from the merged pull request\n');
    commit(git, dir, 'b.txt', 'this pull request\n');
    git('rm', '-q', 'base.txt');
    git('commit', '-q', '-m', 'remove base');
    git('switch', '-q', 'main');
    commit(git, dir, 'a.txt', 'from the merged pull request\n');
    git('switch', '-q', 'feat/b');
    const landed = await filesOnRef(dir, 'main', [
      { path: 'a.txt', status: 'added' },
      { path: 'b.txt', status: 'added' },
      { path: 'base.txt', status: 'deleted' },
    ]);
    expect([...landed]).toEqual(['a.txt']);
  });

  it('counts a deletion as landed when the base branch deleted the file too', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/b');
    git('rm', '-q', 'base.txt');
    git('commit', '-q', '-m', 'remove');
    git('switch', '-q', 'main');
    git('rm', '-q', 'base.txt');
    git('commit', '-q', '-m', 'remove');
    git('switch', '-q', 'feat/b');
    expect([...(await filesOnRef(dir, 'main', [{ path: 'base.txt', status: 'deleted' }]))]).toEqual(
      ['base.txt'],
    );
  });

  it('compares uncommitted changes too', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/b');
    writeFileSync(join(dir, 'base.txt'), 'edited\n');
    expect([
      ...(await filesOnRef(dir, 'main', [{ path: 'base.txt', status: 'modified' }])),
    ]).toEqual([]);
  });
});

describe('fetchBranch', () => {
  it('updates origin/<branch> from the remote', async () => {
    const remote = repo();
    const { dir, git } = repo();
    git('remote', 'add', 'origin', remote.dir);
    commit(remote.git, remote.dir, 'new.txt', 'new\n');
    expect(await fetchBranch(dir, 'main')).toBe(true);
    expect(git('rev-parse', 'origin/main')).toBe(remote.git('rev-parse', 'HEAD'));
  });

  it('refuses a branch name that could change the refspec, and reports a failed fetch', async () => {
    const { dir } = repo();
    expect(await fetchBranch(dir, 'main:refs/heads/x')).toBe(false);
    expect(await fetchBranch(dir, 'main')).toBe(false);
    rmSync(dir, { recursive: true });
  });
});

describe('currentBranch', () => {
  it('names the branch of HEAD', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/x');
    expect(await currentBranch(dir)).toBe('feat/x');
  });
});
