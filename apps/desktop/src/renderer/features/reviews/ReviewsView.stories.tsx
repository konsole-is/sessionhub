import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Message, ReviewView as View } from '@sessionhub/protocol';
import { fileContent, thread } from '../../test/changes.ts';
import type { StoryBridgeOptions } from '../../stories/storyBridge.ts';
import {
  hostComment,
  hostThread,
  reviewComment,
  reviewPullRequest,
  reviewView,
  sentReview,
} from '../../test/reviews.ts';
import { ReviewsView } from './ReviewsView.tsx';

const head = '0123456789abcdef';
const agent = { state: 'proposed', origin: 'agent' } as const;

const full: View = reviewView({
  proposedOnce: true,
  suggestions: { state: 'done', at: 0, found: 2 },
  overall: {
    body: 'The retry loop is clear, but it has **no limit**. A restore that always fails then blocks the queue.',
    event: 'request_changes',
    by: 'agent',
    at: 0,
    head,
    base: 'fedcba9876543210',
  },
  comments: [
    reviewComment({
      ...agent,
      id: 1,
      fromLine: 4,
      toLine: 5,
      body: 'This loop has no limit. Stop after a fixed number of tries.',
    }),
    reviewComment({ id: 2, toLine: 6, body: 'Name the constant: `maxRetries`.' }),
    reviewComment({ ...agent, id: 3, toLine: 6, state: 'rejected', body: 'Rename this.' }),
    reviewComment({ id: 4, toLine: 21, outdated: true, body: 'Log the error here.' }),
  ],
});

const bridgeFor = (view: View): StoryBridgeOptions => ({
  handlers: {
    'reviews.get': () => view,
    'reviews.readCommitFile': () => ({ content: fileContent, gone: false }),
    'reviews.markSeen': () => null,
  },
});

const meta = {
  title: 'Reviews/ReviewsView',
  component: ReviewsView,
  args: { sessionId: 's1', agent: 'Claude', onOpenFile: () => {} },
  parameters: { bridge: bridgeFor(full) },
  decorators: [
    (Story) => (
      <div style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ReviewsView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A suggestion to decide, a comment of the owner, a rejected one and an outdated one. */
export const ToDecide: Story = {};

/** The same review in a light theme. */
export const ToDecideInDaylight: Story = {
  parameters: { bridge: bridgeFor(full), theme: 'daylight' },
};

/** Nothing written yet, and the agent was not asked. */
export const Fresh: Story = { parameters: { bridge: bridgeFor(reviewView()) } };

/** The agent reads the pull request. */
export const Reading: Story = {
  parameters: {
    bridge: bridgeFor(
      reviewView({ proposedOnce: true, suggestions: { state: 'asked', at: 0, found: 0 } }),
    ),
  },
};

/** The agent wrote another overall comment after the owner changed the first one. */
export const NewerText: Story = {
  parameters: {
    bridge: bridgeFor({
      ...full,
      overall: {
        body: 'Please add a limit.',
        event: null,
        by: 'you',
        at: 0,
        head: 'older',
        base: 'older',
      },
      proposedReview: {
        body: 'The new limit is right. One question is left.',
        event: 'comment',
        at: 1,
        head,
        base: 'fedcba9876543210',
      },
    }),
  },
};

const say = (id: number, author: 'you' | 'agent', body: string): Message => ({
  id,
  threadId: 9,
  author,
  authorName: author === 'you' ? 'You' : 'Claude',
  body,
  at: id,
  postedToHost: false,
  fromTranscript: false,
});

/** The agent updated a comment after a discussion. Press Discuss to read it. */
export const Discussed: Story = {
  parameters: {
    bridge: bridgeFor({
      ...full,
      threads: [
        thread({
          id: 9,
          about: { kind: 'comment', id: 1 },
          appliedAt: 4,
          messages: [
            say(1, 'you', 'Is a fixed number right here? Restores can take hours.'),
            say(2, 'agent', 'A limit on the **total time** fits better. Shall I say that instead?'),
            say(3, 'you', 'Yes, do that.'),
            say(5, 'agent', 'Done. The comment asks for a time limit now.'),
          ],
        }),
      ],
      comments: full.comments.map((comment) =>
        comment.id === 1
          ? {
              ...comment,
              body: 'This loop has no limit. Stop when the restore takes longer than a set time.',
              previous: comment.body,
              updatedAt: 4,
            }
          : comment,
      ),
    }),
  },
};

/** The pull request merged: Submit and the request for suggestions are off. */
export const Merged: Story = {
  parameters: {
    bridge: bridgeFor(reviewView({ pullRequest: reviewPullRequest({ state: 'merged' }) })),
  },
};

const by = (login: string) => ({ login, bot: false });
const answered: View = reviewView({
  host: {
    viewer: 'owner',
    sentReviews: [
      sentReview({ url: `${reviewPullRequest().url}#pullrequestreview-1` }),
      sentReview({ id: 'PRR_2', state: 'approved', body: '' }),
    ],
    comments: [hostComment({ body: 'The limit is in the last push. I will **split** the rest.' })],
    reviews: [sentReview({ id: 'R_9', author: by('lee'), state: 'approved', body: 'Fine by me.' })],
  },
  hostThreads: [
    hostThread({
      id: 'T1',
      reviewId: 'PRR_1',
      originalStartLine: 4,
      originalLine: 5,
      comments: [
        hostComment({ id: 'c1', author: by('owner'), body: 'This loop has no limit.' }),
        hostComment({ id: 'c2', body: 'Added `maxRetries` in the last push.' }),
      ],
    }),
    hostThread({
      id: 'T2',
      reviewId: 'PRR_1',
      line: null,
      originalLine: 12,
      outdated: true,
      comments: [hostComment({ id: 'c3', author: by('owner'), body: 'Name the constant.' })],
    }),
    hostThread({
      id: 'T4',
      reviewId: 'PRR_1',
      startLine: 20,
      line: 22,
      resolved: true,
      resolvedBy: 'dana',
      comments: [
        hostComment({
          id: 'c4',
          author: by('owner'),
          body: 'The wait between two tries is fixed. If ten workers fail at the same time, they all try again at the same time. Please add a random part to it, and keep the total below the lease time.',
        }),
        hostComment({ id: 'c5', body: 'Done, up to 10 percent.' }),
      ],
    }),
    hostThread({ id: 'T3', reviewId: 'R_9', originalLine: 20 }),
  ],
  concerns: [
    { id: 'T1', kind: 'thread', group: 'needs_you' },
    { id: 'T2', kind: 'thread', group: 'waiting' },
    { id: 'T4', kind: 'thread', group: 'settled' },
  ],
});

/** Whose turn each concern is. Open one to read its thread and answer it. */
export const Concerns: Story = { parameters: { bridge: bridgeFor(answered) } };

/** A concern that needs the owner, open. */
export const OpenConcern: Story = {
  args: { asked: { kind: 'sent', id: 'PRR_1' } },
  parameters: { bridge: bridgeFor(answered) },
};

/** The reviews that went out. The asked one is open, because none of its concerns needs the owner. */
export const Sent: Story = {
  args: { asked: { kind: 'sent', id: 'PRR_2' } },
  parameters: { bridge: bridgeFor(answered) },
};

/** What everyone else wrote on the pull request. */
export const Others: Story = {
  args: { asked: { kind: 'others' } },
  parameters: { bridge: bridgeFor(answered) },
};

/** Comments that arrived since the last visit: the count in the tab, and the marks. */
export const NewComments: Story = {
  args: { asked: { kind: 'others' } },
  parameters: { bridge: bridgeFor({ ...answered, newComments: ['c2', 'IC_1'] }) },
};
