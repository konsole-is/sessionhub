import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ReviewView as View, Thread } from '@sessionhub/protocol';
import type { StoryBridgeOptions } from '../../stories/storyBridge.ts';
import {
  change,
  changeFile,
  diffFile,
  fileContent,
  thread,
  workspace,
} from '../../test/changes.ts';
import { hostThread, reviewComment, reviewPullRequest, reviewView } from '../../test/reviews.ts';
import { ReviewView } from './ReviewView.tsx';

const question: Thread = thread({
  id: 4,
  fromLine: 5,
  toLine: 5,
  messages: [
    {
      id: 1,
      threadId: 4,
      author: 'you',
      authorName: 'you',
      body: 'Can this loop run forever?',
      at: 0,
      postedToHost: false,
      fromTranscript: false,
    },
    {
      id: 2,
      threadId: 4,
      author: 'agent',
      authorName: 'agent',
      body: 'Yes. The loop has no limit when the restore keeps failing with a timeout.',
      at: 1,
      postedToHost: false,
      fromTranscript: false,
    },
  ],
});

const full: View = reviewView({
  workspace: workspace({
    diff: [diffFile(), diffFile({ path: 'clock.go', additions: 4, deletions: 0 })],
    changes: [
      change([changeFile({ note: 'The retry loop and its limit.', noteBy: 'agent' })]),
      {
        ...change([changeFile({ path: 'clock.go', reviewed: true })]),
        id: 'c2',
        title: 'A clock for tests',
        summary: 'Lets the tests move time.',
      },
    ],
  }),
  threads: [question],
  hostThreads: [hostThread(), hostThread({ id: 'PRRT_2', line: 6, resolved: true })],
  comments: [
    reviewComment({ id: 1, toLine: 20, body: 'Name the constant: maxRetries.' }),
    reviewComment({
      id: 2,
      fromLine: 4,
      toLine: 6,
      state: 'proposed',
      origin: 'agent',
      body: 'This loop has no limit. Stop after a fixed number of tries.',
    }),
    reviewComment({ id: 3, toLine: 21, outdated: true, body: 'Log the error here.' }),
  ],
  reviewedHead: 'aaaa000',
  changedSinceReview: ['retry.go'],
});

const bridgeFor = (view: View): StoryBridgeOptions => ({
  handlers: {
    'reviews.get': () => view,
    'reviews.readFile': () => ({ content: fileContent }),
  },
});

const meta = {
  title: 'Reviews/ReviewView',
  component: ReviewView,
  args: { sessionId: 's1' },
  parameters: { bridge: bridgeFor(full) },
  decorators: [
    (Story) => (
      <div style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ReviewView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Drafts, a proposal, a thread on GitHub and a private answer under their lines. */
export const WithComments: Story = {};

/** The first look: no comments yet, and no earlier review. */
export const Fresh: Story = { parameters: { bridge: bridgeFor(reviewView()) } };

/** The owner wrote the pull request, so GitHub takes only a Comment review. */
export const OwnPullRequest: Story = {
  parameters: {
    bridge: bridgeFor(reviewView({ pullRequest: reviewPullRequest({ isOwn: true }) })),
  },
};

/** The pull request merged: Submit is off. */
export const Merged: Story = {
  parameters: {
    bridge: bridgeFor(
      reviewView({ pullRequest: reviewPullRequest({ state: 'merged' }), proposedOnce: true }),
    ),
  },
};
