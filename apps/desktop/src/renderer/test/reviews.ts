import type {
  ConcernGroup,
  HostComment,
  HostReview,
  HostReviewThread,
  ReviewApproval,
  ReviewComment,
  ReviewPullRequest,
  ReviewReminder,
  ReviewView,
} from '@sessionhub/protocol';
import { workspace } from './changes.ts';

export const reviewPullRequest = (patch: Partial<ReviewPullRequest> = {}): ReviewPullRequest => ({
  slug: 'acme/widgets-api',
  number: 171,
  url: 'https://github.com/acme/widgets-api/pull/171',
  title: 'Retry restores that fail',
  author: 'dana',
  baseRefName: 'main',
  headRefName: 'retry-restores',
  state: 'open',
  isOwn: false,
  ...patch,
});

export const reviewComment = (patch: Partial<ReviewComment> = {}): ReviewComment => ({
  id: 1,
  path: 'retry.go',
  fromLine: null,
  toLine: 20,
  replyTo: null,
  body: 'Name the constant.',
  origin: 'you',
  state: 'draft',
  outdated: false,
  createdAt: 0,
  updatedAt: 0,
  ...patch,
});

export const hostThread = (patch: Partial<HostReviewThread> = {}): HostReviewThread => ({
  id: 'PRRT_1',
  path: 'retry.go',
  startLine: null,
  line: 20,
  resolved: false,
  outdated: false,
  comments: [
    {
      id: 'c1',
      author: { login: 'lee', bot: false },
      body: 'Why twenty retries?',
      createdAt: 0,
      editedAt: null,
    },
  ],
  reviewId: null,
  ...patch,
});

export const hostComment = (patch: Partial<HostComment> = {}): HostComment => ({
  id: 'IC_1',
  author: { login: 'dana', bot: false },
  body: 'I will split this up.',
  createdAt: 0,
  editedAt: null,
  ...patch,
});

/** A review that the owner sent. */
export const sentReview = (patch: Partial<HostReview> = {}): HostReview => ({
  id: 'PRR_1',
  author: { login: 'owner', bot: false },
  state: 'changes_requested',
  body: 'The loop has no limit.',
  submittedAt: 0,
  commitOid: 'c'.repeat(40),
  ...patch,
});

/** The review of session s1, at the pinned head 0123456789abcdef, over the workspace of changes.ts. */
export const reviewView = (patch: Partial<ReviewView> = {}): ReviewView => ({
  sessionId: 's1',
  pullRequest: reviewPullRequest(),
  head: '0123456789abcdef',
  base: 'fedcba9876543210',
  reviewedHead: null,
  changedSinceReview: null,
  workspace: workspace({ baseRef: 'origin/main' }),
  threads: [],
  hostThreads: [],
  concerns: [],
  comments: [],
  proposedOnce: false,
  pendingReview: false,
  overall: null,
  discussions: true,
  discards: true,
  settlesReplies: true,
  update: { draft: null, suggested: false, sent: [] },
  savesSuggestions: true,
  suggestions: null,
  host: { viewer: 'owner', comments: [], reviews: [], sentReviews: [] },
  ...patch,
});

/** An approval that sessionhub can send, and that nothing holds back. */
export const approval = (patch: Partial<ReviewApproval> = {}): ReviewApproval => ({
  permission: 'after_review',
  onSubmit: true,
  waitsOn: null,
  sent: [],
  ...patch,
});

/** Reminders are on, and none went out. */
export const reminder = (patch: Partial<ReviewReminder> = {}): ReviewReminder => ({
  on: true,
  onSubmit: true,
  sent: [],
  ...patch,
});

/** Threads that the owner started, each with whose turn it is, as the parts of a review. */
export const concerns = (
  ...all: Array<[thread: HostReviewThread, group: ConcernGroup]>
): Pick<ReviewView, 'hostThreads' | 'concerns'> => ({
  hostThreads: all.map(([thread]) => thread),
  concerns: all.map(([{ id }, group]) => ({ id, kind: 'thread', group })),
});
