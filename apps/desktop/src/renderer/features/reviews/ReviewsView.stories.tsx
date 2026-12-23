import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Message, ReviewView as View } from '@sessionhub/protocol';
import { thread } from '../../test/changes.ts';
import type { StoryBridgeOptions } from '../../stories/storyBridge.ts';
import { reviewComment, reviewPullRequest, reviewView } from '../../test/reviews.ts';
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
  handlers: { 'reviews.get': () => view },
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
