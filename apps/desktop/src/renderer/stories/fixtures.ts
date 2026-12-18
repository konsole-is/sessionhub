import type { Activity, Artifact, PullRequestStatus } from '@sessionhub/protocol';

export { session } from '../test/fixtures.ts';

const hour = 60 * 60 * 1000;
/** A fixed time, so a story shows the same ages on every run. */
export const now = Date.UTC(2026, 11, 16, 12, 0, 0);

export const pullRequest = (patch: Partial<PullRequestStatus> = {}): PullRequestStatus => ({
  state: 'open',
  reviewDecision: 'review_required',
  checks: { total: 6, passed: 6, failed: 0, running: 0, failing: [] },
  unresolvedThreads: 0,
  fetchedAt: now,
  baseRefName: 'main',
  headRefName: 'feat/retries',
  headRefOid: 'a1b2c3d',
  ...patch,
});

export const artifact = (patch: Partial<Artifact> & Pick<Artifact, 'id'>): Artifact => ({
  sessionId: 's1',
  kind: 'other',
  title: 'Result',
  url: null,
  path: null,
  savedCopy: false,
  createdAt: now - hour,
  pr: null,
  ...patch,
});

/** Artifacts of each kind, as a session that opened a pull request has them. */
export const artifacts: Artifact[] = [
  artifact({
    id: 1,
    kind: 'pr',
    title: 'feat: retry failed restores',
    url: 'https://github.com/acme/widgets-api/pull/120',
    pr: pullRequest({ unresolvedThreads: 2 }),
  }),
  artifact({
    id: 2,
    kind: 'pr',
    title: 'fix: keep the cache warm after a restart',
    url: 'https://github.com/acme/widgets-api/pull/118',
    pr: pullRequest({
      state: 'merged',
      reviewDecision: 'approved',
      headRefName: 'fix/warm-cache',
    }),
  }),
  artifact({
    id: 3,
    kind: 'issue',
    title: 'Restores fail when the disk is full',
    url: 'https://github.com/acme/widgets-api/issues/117',
  }),
  artifact({
    id: 4,
    kind: 'claude',
    title: 'Design notes for retries',
    url: 'https://claude.ai/public/artifacts/example',
  }),
  artifact({ id: 5, kind: 'file', title: 'Retry plan', path: 'docs/retries.md' }),
  artifact({
    id: 6,
    kind: 'other',
    title: 'Storybook: Settings, General',
    url: 'http://localhost:6006/?path=/story/settings--general',
  }),
];

/** The activity of a session, newest first, with messages that the owner sent. */
export const activity: Activity[] = (
  [
    ['event', 'Added Storybook: Settings, General'],
    ['message', 'Can the settings page show the retries too?'],
    ['event', 'Added feat: retry failed restores'],
    ['event', 'Wants to run make test'],
    [
      'message',
      'Option 2. Keep the number of retries in the settings, and do not retry when the disk is full.',
    ],
    ['event', 'Added Retry plan'],
    [
      'message',
      'Write me a short plan with the options for the retry, and say which one you would pick.',
    ],
    ['event', 'Added Restores fail when the disk is full'],
    [
      'message',
      'Restores fail now and then in production. Find out why before you change anything.',
    ],
  ] as const
).map(([kind, text], index) => ({
  id: 100 - index,
  sessionId: 's1',
  at: now - index * 11 * 60_000,
  text,
  tone: text.startsWith('Wants') ? 'attention' : 'info',
  kind,
}));
