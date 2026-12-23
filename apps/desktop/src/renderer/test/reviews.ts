import type {
  HostReviewThread,
  ReviewComment,
  ReviewPullRequest,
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
  comments: [],
  proposedOnce: false,
  pendingReview: false,
  overall: null,
  discussions: true,
  suggestions: null,
  ...patch,
});
