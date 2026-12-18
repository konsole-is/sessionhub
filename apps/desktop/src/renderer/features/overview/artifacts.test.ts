import { describe, expect, it } from 'vitest';
import type { Artifact, PullRequestStatus } from '@sessionhub/protocol';
import { availableFilters, filterArtifacts, prBadges } from './artifacts.ts';

const artifact = (id: number, kind: Artifact['kind']): Artifact => ({
  id,
  sessionId: 's',
  kind,
  title: `a${id}`,
  url: null,
  path: null,
  savedCopy: false,
  createdAt: 0,
  pr: null,
});

const pr = (patch: Partial<PullRequestStatus> = {}): PullRequestStatus => ({
  state: 'open',
  reviewDecision: null,
  checks: { total: 0, passed: 0, failed: 0, running: 0, failing: [] },
  unresolvedThreads: 0,
  fetchedAt: 0,
  baseRefName: 'main',
  headRefName: 'feat/a',
  ...patch,
});

describe('artifact filters', () => {
  const artifacts = [artifact(1, 'pr'), artifact(2, 'file'), artifact(3, 'other')];

  it('offers "All" and only the kinds the session has', () => {
    expect(availableFilters(artifacts)).toEqual(['all', 'pr', 'file', 'other']);
  });

  it('shows every artifact under "All" and one kind under its filter', () => {
    expect(filterArtifacts(artifacts, 'all')).toHaveLength(3);
    expect(filterArtifacts(artifacts, 'pr').map((item) => item.id)).toEqual([1]);
    expect(filterArtifacts(artifacts, 'other').map((item) => item.id)).toEqual([3]);
  });
});

describe('prBadges', () => {
  it('names a single failing check', () => {
    expect(
      prBadges(pr({ checks: { total: 3, passed: 2, failed: 1, running: 0, failing: ['lint'] } })),
    ).toEqual([{ tone: 'danger', text: 'lint failed', title: 'lint' }]);
  });

  it('shows running checks with progress, and passing checks when all are done', () => {
    expect(
      prBadges(pr({ checks: { total: 4, passed: 1, failed: 0, running: 3, failing: [] } }))[0]
        ?.text,
    ).toBe('Checks running 1/4');
    expect(
      prBadges(pr({ checks: { total: 4, passed: 4, failed: 0, running: 0, failing: [] } }))[0]
        ?.text,
    ).toBe('Checks pass');
  });

  it('shows approval and unresolved threads, and the thread badge opens the threads', () => {
    expect(prBadges(pr({ reviewDecision: 'approved', unresolvedThreads: 1 }))).toEqual([
      { tone: 'done', text: 'Approved' },
      { tone: 'attention', text: '1 unresolved thread', opensThreads: true },
    ]);
  });

  it('shows nothing for an open pull request with no checks and no reviews', () => {
    expect(prBadges(pr())).toEqual([]);
  });
});
