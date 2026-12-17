import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { GitView as GitViewData, HostItem, Thread } from '@sessionhub/protocol';
import { thread as changesThread } from '../../test/changes.ts';
import { installBridge } from '../../test/bridge.ts';
import { prItem, pullRequestDetail } from '../../test/git.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { conversation, entryHeading } from './conversation.ts';
import { GitView } from './GitView.tsx';

const erin = { login: 'erin', bot: false };
const comment = (id: string, body: string, createdAt: number) => ({
  id,
  author: erin,
  body,
  createdAt,
  editedAt: null,
});
const thread = {
  id: 'T1',
  path: 'src/export.ts',
  startLine: 10,
  line: 12,
  resolved: false,
  outdated: false,
  reviewId: null,
  comments: [
    comment('C1', 'Name the constant.', 20),
    { ...comment('C2', 'Which one?', 30), author: { login: 'alice', bot: false } },
  ],
};

/** A pull request with a review thread, a comment and a review text. */
const item = (patch: Partial<HostItem> = {}) =>
  prItem(5, {
    pullRequest: pullRequestDetail({
      threads: [thread],
      comments: [comment('IC_1', 'Looks useful.', 10)],
      reviews: [
        {
          id: 'R_1',
          author: { login: 'carol', bot: false },
          state: 'changes_requested',
          body: 'See the thread.',
          submittedAt: 40,
        },
      ],
    }),
    ...patch,
  });

function show(
  data: HostItem,
  handlers: Parameters<typeof installBridge>[0] = {},
  onOpenInChanges = vi.fn(),
  threads: Thread[] = [],
) {
  const view: GitViewData = { items: [data], hosts: [], threads };
  const bridge = installBridge({ 'git.get': () => view, ...handlers });
  renderWithQueries(<GitView sessionId="s1" onOpenInChanges={onOpenInChanges} />);
  return { bridge, onOpenInChanges };
}

async function openConversation() {
  await userEvent.setup().click(await screen.findByRole('tab', { name: 'Conversation' }));
}

const entry = (name: string) => screen.getByRole('article', { name });
const filter = (name: string) =>
  within(screen.getByRole('radiogroup', { name: 'Show entries' })).getByRole('radio', { name });

describe('conversation', () => {
  it('orders threads, comments and review texts by when they started, and names each', () => {
    expect(conversation(item()).map(entryHeading)).toEqual([
      'erin commented',
      'src/export.ts lines 10-12',
      'carol requested changes',
    ]);
  });
});

describe('Conversation', () => {
  it('nests the replies of a thread and marks what waits for the owner', async () => {
    show(
      item({
        waiting: [{ kind: 'comment', id: 'IC_1', threadId: null, author: erin, at: 10 }],
      }),
    );
    await openConversation();
    expect(
      within(entry('erin commented')).getByRole('img', { name: 'Waits for you' }),
    ).toBeInTheDocument();
    const replies = entry('src/export.ts lines 10-12');
    expect(replies).toHaveTextContent('Name the constant.');
    expect(replies).toHaveTextContent('Which one?');
    expect(within(replies).queryByRole('img')).not.toBeInTheDocument();
  });

  it('marks the comments that a bot wrote, and no others', async () => {
    const bot = {
      ...comment('IC_bot', 'Coverage went down.', 50),
      author: { login: 'ci', bot: true },
    };
    show(item({ pullRequest: pullRequestDetail({ comments: [bot, comment('IC_1', 'Hi.', 10)] }) }));
    await openConversation();
    expect(within(entry('ci commented')).getByText('bot')).toBeInTheDocument();
    expect(within(entry('erin commented')).queryByText('bot')).not.toBeInTheDocument();
  });

  it('shows the question with which the session handed an entry back', async () => {
    show(
      item({
        waiting: [
          {
            kind: 'thread',
            id: 'C2',
            threadId: 'T1',
            author: erin,
            at: 30,
            question: 'Rename it in the public API too?',
          },
        ],
      }),
    );
    await openConversation();
    const replies = entry('src/export.ts lines 10-12');
    expect(within(replies).getByRole('region', { name: 'The session asks' })).toHaveTextContent(
      'Rename it in the public API too?',
    );
    expect(within(entry('erin commented')).queryByRole('region')).not.toBeInTheDocument();
  });

  it('shows the question of the session about merge conflicts in the Conflicts tab', async () => {
    const user = userEvent.setup();
    show(
      prItem(5, {
        pullRequest: pullRequestDetail({ mergeable: 'conflicting' }),
        waiting: [
          {
            kind: 'conflict',
            id: 'conflict',
            threadId: null,
            author: null,
            at: 1,
            question: 'Keep both changes?',
          },
        ],
      }),
    );
    await user.click(await screen.findByRole('tab', { name: 'Conflicts' }));
    expect(screen.getByRole('region', { name: 'The session asks' })).toHaveTextContent(
      'Keep both changes?',
    );
  });

  it('filters to what waits and to what was Auto-fixed', async () => {
    const user = userEvent.setup();
    show(
      item({
        waiting: [{ kind: 'comment', id: 'IC_1', threadId: null, author: erin, at: 10 }],
        autoFixed: [{ id: 'C1', threadId: 'T1', at: 50 }],
      }),
    );
    await openConversation();
    await user.click(filter('Waits for me'));
    expect(
      within(screen.getByRole('list', { name: 'Conversation' }))
        .getAllByRole('article')
        .map((node) => node.getAttribute('aria-label')),
    ).toEqual(['erin commented']);
    await user.keyboard('{ArrowRight}');
    expect(filter('Auto-fixed')).toHaveAttribute('aria-checked', 'true');
    expect(
      within(screen.getByRole('list', { name: 'Conversation' }))
        .getAllByRole('article')
        .map((node) => node.getAttribute('aria-label')),
    ).toEqual(['src/export.ts lines 10-12']);
  });

  it('opens the waiting entries from the Summary', async () => {
    show(
      item({ waiting: [{ kind: 'comment', id: 'IC_1', threadId: null, author: erin, at: 10 }] }),
    );
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: /Waits for you.*Open them/ }));
    expect(screen.getByRole('tab', { name: 'Conversation' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(filter('Waits for me')).toHaveAttribute('aria-checked', 'true');
  });

  it('resolves a thread, marks a comment as read and opens a thread in Changes', async () => {
    const user = userEvent.setup();
    const calls: unknown[] = [];
    const { onOpenInChanges } = show(
      item({ waiting: [{ kind: 'comment', id: 'IC_1', threadId: null, author: erin, at: 10 }] }),
      {
        'git.resolve': (params) => {
          calls.push(['resolve', params]);
          return null;
        },
        'git.markRead': (params) => {
          calls.push(['read', params]);
          return null;
        },
      },
    );
    await openConversation();
    await user.click(
      within(entry('src/export.ts lines 10-12')).getByRole('button', { name: 'Resolve' }),
    );
    await user.click(within(entry('erin commented')).getByRole('button', { name: 'Mark as read' }));
    await user.click(
      within(entry('src/export.ts lines 10-12')).getByRole('button', { name: 'Open in Changes' }),
    );
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls).toEqual([
      ['resolve', { key: 'github:acme/widgets#5', threadId: 'T1', resolved: true }],
      ['read', { key: 'github:acme/widgets#5', ids: ['IC_1'] }],
    ]);
    expect(onOpenInChanges).toHaveBeenCalledWith('https://github.com/acme/widgets/pull/5', 'T1');
  });

  it('offers no Open in Changes once the pull request is merged', async () => {
    show(item({ pullRequest: { ...item().pullRequest!, state: 'merged' } }));
    await openConversation();
    expect(screen.queryByRole('button', { name: 'Open in Changes' })).not.toBeInTheDocument();
  });

  it('posts a reply to a comment, and keeps the text with the error when the post fails', async () => {
    const user = userEvent.setup();
    let fail = true;
    const posts: unknown[] = [];
    show(item(), {
      'git.reply': (params) => {
        if (fail) throw new Error('GitHub refused the comment.');
        posts.push(params);
        return null;
      },
    });
    await openConversation();
    const box = entry('erin commented');
    await user.click(within(box).getByRole('button', { name: 'Reply' }));
    await user.type(within(box).getByRole('textbox', { name: 'Reply on GitHub' }), 'Thanks.');
    await user.click(within(box).getByRole('button', { name: 'Post' }));
    expect(await within(box).findByRole('alert')).toHaveTextContent('GitHub refused the comment.');
    expect(within(box).getByRole('textbox', { name: 'Reply on GitHub' })).toHaveValue('Thanks.');
    fail = false;
    await user.click(within(box).getByRole('button', { name: 'Post' }));
    await waitFor(() =>
      expect(
        within(box).queryByRole('textbox', { name: 'Reply on GitHub' }),
      ).not.toBeInTheDocument(),
    );
    expect(posts).toEqual([
      {
        key: 'github:acme/widgets#5',
        target: { kind: 'comment', commentId: 'IC_1' },
        body: 'Thanks.',
      },
    ]);
  });

  it('replies in a review thread by its id', async () => {
    const user = userEvent.setup();
    const posts: unknown[] = [];
    show(item(), {
      'git.reply': (params) => {
        posts.push(params);
        return null;
      },
    });
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    await user.click(within(box).getByRole('button', { name: 'Reply' }));
    await user.type(within(box).getByRole('textbox', { name: 'Reply on GitHub' }), 'The timeout.');
    await user.click(within(box).getByRole('button', { name: 'Post' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ target: { kind: 'thread', threadId: 'T1' } });
  });

  it('ends the review of an Auto-fixed thread with Looks right or Reopen', async () => {
    const user = userEvent.setup();
    const reviews: unknown[] = [];
    show(item({ autoFixed: [{ id: 'C1', threadId: 'T1', at: 50 }] }), {
      'git.reviewFix': (params) => {
        reviews.push(params);
        return null;
      },
    });
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    expect(within(box).getByRole('img', { name: 'Auto-fixed' })).toBeInTheDocument();
    await user.click(within(box).getByRole('button', { name: 'Looks right' }));
    await user.click(within(box).getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(reviews).toHaveLength(2));
    expect(reviews).toEqual([
      { key: 'github:acme/widgets#5', id: 'C1', reopen: false },
      { key: 'github:acme/widgets#5', id: 'C1', reopen: true },
    ]);
  });
});

const PR = 'https://github.com/acme/widgets/pull/5';

/** A thread that carries the owner's messages to the session about an entry of PR. */
const asked = (entryId: string, patch: Partial<Thread> = {}, kind?: 'comment' | 'conflict') =>
  changesThread({
    id: 40,
    host: {
      host: 'github',
      hostName: 'GitHub',
      prUrl: PR,
      threadId: entryId,
      outdated: false,
      ...(kind ? { entry: kind } : {}),
    },
    messages: [
      {
        id: 1,
        threadId: 40,
        author: 'host',
        authorName: 'erin',
        body: 'Looks useful.',
        at: 1,
        postedToHost: true,
        fromTranscript: false,
      },
      {
        id: 2,
        threadId: 40,
        author: 'you',
        authorName: 'You',
        body: 'Is it?',
        at: 2,
        postedToHost: false,
        fromTranscript: false,
      },
      {
        id: 3,
        threadId: 40,
        author: 'agent',
        authorName: 'Claude',
        body: 'Yes, it is.',
        at: 3,
        postedToHost: false,
        fromTranscript: false,
      },
    ],
    ...patch,
  });

describe('Ask the session and Send to fix', () => {
  it('asks the session about a comment, and needs a question', async () => {
    const user = userEvent.setup();
    const asks: unknown[] = [];
    show(item(), {
      'git.ask': (params) => {
        asks.push(params);
        return asked('IC_1', {}, 'comment');
      },
    });
    await openConversation();
    const box = entry('erin commented');
    await user.click(within(box).getByRole('button', { name: 'Ask the session' }));
    expect(within(box).getByRole('button', { name: 'Ask' })).toBeDisabled();
    await user.type(
      within(box).getByRole('textbox', { name: 'Question for the session' }),
      'Is it?',
    );
    await user.click(within(box).getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(asks).toHaveLength(1));
    expect(asks[0]).toEqual({
      key: 'github:acme/widgets#5',
      sessionId: 's1',
      entry: { kind: 'comment', id: 'IC_1' },
      body: 'Is it?',
      fix: false,
    });
  });

  it('sends a review thread to fix without a note', async () => {
    const user = userEvent.setup();
    const asks: unknown[] = [];
    show(item(), {
      'git.ask': (params) => {
        asks.push(params);
        return asked('T1', { fix: true });
      },
    });
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    await user.click(within(box).getByRole('button', { name: 'Send to fix' }));
    await user.click(within(box).getByRole('button', { name: 'Send to fix' }));
    await waitFor(() => expect(asks).toHaveLength(1));
    expect(asks[0]).toMatchObject({ entry: { kind: 'thread', id: 'T1' }, body: '', fix: true });
  });

  it('shows the private answer with a button that posts it to the code host', async () => {
    const user = userEvent.setup();
    const posts: unknown[] = [];
    show(
      item(),
      {
        'threads.postToHost': (params) => {
          posts.push(params);
          return asked('IC_1', {}, 'comment');
        },
      },
      vi.fn(),
      [asked('IC_1', {}, 'comment')],
    );
    await openConversation();
    const answer = within(entry('erin commented')).getByLabelText('With the session');
    expect(answer).toHaveTextContent('Only you see this.');
    expect(answer).toHaveTextContent('Yes, it is.');
    await user.click(within(answer).getByRole('button', { name: 'Post to GitHub' }));
    await waitFor(() => expect(posts).toEqual([{ messageId: 3 }]));
  });

  it('shows a thread sent to fix as waiting, with no post button', async () => {
    show(item(), {}, vi.fn(), [
      asked('T1', { fix: true, messages: asked('T1').messages.slice(0, 2) }),
    ]);
    await openConversation();
    const answer = within(entry('src/export.ts lines 10-12')).getByLabelText('With the session');
    expect(answer).toHaveTextContent('Sent to fix. The answer is posted on GitHub.');
    expect(within(answer).getByRole('status')).toHaveTextContent(
      'Waiting for the session to answer.',
    );
    expect(within(answer).queryByRole('button')).not.toBeInTheDocument();
  });

  it('sends merge conflicts to fix from the Conflicts tab', async () => {
    const user = userEvent.setup();
    const asks: unknown[] = [];
    show(prItem(5, { pullRequest: pullRequestDetail({ mergeable: 'conflicting' }) }), {
      'git.ask': (params) => {
        asks.push(params);
        return asked(`conflict:github:acme/widgets#5`, { fix: true }, 'conflict');
      },
    });
    await user.click(await screen.findByRole('tab', { name: 'Conflicts' }));
    expect(screen.queryByRole('button', { name: 'Ask the session' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send to fix' }));
    await user.click(screen.getByRole('button', { name: 'Send to fix' }));
    await waitFor(() => expect(asks).toHaveLength(1));
    expect(asks[0]).toMatchObject({ entry: { kind: 'conflict', id: 'conflict' }, fix: true });
  });
});
