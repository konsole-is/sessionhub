import type { Meta, StoryObj } from '@storybook/react-vite';
import type { GitView as GitViewData, HostItem } from '@sessionhub/protocol';
import { session } from '../../stories/fixtures.ts';
import { thread as chatThread } from '../../test/changes.ts';
import { issueItem, prItem, pullRequestDetail, waitingComment } from '../../test/git.ts';
import { GitView } from './GitView.tsx';

const from = (item: HostItem, id: string): HostItem => ({
  ...item,
  ownerSessionId: id,
  sessionIds: [id],
});

const view = (items: HostItem[]): GitViewData => ({
  items,
  hosts: [{ host: 'github', hostName: 'GitHub', error: null, rateLimitedUntil: null, readAt: 1 }],
  threads: [],
});

const sessions = [
  session({ id: 's1', title: 'Session export' }),
  session({ id: 'c1', title: 'Fix the sidebar order', parentId: 's1', state: 'working' }),
  session({ id: 'c2', title: 'Write the release notes', parentId: 's1' }),
];

const meta = {
  title: 'Git/GitView',
  component: GitView,
  args: { sessionId: 's1', onShowSession: () => {} },
  decorators: [
    (Story) => (
      <div style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  parameters: {
    bridge: {
      handlers: {
        'sessions.list': () => sessions,
        'git.get': () =>
          view([
            from(prItem(188, { title: 'Release notes for 0.9' }), 'c2'),
            from(
              prItem(187, { title: 'Keep pinned sessions first', waiting: [waitingComment()] }),
              'c1',
            ),
            prItem(185, { title: 'Review view' }),
            from(issueItem(178, { title: 'Sidebar order changes' }), 'c1'),
          ]),
      },
    },
  },
} satisfies Meta<typeof GitView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithChildSessions: Story = {};

export const OneSession: Story = {
  parameters: {
    bridge: {
      handlers: {
        'sessions.list': () => sessions,
        'git.get': () =>
          view([prItem(185, { title: 'Review view' }), issueItem(178, { title: 'Sidebar order' })]),
      },
    },
  },
};

const reviewer = { login: 'copilot-pull-request-reviewer', bot: true };
const reviewThread = {
  id: 'T1',
  path: 'src/session-queue.ts',
  startLine: 40,
  line: 44,
  resolved: false,
  outdated: false,
  reviewId: null,
  comments: [
    {
      id: 'C1',
      author: reviewer,
      body: 'Recheck stop eligibility inside the session queue.',
      createdAt: 1_000,
      editedAt: null,
    },
  ],
};

/** A pull request with one entry that waits and two that the session fixed on its own. */
const fixedItem = prItem(221, {
  title: 'feat(desktop): move a session to Done as soon as its agent says it is done',
  pullRequest: pullRequestDetail({ threads: [reviewThread] }),
  waiting: [waitingComment()],
  autoFixed: [
    { id: 'C1', threadId: 'T1', at: 1_100 },
    { id: 'C9', threadId: 'T9', at: 1_200 },
  ],
});

const fixedView = (): GitViewData => ({
  ...view([fixedItem, prItem(185, { title: 'Review view' })]),
  threads: [
    chatThread({
      host: {
        host: 'github',
        hostName: 'GitHub',
        prUrl: fixedItem.url,
        threadId: 'T1',
        outdated: false,
      },
      messages: [
        {
          id: 1,
          threadId: 1,
          author: 'you',
          authorName: 'Auto-fix',
          body: 'Auto-fix sent this to Claude.',
          at: 1_050,
          postedToHost: false,
          fromTranscript: false,
        },
        {
          id: 2,
          threadId: 1,
          author: 'agent',
          authorName: 'Claude',
          body: 'The one open issue of this review is fixed in bbb621b.',
          at: 1_100,
          postedToHost: true,
          fromTranscript: false,
        },
      ],
    }),
  ],
});

/** The list badges and the Summary rows show the same count badge. */
export const AutoFixedSummary: Story = {
  parameters: {
    bridge: { handlers: { 'sessions.list': () => sessions, 'git.get': fixedView } },
  },
};

/** An Auto-fixed entry, opened and focused as a notification opens it. */
export const AutoFixedEntry: Story = {
  args: {
    target: { key: fixedItem.key, entry: { kind: 'thread', id: 'C1', threadId: 'T1' }, nonce: 1 },
  },
  parameters: {
    bridge: { handlers: { 'sessions.list': () => sessions, 'git.get': fixedView } },
  },
};

const QUESTION =
  'Should Clear also stop a session that is still working, or only one that is done? ' +
  'Stopping a working session loses its turn.';

const askedThread = {
  ...reviewThread,
  id: 'T2',
  path: 'src/clear.ts',
  startLine: 12,
  line: 18,
  comments: [
    {
      id: 'C2',
      author: reviewer,
      body: 'Clear stops every session in the column, including ones that just started working.',
      createdAt: 900,
      editedAt: null,
    },
  ],
};

/** One entry where the session asks the owner, one that the session fixed on its own. */
const mixedItem = prItem(221, {
  title: 'feat(desktop): move a session to Done as soon as its agent says it is done',
  pullRequest: pullRequestDetail({ threads: [askedThread, reviewThread] }),
  waiting: [
    {
      kind: 'thread',
      id: 'C2',
      threadId: 'T2',
      author: reviewer,
      at: 1_150,
      question: QUESTION,
      discussion: true,
    },
  ],
  autoFixed: [{ id: 'C1', threadId: 'T1', at: 1_100 }],
});

const chatOn = (threadId: string, id: number, messages: Array<[string, string]>) =>
  chatThread({
    id,
    host: { host: 'github', hostName: 'GitHub', prUrl: mixedItem.url, threadId, outdated: false },
    messages: messages.map(([who, body], index) => ({
      id: id * 10 + index,
      threadId: id,
      author: who === 'Claude' ? 'agent' : 'you',
      authorName: who,
      body,
      at: 1_050 + index * 50,
      postedToHost: false,
      fromTranscript: false,
    })),
  });

const mixedView = (): GitViewData => ({
  ...view([mixedItem]),
  threads: [
    chatOn('T2', 2, [
      ['Auto-fix', 'Auto-fix sent this to Claude.'],
      ['Claude', QUESTION],
    ]),
    chatOn('T1', 1, [
      ['Auto-fix', 'Auto-fix sent this to Claude.'],
      ['Claude', 'The one open issue of this review is fixed in bbb621b.'],
    ]),
  ],
});

/**
 * Two entries of one pull request: first one where the session asks the owner a question
 * with ask_owner, then one that the session fixed on its own.
 */
export const AsksYouVersusAutoFixed: Story = {
  args: {
    target: { key: mixedItem.key, entry: { kind: 'thread', id: 'C2', threadId: 'T2' }, nonce: 1 },
  },
  parameters: {
    bridge: { handlers: { 'sessions.list': () => sessions, 'git.get': mixedView } },
  },
};
