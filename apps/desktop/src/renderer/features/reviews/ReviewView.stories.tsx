import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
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
import {
  approval,
  hostComment,
  hostThread,
  reminder,
  reviewComment,
  reviewPullRequest,
  reviewView,
} from '../../test/reviews.ts';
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
  proposedReview: {
    body: 'The retry loop is clear, but it has **no limit**. A restore that always fails then blocks the queue.',
    event: 'request_changes',
    at: 0,
    head: '0123456789abcdef',
    base: 'fedcba9876543210',
  },
  suggestions: { state: 'done', at: 0, found: 2 },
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
  args: { sessionId: 's1', agent: 'Claude' },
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

const showReview = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const panel = await within(canvasElement).findByRole('tab', { name: /^Your review/ });
  await userEvent.click(panel);
};

export const Files: Story = {};

export const WithComments: Story = { play: showReview };

const many: View = {
  ...full,
  comments: Array.from({ length: 9 }, (_, index) =>
    reviewComment({
      id: index + 1,
      fromLine: 4,
      toLine: 5 + index,
      state: 'proposed',
      origin: 'agent',
      body: 'What tries this again after an error of the store? The delay is 0 here and the state does not change between two reads, so it looks like the next try only comes with the regular check. Is that intended?',
    }),
  ),
};

export const ManySuggestions: Story = { parameters: { bridge: bridgeFor(many) }, play: showReview };

export const InDaylight: Story = { parameters: { theme: 'daylight' }, play: showReview };

/** The agent updated a comment after a discussion. */
export const Discussed: Story = {
  play: showReview,
  parameters: {
    bridge: bridgeFor({
      ...full,
      threads: [
        thread({
          id: 9,
          about: { kind: 'comment', id: 2 },
          appliedAt: 4,
          messages: [
            { ...question.messages[0]!, threadId: 9, body: 'Is a fixed number right here?' },
            {
              ...question.messages[1]!,
              threadId: 9,
              body: 'A limit on the **total time** fits better. The comment asks for that now.',
            },
          ],
        }),
      ],
      comments: full.comments.map((comment) =>
        comment.id === 2
          ? { ...comment, body: 'Stop after a set time.', previous: comment.body, updatedAt: 4 }
          : comment,
      ),
    }),
  },
};

/** The agent reads the changes to suggest comments. */
export const Reading: Story = {
  play: showReview,
  parameters: {
    bridge: bridgeFor(reviewView({ suggestions: { state: 'asked', at: 0, found: 0 } })),
  },
};

/** The menu of Submit, with the choices for later. */
export const SubmitMenu: Story = {
  parameters: {
    bridge: bridgeFor({ ...full, approval: approval({ waitsOn: 'review' }), reminder: reminder() }),
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(
      await within(canvasElement).findByRole('button', { name: 'Submit review…' }),
    );
  },
};

/** The pull request merged: Submit and the request for suggestions are off. */
export const Merged: Story = {
  play: showReview,
  parameters: {
    bridge: bridgeFor(reviewView({ pullRequest: reviewPullRequest({ state: 'merged' }) })),
  },
};

/** A file renamed since the last review. The change has its old path too, but the button counts 1. */
export const RenamedSinceReview: Story = {
  parameters: {
    bridge: bridgeFor(
      reviewView({
        workspace: workspace({
          diff: [diffFile(), diffFile({ path: 'clock.go', oldPath: 'time.go', status: 'renamed' })],
          changes: [change([changeFile(), changeFile({ path: 'clock.go' })])],
        }),
        reviewedHead: 'aaaa000',
        changedSinceReview: ['time.go', 'clock.go'],
      }),
    ),
  },
};

/** The first look: no comments yet, and no earlier review. */
export const Fresh: Story = { parameters: { bridge: bridgeFor(reviewView()) }, play: showReview };

export const NoOpenConcerns: Story = {
  parameters: { bridge: bridgeFor(reviewView({ reviewedHead: 'aaaa000' })) },
  play: showReview,
};

const selfReview = reviewView({
  pullRequest: reviewPullRequest({ isOwn: true, author: 'owner' }),
  canFinishSelfReview: true,
});
let selfView = selfReview;

export const CleanSelfReview: Story = {
  play: showReview,
  beforeEach: () => {
    selfView = selfReview;
  },
  parameters: {
    bridge: {
      handlers: {
        ...bridgeFor(selfReview).handlers,
        'reviews.get': () => selfView,
        'reviews.finishSelfReview': () => {
          selfView = {
            ...selfReview,
            reviewedHead: selfReview.head,
            changedSinceReview: [],
            canFinishSelfReview: undefined,
          };
          return null;
        },
      },
    } satisfies StoryBridgeOptions,
  },
};

const by = (login: string) => ({ login, bot: false });

/** After a sent review: a concern of each group, and a new review that is not sent. */
export const WithConcerns: Story = {
  play: showReview,
  parameters: {
    bridge: bridgeFor({
      ...full,
      reviewedHead: 'aaaa000',
      changedSinceReview: ['retry.go'],
      host: { viewer: 'owner', comments: [], reviews: [], sentReviews: [] },
      hostThreads: [
        hostThread({
          startLine: 4,
          line: 6,
          comments: [
            hostComment({ id: 'c1', author: by('owner'), body: 'This loop has no limit.' }),
            hostComment({ id: 'c2', body: 'Added `maxRetries` in the last push.' }),
          ],
        }),
        hostThread({
          id: 'PRRT_2',
          line: 20,
          comments: [hostComment({ id: 'c3', author: by('owner'), body: 'Name the constant.' })],
        }),
        hostThread({
          id: 'PRRT_3',
          line: 21,
          resolved: true,
          resolvedBy: 'owner',
          comments: [
            hostComment({
              id: 'c4',
              author: by('owner'),
              body: 'The wait between two tries is fixed. If ten workers fail at the same time, they all try again at the same time. Please add a random part to it.',
            }),
          ],
        }),
      ],
      concerns: [
        { id: 'PRRT_1', kind: 'thread', group: 'needs_you' },
        { id: 'PRRT_2', kind: 'thread', group: 'waiting' },
        { id: 'PRRT_3', kind: 'thread', group: 'settled' },
      ],
    }),
  },
};

/** Threads whose lines are gone show below the description of the file, and a folded one is short. */
export const WithoutLine: Story = {
  parameters: {
    bridge: bridgeFor(
      reviewView({
        hostThreads: [
          hostThread({
            line: null,
            originalLine: 12,
            outdated: true,
            resolved: true,
            comments: [
              hostComment({
                id: 'c1',
                body: 'Both checks drop the result, so a restore can start without enough space.\n\nKeep the computed size, and wait until the status shows it before the check passes. The same problem is in the second check.',
              }),
            ],
          }),
          hostThread({ id: 'PRRT_2', line: null, originalLine: 14, outdated: true }),
        ],
      }),
    ),
  },
};
