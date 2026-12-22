import type { Activity, Artifact, Briefing, PullRequestStatus } from '@sessionhub/protocol';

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

/** A briefing of a pull request that checks backups before a restore uses them. */
export const backupBriefing: Briefing = {
  background: {
    text: 'In the operator, a standalone controller manages backups. A backup has two parts: an Elasticsearch snapshot and a backup of the orchestration cluster. Both go to the object storage of the cloud provider of the worker cluster. Restore finds the snapshots of a backup by their names.',
    sources: [{ label: 'docs/backup.md' }, { label: 'code' }],
  },
  biggerPicture: {
    text: 'Customers can move from a self-managed installation to SaaS. A customer uploads a backup of their choice, and the migration restores it into a new cluster. Before the restore starts, the migration must know that the backup is whole and that its two parts belong together.',
    sources: [
      { label: 'Epic #17100', url: 'https://github.com/acme/operator/issues/17100' },
      { label: 'PR body' },
    ],
  },
  intent: {
    text: 'This pull request adds a shared check of the health of a backup, which runs before a restore uses it. Both the backup controller and the self-managed migration use it, so they agree on what a usable backup is.',
    sources: [
      { label: '#17347', url: 'https://github.com/acme/operator/issues/17347' },
      { label: 'PR body' },
    ],
  },
  howItWorks: {
    text: 'Before a restore, the new check looks up every snapshot that belongs to the backup and asks the storage for the state of each one. It then gives one answer for the whole backup: usable, still running, or broken. Restore now finds the snapshots of a backup with the same naming rule as the check, so the check and the restore always look at the same snapshots.',
    sources: [{ label: 'PR body' }, { label: 'code' }],
  },
  consequences: {
    points: [
      {
        text: 'Backups and restores now depend on how the engine names its snapshots in storage. If a later engine version changes that layout, the check reports good backups as broken, and restores stop finding them.',
        lines: { path: 'pkg/backup/restore.go', fromLine: 104, line: 118 },
      },
      {
        text: 'Restore is stricter: it ignores snapshots whose names do not carry the product prefix. A backup that restored before can fail to restore after this change.',
        lines: { path: 'pkg/backup/restore.go', line: 112 },
      },
      {
        text: 'A migration now waits for the check before it restores, and the check reads the whole snapshot list each time. Migrations with large backup buckets take longer to start.',
        lines: { path: 'pkg/backup/elastic/snapshots.go', fromLine: 21, line: 37 },
      },
    ],
    sources: [{ label: 'code' }],
  },
  openQuestions: {
    points: [
      {
        text: 'A backup that is only partly written may never be reported as incomplete: the answer for the whole backup seems to skip that case.',
        lines: { path: 'pkg/backup/verify/zeebe.go', fromLine: 48, line: 63 },
      },
      {
        text: 'Do real customer backups exist without the product prefix? Nothing in the pull request or its issues says so either way.',
        lines: { path: 'pkg/backup/restore.go', line: 112 },
      },
    ],
    sources: [{ label: 'code' }],
  },
};
