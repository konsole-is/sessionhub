import { describe, expect, it } from 'vitest';
import { buildQuery, parsePullRequestUrl, summarizeChecks, toSnapshot } from './pull-requests.ts';

describe('parsePullRequestUrl', () => {
  it('reads owner, repository and number', () => {
    expect(parsePullRequestUrl('https://github.com/acme/widgets/pull/42')).toEqual({
      host: 'github',
      owner: 'acme',
      repo: 'widgets',
      number: 42,
    });
  });

  it('returns null for other links', () => {
    expect(parsePullRequestUrl('https://github.com/acme/widgets/issues/42')).toBeNull();
    expect(parsePullRequestUrl('https://evilgithub.com/acme/widgets/pull/42')).toBeNull();
    expect(parsePullRequestUrl('https://example.com/?u=https://github.com/a/b/pull/1')).toBeNull();
  });

  it('returns null for a number that GraphQL cannot hold', () => {
    expect(parsePullRequestUrl('https://github.com/acme/widgets/pull/2147483647')).not.toBeNull();
    expect(parsePullRequestUrl('https://github.com/acme/widgets/pull/2147483648')).toBeNull();
    expect(parsePullRequestUrl('https://github.com/acme/widgets/pull/0')).toBeNull();
  });
});

describe('buildQuery', () => {
  it('asks for every pull request in one query, one alias each', () => {
    const query = buildQuery([
      { host: 'github', owner: 'acme', repo: 'a', number: 1 },
      { host: 'github', owner: 'acme', repo: 'b', number: 2 },
    ]);
    expect(query).toContain('pr0: repository(owner: "acme", name: "a") { pullRequest(number: 1)');
    expect(query).toContain('pr1: repository(owner: "acme", name: "b") { pullRequest(number: 2)');
  });
});

describe('summarizeChecks', () => {
  it('counts passed, failed and running checks and names the failing ones', () => {
    expect(
      summarizeChecks([
        { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
        { __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS', conclusion: null },
        { __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' },
        { __typename: 'StatusContext', context: 'ci/legacy', state: 'PENDING' },
      ]),
    ).toEqual({ total: 4, passed: 1, failed: 1, running: 2, failing: ['lint'] });
  });
});

describe('toSnapshot', () => {
  it('maps a pull request to its status and review threads', () => {
    const snapshot = toSnapshot(
      {
        title: 'Add restore',
        state: 'OPEN',
        isDraft: true,
        baseRefName: 'main',
        headRefName: 'feat/restore',
        headRefOid: 'c9',
        reviewDecision: 'CHANGES_REQUESTED',
        commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
        reviewThreads: {
          nodes: [
            {
              id: 'T1',
              isResolved: false,
              isOutdated: false,
              path: 'a.go',
              line: 38,
              startLine: 36,
              comments: {
                nodes: [
                  {
                    id: 'C1',
                    body: 'Why?',
                    createdAt: '2026-12-13T10:00:00Z',
                    author: { login: 'octocat' },
                  },
                ],
              },
            },
          ],
        },
      },
      99,
    );
    expect(snapshot!.status).toEqual({
      state: 'draft',
      reviewDecision: 'changes_requested',
      checks: { total: 0, passed: 0, failed: 0, running: 0, failing: [] },
      unresolvedThreads: 1,
      fetchedAt: 99,
      baseRefName: 'main',
      headRefName: 'feat/restore',
      headRefOid: 'c9',
    });
    expect(snapshot!.threads[0]).toMatchObject({ id: 'T1', path: 'a.go', startLine: 36, line: 38 });
    expect(snapshot!.threads[0]!.comments[0]).toMatchObject({ author: 'octocat', body: 'Why?' });
  });
});
