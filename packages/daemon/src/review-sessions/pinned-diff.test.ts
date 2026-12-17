import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { diffCommitsText } from '../git/git.ts';
import { testRepoWithPullRequest } from '../worktrees/test-repo.ts';
import { fileAt, pinnedDiff } from './pinned-diff.ts';

function fetchedRepo() {
  const repo = testRepoWithPullRequest();
  repo.git(repo.dir, 'fetch', '-q', 'origin', 'refs/pull/1/head');
  return repo;
}

describe('pinnedDiff', { timeout: 30_000 }, () => {
  it('lists the changed, added, renamed, deleted and binary files between two commits', async () => {
    const repo = fetchedRepo();
    const files = await pinnedDiff(repo.dir, repo.mergeBase, repo.head);
    const byPath = new Map(files.map((file) => [file.path, file]));
    expect([...byPath.keys()].sort()).toEqual([
      'added.txt',
      'changed.txt',
      'gone.txt',
      'image.bin',
      'new-name.txt',
    ]);
    expect(byPath.get('changed.txt')).toMatchObject({
      status: 'modified',
      additions: 1,
      deletions: 1,
    });
    expect(byPath.get('added.txt')).toMatchObject({ status: 'added' });
    expect(byPath.get('gone.txt')).toMatchObject({ status: 'deleted' });
    expect(byPath.get('new-name.txt')).toMatchObject({
      status: 'renamed',
      oldPath: 'old-name.txt',
    });
    expect(byPath.get('image.bin')).toMatchObject({ binary: true });
  });

  it('ignores uncommitted edits and new commits in the worktree', async () => {
    const repo = fetchedRepo();
    const before = await pinnedDiff(repo.dir, repo.mergeBase, repo.head);
    repo.git(repo.dir, 'checkout', '-q', '--detach', repo.head);
    writeFileSync(join(repo.dir, 'changed.txt'), 'edited\n');
    writeFileSync(join(repo.dir, 'untracked.txt'), 'new\n');
    writeFileSync(join(repo.dir, 'added.txt'), 'committed\n');
    repo.git(repo.dir, 'commit', '-q', '-m', 'agent commit', 'added.txt');
    writeFileSync(join(repo.dir, 'changed.txt'), 'edited again\n');
    expect(await pinnedDiff(repo.dir, repo.mergeBase, repo.head)).toEqual(before);
  });

  it('ignores the .gitattributes of the main checkout, also where git is older than 2.40', async () => {
    const repo = fetchedRepo();
    const before = await pinnedDiff(repo.dir, repo.mergeBase, repo.head);
    const beforeText = await diffCommitsText(repo.dir, repo.mergeBase, repo.head, {
      attrSource: false,
    });
    writeFileSync(join(repo.dir, '.gitattributes'), 'changed.txt -diff\n');
    repo.git(repo.dir, 'add', '.gitattributes');
    writeFileSync(join(repo.dir, '.gitattributes'), 'changed.txt -diff\nadded.txt -diff\n');
    expect(await pinnedDiff(repo.dir, repo.mergeBase, repo.head)).toEqual(before);
    expect(
      await diffCommitsText(repo.dir, repo.mergeBase, repo.head, { attrSource: false }),
    ).toEqual(beforeText);
  });

  it('rejects a commit that the repository does not have', async () => {
    const repo = fetchedRepo();
    await expect(pinnedDiff(repo.dir, repo.mergeBase, 'f'.repeat(40))).rejects.toThrow();
  });
});

describe('fileAt', { timeout: 30_000 }, () => {
  it('returns the content of a file at a commit, and null for a missing path', async () => {
    const repo = fetchedRepo();
    expect(await fileAt(repo.dir, repo.head, 'changed.txt')).toBe('one\nTWO\nthree\n');
    expect(await fileAt(repo.dir, repo.mergeBase, 'changed.txt')).toBe('one\ntwo\nthree\n');
    expect(await fileAt(repo.dir, repo.mergeBase, 'gone.txt')).toBe(
      'deleted by the pull request\n',
    );
    expect(await fileAt(repo.dir, repo.head, 'gone.txt')).toBeNull();
  });
});
