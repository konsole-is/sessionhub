import { describe, expect, it } from 'vitest';
import type { PullRequestStatus } from '@sessionhub/protocol';
import {
  buildQuery,
  describeChanges,
  parsePullRequestUrl,
  parseQueryResult,
  summarizeChecks,
} from './pull-requests.ts';

const status = (patch: Partial<PullRequestStatus> = {}): PullRequestStatus => ({
  state: 'open',
  reviewDecision: null,
  checks: { total: 2, passed: 2, failed: 0, running: 0, failing: [] },
  unresolvedThreads: 0,
  fetchedAt: 0,
  baseRefName: 'main',
  headRefName: 'feat/a',
  ...patch,
});

describe('parsePullRequestUrl', () => {
  it('reads owner, repository and number', () => {
    expect(parsePullRequestUrl('https://github.com/acme/widgets/pull/42')).toEqual({
      owner: 'acme',
      repo: 'widgets',
      number: 42,
    });
  });

  it('returns null for other links', () => {
    expect(parsePullRequestUrl('https://github.com/acme/widgets/issues/42')).toBeNull();
  });
});

describe('buildQuery', () => {
  it('asks for every pull request in one query, one alias each', () => {
    const query = buildQuery([
      { owner: 'acme', repo: 'a', number: 1 },
      { owner: 'acme', repo: 'b', number: 2 },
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

describe('parseQueryResult', () => {
  it('maps a pull request to its status and review threads', () => {
    const [snapshot, missing] = parseQueryResult(
      {
        pr0: {
          pullRequest: {
            title: 'Add restore',
            state: 'OPEN',
            isDraft: true,
            baseRefName: 'main',
            headRefName: 'feat/restore',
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
        },
        pr1: null,
      },
      2,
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
    });
    expect(snapshot!.threads[0]).toMatchObject({ id: 'T1', path: 'a.go', startLine: 36, line: 38 });
    expect(snapshot!.threads[0]!.comments[0]).toMatchObject({ author: 'octocat', body: 'Why?' });
    expect(missing).toBeNull();
  });
});

describe('describeChanges', () => {
  it('reports a newly failing check as needing the owner', () => {
    const after = status({
      checks: { total: 2, passed: 1, failed: 1, running: 0, failing: ['lint'] },
    });
    expect(describeChanges('app #1', status(), after)).toEqual([
      { text: 'app #1: lint failed', tone: 'attention', attention: true },
    ]);
  });

  it('does not report a check that was already failing', () => {
    const failing = status({
      checks: { total: 1, passed: 0, failed: 1, running: 0, failing: ['lint'] },
    });
    expect(describeChanges('app #1', failing, failing)).toEqual([]);
  });

  it('reports approval, requested changes, new threads and a merge', () => {
    expect(
      describeChanges('app #1', status(), status({ reviewDecision: 'approved' }))[0]?.text,
    ).toBe('app #1 was approved');
    expect(
      describeChanges('app #1', status(), status({ reviewDecision: 'changes_requested' }))[0]
        ?.attention,
    ).toBe(true);
    expect(describeChanges('app #1', status(), status({ unresolvedThreads: 2 }))[0]?.text).toBe(
      'app #1: 2 new unresolved review threads',
    );
    expect(describeChanges('app #1', status(), status({ state: 'merged' }))[0]?.text).toBe(
      'app #1 was merged',
    );
  });
});
