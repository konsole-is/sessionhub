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
import { hostComment, hostThread, reviewComment, reviewView } from '../../test/reviews.ts';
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

/** Drafts, a proposal, a thread on GitHub and a private answer under their lines. */
export const WithComments: Story = {};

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
export const Fresh: Story = { parameters: { bridge: bridgeFor(reviewView()) } };

const by = (login: string) => ({ login, bot: false });

/** A concern that needs the owner, one that waits for the author, and a settled one. */
export const WithConcerns: Story = {
  parameters: {
    bridge: bridgeFor({
      ...full,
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
