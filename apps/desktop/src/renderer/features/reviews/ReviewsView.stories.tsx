import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import {
  DEFAULT_REMINDER,
  reminderText,
  type ReviewUpdate,
  type ReviewView as View,
} from '@sessionhub/protocol';
import { fileContent } from '../../test/changes.ts';
import type { StoryBridgeOptions } from '../../stories/storyBridge.ts';
import {
  approval,
  hostComment,
  hostThread,
  reminder,
  reviewComment,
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

export const Loading: Story = {
  parameters: { bridge: { handlers: { 'reviews.get': () => new Promise<View>(() => {}) } } },
};

export const Failed: Story = {
  parameters: {
    bridge: {
      handlers: {
        'reviews.get': () => {
          throw new Error('The review is unavailable.');
        },
      },
    },
  },
};

/** The agent runs the review, and the owner can take over. */
export const AgentRunsReview: Story = {
  parameters: {
    bridge: bridgeFor({
      ...answered,
      approval: approval({ permission: 'autoreview', waitsOn: 'concerns' }),
    }),
  },
};

export const AgentRunsReviewInDaylight: Story = {
  parameters: { ...AgentRunsReview.parameters, theme: 'daylight' },
};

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

/** A decision for the owner that waits, because its fix is only a commit so far. */
export const HeldDecision: Story = {
  parameters: {
    bridge: bridgeFor({
      ...answered,
      concerns: answered.concerns!.map((concern, index) =>
        index === 1
          ? {
              ...concern,
              note: 'The limit is in the configuration now, and not in the code as you asked.',
              held: true,
            }
          : concern,
      ),
    }),
  },
};

const withUpdate = (update: Partial<ReviewUpdate>): Story => ({
  parameters: {
    bridge: bridgeFor({
      ...answered,
      update: { draft: null, suggested: false, sent: [], ...update },
    }),
  },
});
const draft: NonNullable<ReviewUpdate['draft']> = {
  state: 'ready',
  at: 1,
  body: [
    'These points from my review are still open:',
    '',
    '- `retry.go`, line 20: The delay between two attempts is still fixed. ([link](https://github.com/acme/api/pull/7#discussion_r1))',
    '- The runbook does not say what happens after the last attempt. ([link](https://github.com/acme/api/pull/7#issuecomment-2))',
  ].join('\n'),
  decisions:
    'I still have to decide about [`retry.go`, lines 5-7](https://github.com/acme/api/pull/7#discussion_r2). You do not have to do anything there.',
  outdated: false,
};

/** The author handled some concerns and not others, so an update helps now. */
export const UpdateSuggested: Story = withUpdate({ suggested: true });

/** The agent writes an update for the author. */
export const UpdateAsked: Story = withUpdate({
  draft: { ...draft, state: 'asked', body: '', decisions: null },
});

/** The draft of an update, which goes out only when the owner posts it. */
export const UpdateDraft: Story = withUpdate({ draft });

/** A push arrived after the owner asked for the draft. */
export const UpdateOutdated: Story = withUpdate({ draft: { ...draft, outdated: true } });

const settled: View = {
  ...answered,
  concerns: answered.concerns!.map((concern) => ({ ...concern, group: 'settled' as const })),
};

/** What the approval waits on, and who sends it. */
export const Approval: Story = {
  parameters: {
    bridge: bridgeFor({
      ...answered,
      approval: approval({ waitsOn: 'concerns' }),
      reminder: reminder(),
    }),
  },
};

/** The levels of who approves. The last one hands the whole review to the agent. */
export const WhoApproves: Story = {
  ...Approval,
  play: async ({ canvasElement }) => {
    const row = await within(canvasElement).findByRole('button', { name: /^When settled/ });
    await userEvent.click(row);
  },
};

const reminderBody = reminderText(DEFAULT_REMINDER, [
  {
    path: 'src/restore.ts',
    from: 19,
    to: 19,
    words: 'What happens when half of the backup is applied?',
    url: 'https://github.com/acme/widgets/pull/5#discussion_r1',
  },
]);
const reminded = bridgeFor({
  ...answered,
  approval: approval({ waitsOn: 'concerns' }),
  reminder: reminder({ sent: ['PRR_9'] }),
  host: {
    ...answered.host!,
    sentReviews: [
      ...answered.host!.sentReviews,
      sentReview({
        id: 'PRR_9',
        state: 'commented',
        body: reminderBody,
        submittedAt: Date.now() - 2 * 60_000,
      }),
    ],
  },
});

/** The author requested a review too early, and sessionhub reminded them. The row is open. */
export const Reminded: Story = {
  parameters: { bridge: reminded },
  play: async ({ canvasElement }) => {
    const row = await within(canvasElement).findByRole('button', { name: /^Early request/ });
    await userEvent.click(row);
  },
};

/** The reminder under "Reviews you sent", with its text. */
export const TheReminder: Story = {
  args: { asked: { kind: 'sent', id: 'PRR_9' } },
  parameters: { bridge: reminded },
};

/** Every concern is settled, and the owner approves. */
export const ReadyToApprove: Story = {
  parameters: {
    bridge: bridgeFor({
      ...settled,
      approval: approval({ permission: 'ask', waitsOn: 'permission' }),
      advice: {
        outcome: 'approve',
        reason: 'The limit is in the last push, and the constant has a name.',
        at: Date.now() - 4 * 60_000,
      },
    }),
  },
};

/** Only the review that the owner did not send holds the approval back. */
export const FinishYourReview: Story = {
  parameters: {
    bridge: bridgeFor({
      ...settled,
      comments: [reviewComment({ id: 1 })],
      approval: approval({ waitsOn: 'unfinished' }),
      advice: {
        outcome: 'finish_review',
        reason: 'Every concern is settled. Finish your review: 1 comment not sent.',
        at: Date.now() - 4 * 60_000,
      },
    }),
  },
};

export const ConfirmingApproval: Story = {
  parameters: {
    bridge: bridgeFor({
      ...settled,
      approval: approval({
        permission: 'after_review',
        waitsOn: 'confirming',
        sent: [{ reviewId: 'PRR_2', reason: 'The limit is in the last push.' }],
      }),
    }),
  },
};

/** sessionhub approved. The review is under "Reviews you sent", with the reason. */
export const ApprovedForYou: Story = {
  args: { asked: { kind: 'sent', id: 'PRR_2' } },
  parameters: {
    bridge: bridgeFor({
      ...settled,
      approval: approval({
        waitsOn: 'approved',
        sent: [
          {
            reviewId: 'PRR_2',
            reason: 'The limit is in the last push, and the constant has a name.',
          },
        ],
      }),
    }),
  },
};

const approach =
  'I would rather see the retry in the queue than in the restore itself. Then a restart does not lose it.';
/** Two requests that are not on a line: one in an overall comment, one in a comment of the owner. */
const withPoints: View = {
  ...answered,
  host: {
    ...answered.host!,
    comments: [
      hostComment({
        id: 'IC_7',
        author: { login: 'owner', bot: false },
        body: 'Please add a test for a restart.',
        createdAt: Date.now() - 3 * 60 * 60_000,
      }),
      hostComment({
        id: 'IC_8',
        body: 'About the queue: it has no delay today. Can we do that in a next pull request?',
        createdAt: Date.now() - 2 * 60 * 60_000,
      }),
    ],
    sentReviews: answered.host!.sentReviews.map((review) =>
      review.id === 'PRR_2'
        ? {
            ...review,
            body: `Nice work, this is much easier to follow than the old restore.\n\n${approach}\n\nThe other points are on the lines.`,
          }
        : review,
    ),
  },
  concerns: [
    {
      id: 'P1',
      kind: 'point',
      group: 'needs_you',
      note: 'dana did not change the approach, and asks to move it to a next pull request. Until then, a restart still loses the retry.',
      assessedAt: Date.now() - 4 * 60_000,
      suggestedReply: 'Fine for me, if you open an issue for it and link it here.',
    },
    { id: 'P2', kind: 'point', group: 'waiting', checking: true },
    ...answered.concerns!,
  ],
  points: [
    {
      id: 'P1',
      commentId: 'PRR_2',
      text: 'Move the retry from the restore to the queue, so that a restart does not lose it.',
      quote: approach,
      by: 'agent',
      since: [
        { kind: 'comment', id: 'IC_8' },
        {
          kind: 'commit',
          oid: '3f9a2c1d5e6b7a8c9d0e1f2a3b4c5d6e7f8a9b0c',
          subject: 'Stop after five attempts',
          at: Date.now() - 60 * 60_000,
        },
      ],
    },
    {
      id: 'P2',
      commentId: 'IC_7',
      text: 'Please add a test for a restart.',
      quote: 'Please add a test for a restart.',
      by: 'you',
      since: [],
    },
  ],
  unreadComments: [],
};

/** A request of an overall comment, open, with what the author did about it. */
export const PointOfComment: Story = {
  args: { asked: { kind: 'concerns', ids: ['P1'] } },
  parameters: { bridge: bridgeFor(withPoints) },
};

/** A sent review with the concerns below its overall comment. */
export const SentWithPoints: Story = {
  args: { asked: { kind: 'sent', id: 'PRR_2' } },
  parameters: {
    bridge: bridgeFor({
      ...withPoints,
      concerns: withPoints.concerns!.map((concern) => ({ ...concern, group: 'waiting' })),
      points: [
        ...withPoints.points!,
        {
          ...withPoints.points![0]!,
          id: 'P3',
          text: 'Put the other points on the lines.',
          removed: true,
        },
      ],
    }),
  },
};

/** A comment of the author that answers a concern. */
export const AnswerToPoint: Story = {
  args: { asked: { kind: 'others' } },
  parameters: { bridge: bridgeFor({ ...withPoints, newComments: ['IC_8'] }) },
};

/** The reviews that went out. The asked one is open, because none of its concerns needs the owner. */
export const Sent: Story = {
  args: { asked: { kind: 'sent', id: 'PRR_2' } },
  parameters: { bridge: bridgeFor(answered) },
};

/** What everyone else wrote on the pull request. */
export const Others: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('tab', { name: /^Your concerns/ }));
    await userEvent.keyboard('{End}');
    await canvas.findByRole('heading', { name: 'Everyone else' });
  },
};

/** Comments that arrived since the last visit: the count in the tab, and the marks. */
export const NewComments: Story = {
  args: { asked: { kind: 'others' } },
  parameters: { bridge: bridgeFor({ ...answered, newComments: ['c2', 'IC_1'] }) },
};
