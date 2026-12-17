import { describe, expect, it } from 'vitest';
import type { PullRequestStatus } from '@sessionhub/protocol';
import { describeChanges } from './describe-changes.ts';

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

describe('describeChanges', () => {
  it('reports nothing for the first snapshot', () => {
    expect(
      describeChanges(
        'app #1',
        null,
        status({
          state: 'merged',
          unresolvedThreads: 3,
          reviewDecision: 'approved',
          checks: { total: 1, passed: 0, failed: 1, running: 0, failing: ['lint'] },
        }),
      ),
    ).toEqual([]);
  });

  it('reports a newly failing check as needing the owner', () => {
    const after = status({
      checks: { total: 2, passed: 1, failed: 1, running: 0, failing: ['lint'] },
    });
    expect(describeChanges('app #1', status(), after)).toEqual([
      { text: 'app #1: lint failed', tone: 'attention', attention: true, checks: true },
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
