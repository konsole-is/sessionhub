import type { HostItem, IssueDetail, PullRequestDetail } from '@sessionhub/protocol';

const user = (login: string) => ({ login, bot: false });

/** The full state of an open pull request of acme/widgets that can merge. */
export const pullRequestDetail = (patch: Partial<PullRequestDetail> = {}): PullRequestDetail => ({
  state: 'open',
  author: user('alice'),
  baseRefName: 'main',
  headRefName: 'feat/export',
  headRefOid: 'abc1234def',
  updatedAt: 1_000,
  body: 'Adds the **export** button.',
  reviewDecision: 'approved',
  approvals: 1,
  requiredApprovals: 1,
  mergeable: 'clean',
  conflictFiles: null,
  commits: [{ oid: 'abc1234def', message: 'Add export', author: 'alice', committedAt: 900 }],
  commitCount: 1,
  checks: [{ name: 'test', state: 'passed', url: 'https://example.com/checks/1' }],
  comments: [],
  commentCount: 0,
  reviews: [],
  threads: [],
  issues: [],
  ...patch,
});

export const issueDetail = (patch: Partial<IssueDetail> = {}): IssueDetail => ({
  state: 'open',
  author: user('bob'),
  labels: [],
  updatedAt: 1_000,
  body: 'Widgets need an export.',
  comments: [],
  commentCount: 0,
  pullRequests: [],
  ...patch,
});

/** A pull request of acme/widgets after its first read. */
export const prItem = (number: number, patch: Partial<HostItem> = {}): HostItem => ({
  key: `github:acme/widgets#${number}`,
  url: `https://github.com/acme/widgets/pull/${number}`,
  host: 'github',
  hostName: 'GitHub',
  repo: 'acme/widgets',
  number,
  kind: 'pr',
  title: 'Add widget export',
  ownerSessionId: 's1',
  sessionIds: ['s1'],
  linkedOnly: false,
  fetchedAt: 1_000,
  error: null,
  pullRequest: pullRequestDetail(),
  issue: null,
  waiting: [],
  autoFixed: [],
  mergeStatus: { kind: 'ready', text: 'Ready to merge' },
  ...patch,
});

/** An issue of acme/widgets after its first read. */
export const issueItem = (number: number, patch: Partial<HostItem> = {}): HostItem => ({
  ...prItem(number),
  key: `github:acme/widgets#${number}`,
  url: `https://github.com/acme/widgets/issues/${number}`,
  kind: 'issue',
  title: 'Export widgets',
  pullRequest: null,
  issue: issueDetail(),
  mergeStatus: null,
  ...patch,
});

/** An entry that waits for the owner: a comment by erin. */
export const waitingComment = (id = 'IC_1') => ({
  kind: 'comment' as const,
  id,
  threadId: null,
  author: user('erin'),
  at: 1_100,
});
