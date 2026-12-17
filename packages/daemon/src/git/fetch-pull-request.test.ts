import { describe, expect, it } from 'vitest';
import { testRepoWithPullRequest } from '../worktrees/test-repo.ts';
import { fetchPullRequest, mergeBase, pinCommit, unpinCommits } from './git.ts';

describe('fetchPullRequest', { timeout: 30_000 }, () => {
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

describe('pinned commits', { timeout: 30_000 }, () => {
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
