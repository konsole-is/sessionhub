import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { testRepoWithPullRequest } from '../worktrees/test-repo.ts';
import {
  fetchCommits,
  fetchPullRequest,
  mergeBase,
  pinCommit,
  showFilePrefix,
  takesAttrSource,
  unpinCommits,
} from './git.ts';

describe('fetchPullRequest', manyGitCommands, () => {
  it('returns the head of the pull request and the tip of its base branch', async () => {
    const repo = testRepoWithPullRequest();
    expect(await fetchPullRequest(repo.dir, 1, 'main', 10_000)).toEqual({
      head: repo.head,
      baseTip: repo.baseTip,
    });
    expect(repo.git(repo.dir, 'rev-parse', 'refs/remotes/origin/main')).toBe(repo.baseTip);
  });

  it('fetches the head of a fork that no branch of origin holds', async () => {
    const repo = testRepoWithPullRequest();
    const branches = repo.git(repo.origin, 'branch', '--contains', repo.head);
    expect(branches).toBe('');
    const fetched = await fetchPullRequest(repo.dir, 1, 'main', 10_000);
    expect(repo.git(repo.dir, 'cat-file', '-t', fetched!.head)).toBe('commit');
  });

  it('returns null for a pull request that origin does not have', async () => {
    const repo = testRepoWithPullRequest();
    expect(await fetchPullRequest(repo.dir, 2, 'main', 10_000)).toBeNull();
  });

  it('returns null for a base branch that origin does not have', async () => {
    const repo = testRepoWithPullRequest();
    expect(await fetchPullRequest(repo.dir, 1, 'nowhere', 10_000)).toBeNull();
  });

  it('refuses a number or a branch that could change the refspec', async () => {
    const repo = testRepoWithPullRequest();
    expect(await fetchPullRequest(repo.dir, 0, 'main', 10_000)).toBeNull();
    expect(await fetchPullRequest(repo.dir, 1.5, 'main', 10_000)).toBeNull();
    expect(await fetchPullRequest(repo.dir, 1, 'main:refs/heads/x', 10_000)).toBeNull();
  });
});

describe('fetchCommits', manyGitCommands, () => {
  it('fetches commits by id that the clone does not have', async () => {
    const repo = testRepoWithPullRequest();
    const pushed = repo.pushHead();
    expect(await fetchCommits(repo.dir, [pushed, repo.baseTip], 10_000)).toBe(true);
    expect(repo.git(repo.dir, 'cat-file', '-t', pushed)).toBe('commit');
    expect(repo.git(repo.dir, 'cat-file', '-t', repo.baseTip)).toBe('commit');
  });

  it('is false for a commit that origin does not have', async () => {
    const repo = testRepoWithPullRequest();
    expect(await fetchCommits(repo.dir, ['0123456789'.repeat(4)], 10_000)).toBe(false);
  });

  it('refuses a value that is no commit id, without a fetch', async () => {
    const repo = testRepoWithPullRequest();
    repo.git(repo.dir, 'remote', 'set-url', 'origin', '/nowhere');
    expect(await fetchCommits(repo.dir, ['main'], 10_000)).toBe(false);
    expect(await fetchCommits(repo.dir, [`--upload-pack=x`], 10_000)).toBe(false);
    expect(await fetchCommits(repo.dir, [repo.mergeBase], 10_000)).toBe(true);
  });
});

describe('pinned commits', manyGitCommands, () => {
  it('pins commits under a prefix, finds their merge base, and unpins only that prefix', async () => {
    const repo = testRepoWithPullRequest();
    const fetched = (await fetchPullRequest(repo.dir, 1, 'main', 10_000))!;
    await pinCommit(repo.dir, 'refs/sessionhub/reviews/s1/head', fetched.head);
    await pinCommit(repo.dir, 'refs/sessionhub/reviews/s2/head', fetched.head);
    expect(await mergeBase(repo.dir, fetched.head, fetched.baseTip)).toBe(repo.mergeBase);
    await unpinCommits(repo.dir, 'refs/sessionhub/reviews/s1/');
    const refs = repo.git(repo.dir, 'for-each-ref', '--format=%(refname)', 'refs/sessionhub/');
    expect(refs).toBe('refs/sessionhub/reviews/s2/head');
    await expect(unpinCommits(repo.dir, 'refs/sessionhub/reviews/s1/')).resolves.toBeUndefined();
  });
});

describe('showFilePrefix', manyGitCommands, () => {
  it('gives at most the first bytes of a file at a commit, and null for a missing path', async () => {
    const repo = testRepoWithPullRequest();
    writeFileSync(join(repo.dir, 'large.txt'), 'x'.repeat(1_000_000));
    repo.git(repo.dir, 'add', 'large.txt');
    repo.git(repo.dir, 'commit', '-q', '-m', 'large');
    const head = repo.git(repo.dir, 'rev-parse', 'HEAD');
    expect(await showFilePrefix(repo.dir, head, 'large.txt', 2000)).toBe('x'.repeat(2000));
    expect(await showFilePrefix(repo.dir, head, 'changed.txt', 2000)).toBe('one\ntwo\nthree\n');
    expect(await showFilePrefix(repo.dir, head, 'missing.txt', 2000)).toBeNull();
  });
});

describe('takesAttrSource', () => {
  it('is true from git 2.41 on', () => {
    expect(takesAttrSource('git version 2.40.1')).toBe(false);
    expect(takesAttrSource('git version 2.39.5 (Apple Git-154)')).toBe(false);
    expect(takesAttrSource('git version 2.41.0')).toBe(true);
    expect(takesAttrSource('git version 2.53.0')).toBe(true);
    expect(takesAttrSource('git version 3.0.0')).toBe(true);
    expect(takesAttrSource('')).toBe(false);
  });
});
