import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ReviewView as View } from '@sessionhub/protocol';
import { fileContent } from '../../test/changes.ts';
import type { StoryBridgeOptions } from '../../stories/storyBridge.ts';
import {
  hostComment,
  hostThread,
  reviewPullRequest,
  reviewView,
  sentReview,
} from '../../test/reviews.ts';
import { ReviewsView } from './ReviewsView.tsx';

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
  args: { sessionId: 's1', agent: 'Claude', onOpenFile: () => {}, onWrite: () => {} },
  parameters: { bridge: bridgeFor(answered) },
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

/** No review went out yet. */
export const Fresh: Story = { parameters: { bridge: bridgeFor(reviewView()) } };

/** Whose turn each concern is. Open one to read its thread and answer it. */
export const Concerns: Story = {};

/** A concern that needs the owner, open. */
export const OpenConcern: Story = {
  args: { asked: { kind: 'sent', id: 'PRR_1' } },
  parameters: { bridge: bridgeFor(answered) },
};

/** What the agent found: a fix that differs from the request, and one that it still checks. */
export const AgentFound: Story = {
  args: { asked: { kind: 'concerns', ids: ['T1'] } },
  parameters: {
    bridge: bridgeFor({
      ...answered,
      advice: {
        outcome: 'review_again',
        reason: 'The last push adds a second retry loop in upload.go, which you did not review.',
        at: Date.now() - 4 * 60_000,
      },
      concerns: [
        {
          ...answered.concerns![0]!,
          note: 'Retries stop after 5 attempts now. dana asks if that is enough for a long outage.',
          assessedAt: Date.now() - 4 * 60_000,
          fix: { commit: '3f9a2c1d', path: 'retry.go', fromLine: 5, line: 7 },
          suggestedReply:
            'Five attempts are enough. Can you keep the limit in the configuration, so that we can raise it during an outage?',
        },
        { ...answered.concerns![1]!, checking: true },
        answered.concerns![2]!,
      ],
    }),
  },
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
