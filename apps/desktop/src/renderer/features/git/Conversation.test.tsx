import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { GitView as GitViewData, HostItem } from '@sessionhub/protocol';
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
) {
  const view: GitViewData = { items: [data], hosts: [] };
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
