import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { GitView as GitViewData, HostItem, Thread } from '@sessionhub/protocol';
import type { Move } from '../../keys/focus-map.ts';
import { claimMove } from '../../keys/FocusZones.tsx';
import { thread as changesThread } from '../../test/changes.ts';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { prItem, pullRequestDetail } from '../../test/git.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { commentBody, conversation, entryHeading } from './conversation.ts';
import { GitView } from './GitView.tsx';
import { SessionChat } from './SessionChat.tsx';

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
/** The header of an entry, which holds its label. */
const headerOf = (box: HTMLElement) => within(box).getByRole('button', { expanded: false });
/** Opens the private chat of an entry, which stays closed while nothing waits for the owner. */
async function openChat(box: HTMLElement) {
  await userEvent.setup().click(headerOf(box));
}
const filter = (name: string) =>
  within(screen.getByRole('radiogroup', { name: 'Show entries' })).getByRole('radio', { name });

describe('conversation', () => {
  it('shows review texts, threads and comments newest first by start time', () => {
    expect(conversation(item()).map(entryHeading)).toEqual([
      'carol requested changes',
      'src/export.ts lines 10-12',
      'erin commented',
    ]);
  });
});

describe('Conversation', () => {
  it.each([
    ['erin commented', '#issuecomment-12'],
    ['carol requested changes', '#pullrequestreview-34'],
    ['src/export.ts lines 10-12', '#discussion_r56'],
  ])('opens the GitHub discussion for "%s" in the browser', async (heading, anchor) => {
    const data = structuredClone(item());
    const pr = data.pullRequest!;
    pr.comments[0]!.url = data.url + '#issuecomment-12';
    pr.reviews[0]!.url = data.url + '#pullrequestreview-34';
    pr.threads[0]!.comments[0]!.url = data.url + '#discussion_r56';
    pr.threads[0]!.comments[1]!.url = data.url + '#discussion_r78';
    const { bridge } = show(data);
    await openConversation();
    const box = entry(heading);
    await openChat(box);
    await userEvent.setup().click(within(box).getByRole('button', { name: 'Open on GitHub' }));
    expect(bridge.openUrl).toHaveBeenCalledWith(data.url + anchor);
  });

  it('shows a browser error in the discussion and lets the owner retry', async () => {
    const data = item();
    data.pullRequest!.comments[0]!.url = data.url + '#issuecomment-12';
    const { bridge } = show(data);
    bridge.openUrl.mockRejectedValueOnce(new Error('Cannot start the browser.'));
    await openConversation();
    const box = entry('erin commented');
    await openChat(box);
    const user = userEvent.setup();
    const open = within(box).getByRole('button', { name: 'Open on GitHub' });
    await user.click(open);
    expect(await within(box).findByRole('alert')).toHaveTextContent('Cannot start the browser.');
    await user.click(open);
    expect(within(box).queryByRole('alert')).toBeNull();
  });

  it('omits the browser button when a cached thread has no link', async () => {
    show(item());
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    await openChat(box);
    expect(within(box).queryByRole('button', { name: 'Open on GitHub' })).toBeNull();
    expect(within(box).getByRole('button', { name: 'Resolve on GitHub' })).toBeVisible();
  });

  it('uses the first visible line after hidden review markers as the title', async () => {
    const body =
      '  <!-- ccr-overview-v2 -->\r\n<!-- extra\nmetadata -->\n\n## Queue safety\nDetails.';
    const review = { ...item().pullRequest!.reviews[0]!, body };
    show(item({ pullRequest: pullRequestDetail({ reviews: [review] }) }));
    await openConversation();
    const box = entry('carol requested changes');
    expect(within(headerOf(box)).getByText('Queue safety…')).toBeVisible();
    await openChat(box);
    expect(within(box).getByText('Details.')).toBeVisible();
  });

  it('falls back to the thread location when the comment contains only a marker', async () => {
    const hidden = { ...thread, comments: [comment('C1', '<!-- hidden -->', 20)] };
    show(item({ pullRequest: pullRequestDetail({ threads: [hidden] }) }));
    await openConversation();
    const heading = 'src/export.ts lines 10-12';
    expect(within(headerOf(entry(heading))).getByText(heading)).toBeVisible();
  });

  it('groups only linked threads, keeps the review under filters and separates public and private drafts', async () => {
    const user = userEvent.setup();
    show(
      item({
        pullRequest: {
          ...item().pullRequest!,
          threads: [
            thread,
            {
              ...thread,
              id: 'T2',
              path: 'linked.ts',
              reviewId: 'R_1',
              comments: [comment('C3', 'First line.\nMore detail.', 25)],
            },
          ],
        },
        waiting: [{ kind: 'thread', threadId: 'T2', id: 'C3', author: erin, at: 25 }],
      }),
    );
    await openConversation();
    const group = screen.getByRole('group', { name: 'carol requested changes' });
    const linked = entry('linked.ts lines 10-12');
    expect(group).toContainElement(entry('carol requested changes'));
    expect(group).toHaveAttribute('aria-owns', linked.parentElement!.id);
    expect(linked).toHaveTextContent('First line.…');
    await user.click(filter('Needs you'));
    expect(screen.queryByRole('article', { name: /src\/export/ })).toBeNull();
    await user.click(within(linked).getByRole('button', { name: /First line/ }));
    expect(linked).toHaveTextContent('More detail.');
    await user.type(within(linked).getByRole('textbox'), 'Private');
    await user.click(within(linked).getByRole('tab', { name: /GitHub/ }));
    expect(within(linked).getByRole('textbox')).toHaveValue('');
    await user.type(within(linked).getByRole('textbox'), 'Public');
    await user.keyboard('{Shift>}{Tab}{/Shift}{ArrowLeft}');
    expect(within(linked).getByRole('textbox')).toHaveValue('Private');
  });

  it('nests the replies of a thread and marks what waits for the owner', async () => {
    show(
      item({
        waiting: [{ kind: 'comment', id: 'IC_1', threadId: null, author: erin, at: 10 }],
      }),
    );
    await openConversation();
    expect(headerOf(entry('erin commented'))).toHaveTextContent('Needs you');
    const replies = entry('src/export.ts lines 10-12');
    expect(replies).toHaveTextContent('Name the constant.');

    expect(headerOf(replies)).not.toHaveTextContent(/Needs you|Auto-fixed|asks you/);
    await openChat(replies);
    expect(replies).toHaveTextContent('Which one?');
  });

  it('preserves Markdown indentation after the verified reply label', () => {
    const body = '    const x = 1;';
    const reply = comment('C3', '[Codex Autofix]\n\n' + body, 35);
    expect(commentBody({ ...reply, agentLabel: 'Codex Autofix' })).toBe(body);
  });

  it('shows the verified agent label once and preserves personal comments with the same prefix', async () => {
    const body = '[Codex Autofix] Fixed the buffer.';
    const reply = { ...comment('C3', body, 35), agentLabel: 'Codex Autofix' };
    show(
      item({
        pullRequest: pullRequestDetail({
          threads: [{ ...thread, comments: [...thread.comments, reply] }],
          comments: [comment('personal', body, 40)],
        }),
      }),
    );
    await openConversation();
    await openChat(entry('src/export.ts lines 10-12'));
    const replies = within(entry('src/export.ts lines 10-12'));
    expect(replies.getByText('Codex Autofix')).toBeInTheDocument();
    expect(replies.getByText('Fixed the buffer.')).toBeInTheDocument();
    expect(entry('erin commented')).toHaveTextContent(body);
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

  it('shows the question in its own paragraph when the chat lacks the agent message', async () => {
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
    const chat = within(replies).getByRole('region', { name: /^With the session/ });
    expect(within(chat).getByText(/^the session asks you$/i)).toBeVisible();
    const question = within(chat).getByText('Rename it in the public API too?');
    expect(question).toHaveRole('paragraph');
    expect(question).toHaveTextContent(/^Rename it in the public API too\?$/);
    expect(entry('erin commented')).not.toHaveTextContent('Rename it in the public API too?');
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
    expect(screen.getByRole('region', { name: /^With the session/ })).toHaveTextContent(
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
    await user.click(filter('Needs you'));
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
    expect(filter('Needs you')).toHaveAttribute('aria-checked', 'true');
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
    await openChat(entry('src/export.ts lines 10-12'));
    await user.click(
      within(entry('src/export.ts lines 10-12')).getByRole('button', {
        name: 'Resolve on GitHub',
      }),
    );
    await openChat(entry('erin commented'));
    await user.click(
      within(entry('erin commented')).getByRole('button', { name: 'Mark read in Sessionhub' }),
    );
    await openChat(entry('src/export.ts lines 10-12'));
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

  it('opens the exact auto-fixed thread from its heading even when two threads share a line', async () => {
    const user = userEvent.setup();
    const { onOpenInChanges } = show(
      item({
        pullRequest: pullRequestDetail({
          threads: [
            thread,
            { ...thread, id: 'T2', resolved: true, comments: [comment('C3', 'Rename it.', 40)] },
          ],
        }),
        autoFixed: [{ id: 'C3', threadId: 'T2', at: 50 }],
      }),
    );
    await openConversation();
    await user.click(filter('Auto-fixed'));
    const heading = entry('src/export.ts lines 10-12');
    await openChat(heading);
    await user.click(within(heading).getByRole('button', { name: 'Open in Changes' }));
    expect(onOpenInChanges).toHaveBeenCalledWith('https://github.com/acme/widgets/pull/5', 'T2');
  });

  it('offers no Open in Changes once the pull request is merged', async () => {
    show(item({ pullRequest: { ...item().pullRequest!, state: 'merged' } }));
    await openConversation();
    await openChat(entry('src/export.ts lines 10-12'));
    expect(screen.queryByRole('button', { name: 'Open in Changes' })).not.toBeInTheDocument();
  });

  it('sorts threads independently when the review summary is missing', async () => {
    show(
      item({
        pullRequest: pullRequestDetail({
          threads: [
            { ...thread, reviewId: 'missing' },
            {
              ...thread,
              id: 'T2',
              reviewId: 'missing',
              path: 'new.ts',
              comments: [comment('C3', 'New', 40)],
            },
          ],
          comments: [comment('IC', 'Between', 30)],
        }),
      }),
    );
    await openConversation();
    expect(
      within(screen.getByRole('list', { name: 'Conversation' }))
        .getAllByRole('article')
        .map((el) => el.getAttribute('aria-label')),
    ).toEqual(['new.ts lines 10-12', 'erin commented', 'src/export.ts lines 10-12']);
  });

  it('preserves both drafts if a review drops out of the results but its thread remains', async () => {
    const user = userEvent.setup();
    const view = (withParent: boolean): GitViewData => ({
      items: [
        item({
          pullRequest: {
            ...item().pullRequest!,
            reviews: withParent ? item().pullRequest!.reviews : [],
            threads: [{ ...thread, reviewId: 'R_1' }],
          },
        }),
      ],
      hosts: [],
      threads: [],
    });
    installBridge({ 'git.get': () => view(true) });
    const { client } = renderWithQueries(<GitView sessionId="s1" />);
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    await openChat(box);
    await user.type(within(box).getByRole('textbox'), 'My question');
    await user.click(within(box).getByRole('tab', { name: /Public/ }));
    await user.type(within(box).getByRole('textbox'), 'My reply');
    await act(async () => {
      client.setQueryData(keys.git('s1'), view(false));
    });
    await waitFor(() =>
      expect(screen.queryByRole('article', { name: 'carol requested changes' })).toBeNull(),
    );
    expect(box).toBeVisible();
    expect(within(box).getByRole('textbox')).toHaveValue('My reply');
    await user.click(within(box).getByRole('tab', { name: /Private/ }));
    expect(within(box).getByRole('textbox')).toHaveValue('My question');
  });

  it.each([true, false])(
    'keeps the composer while posting and preserves later edits (failed %s)',
    async (fail) => {
      const user = userEvent.setup();
      let finish!: () => void;
      const pending = new Promise<null>((resolve, reject) => {
        finish = () => (fail ? reject(new Error('Post failed')) : resolve(null));
      });
      show(item(), { 'git.reply': () => pending });
      await openConversation();
      const field = () => screen.getByRole('textbox', { name: 'Comment on GitHub' });
      await user.click(screen.getByRole('button', { name: 'Comment on GitHub' }));
      await user.type(field(), 'First{Enter}');
      expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
      if (!fail) {
        await user.clear(field());
        await user.keyboard('{Escape}');
        await user.type(field(), 'Next');
      }
      await act(async () => {
        finish();
        await pending.catch(() => null);
      });
      if (fail) expect(await screen.findByRole('alert')).toHaveTextContent('Post failed');
      expect(field()).toHaveValue(fail ? 'First' : 'Next');
      expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled();
    },
  );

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
    await openChat(box);
    await user.click(within(box).getByRole('tab', { name: 'GitHub · Public' }));
    await user.type(within(box).getByRole('textbox', { name: 'Reply on GitHub' }), 'Thanks.');
    await user.click(within(box).getByRole('button', { name: 'Post' }));
    expect(await within(box).findByRole('alert')).toHaveTextContent('GitHub refused the comment.');
    expect(within(box).getByRole('textbox', { name: 'Reply on GitHub' })).toHaveValue('Thanks.');
    fail = false;
    await user.click(within(box).getByRole('button', { name: 'Post' }));
    await waitFor(() =>
      expect(within(box).getByRole('textbox', { name: 'Reply on GitHub' })).toHaveValue(''),
    );
    expect(posts).toEqual([
      {
        key: 'github:acme/widgets#5',
        target: { kind: 'comment', commentId: 'IC_1' },
        body: 'Thanks.',
      },
    ]);
  });

  it.each(['item', 'thread'])(
    'preserves Markdown whitespace when posting a public %s comment',
    async (kind) => {
      const user = userEvent.setup();
      const posts: unknown[] = [];
      show(item(), {
        'git.reply': (params) => {
          posts.push(params);
          return null;
        },
      });
      await openConversation();
      if (kind === 'item') {
        await user.click(screen.getByRole('button', { name: 'Comment on GitHub' }));
      } else {
        const box = entry('src/export.ts lines 10-12');
        await openChat(box);
        await user.click(within(box).getByRole('tab', { name: 'GitHub · Public' }));
      }
      const field = screen.getByRole('textbox');
      await user.type(field, '    {Enter}');
      expect(posts).toHaveLength(0);
      await user.type(field, 'const x = 1;  {Enter}');
      await waitFor(() =>
        expect(posts[0]).toMatchObject({ target: { kind }, body: '    const x = 1;  ' }),
      );
    },
  );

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
    await openChat(box);
    await user.click(within(box).getByRole('tab', { name: 'GitHub · Public' }));
    await user.type(within(box).getByRole('textbox', { name: 'Reply on GitHub' }), 'The timeout.');
    await user.click(within(box).getByRole('button', { name: 'Post' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ target: { kind: 'thread', threadId: 'T1' } });
  });

  it('labels an Auto-fixed entry that waits again as Needs you', async () => {
    show(
      item({
        autoFixed: [{ id: 'C1', threadId: 'T1', at: 50 }],
        waiting: [{ kind: 'thread', id: 'C2', threadId: 'T1', author: erin, at: 60 }],
      }),
    );
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    expect(headerOf(box)).toHaveTextContent('Needs you');
    expect(box).toHaveAttribute('data-tone', 'wait');
  });

  it('ends the review of an Auto-fixed thread with Accept fix or Reopen', async () => {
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
    expect(headerOf(box)).toHaveTextContent('Auto-fixed');
    await openChat(box);
    await user.click(within(box).getByRole('button', { name: 'Accept fix' }));
    await user.click(within(box).getByRole('button', { name: 'Reopen…' }));
    await user.click(within(box).getByRole('button', { name: 'Move to Needs you' }));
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

describe('The private chat with the session', () => {
  const note = {
    id: 4,
    threadId: 40,
    author: 'you' as const,
    authorName: 'Auto-fix',
    body: 'Auto-fix sent this to Claude.',
    at: 25,
    postedToHost: false,
    fromTranscript: false,
  };

  it('keeps the auto-fix note under the sent comment when a public reply arrives', async () => {
    show(item(), {}, vi.fn(), [asked('T1', { messages: [note] })]);
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    await openChat(box);
    expect(box).toHaveTextContent(
      /Name the constant\.\s*Auto-fix sent this to Claude ·.*Which one\?/,
    );
    await userEvent.setup().click(within(box).getByRole('tab', { name: /GitHub/ }));
    expect(within(box).getByText(/Auto-fix sent this to Claude ·/)).toBeVisible();
  });

  it.each([
    [true, true],
    [false, true],
    [true, false],
    [false, false],
  ])(
    'avoids guessing which reply an older note refers to after a late import (host IDs available: %s, reply still visible: %s)',
    async (hasIds, visible) => {
      const mirrored = thread.comments.map((comment, index) => ({
        ...asked('T1').messages[0]!,
        id: index === 0 ? 1 : 5,
        ...(hasIds ? { hostId: comment.id } : {}),
        authorName: comment.author.login,
        at: comment.createdAt,
        body: comment.body,
      }));
      const current = visible ? thread : { ...thread, comments: thread.comments.slice(0, 1) };
      const chat = asked('T1', { messages: [...mirrored, { ...note, at: 35 }] });
      show(item({ pullRequest: pullRequestDetail({ threads: [current] }) }), {}, vi.fn(), [chat]);
      await openConversation();
      const box = entry('src/export.ts lines 10-12');
      await openChat(box);
      const badge = within(box).getByText(/Auto-fix sent a comment in this thread to Claude/);
      expect(badge.closest('[data-reply]')).toBeNull();
    },
  );

  it('keeps an ambiguous older note outside the individual replies', async () => {
    const first = thread.comments[0]!;
    const duplicate = { ...thread, comments: [first, { ...first, id: 'C2' }] };
    const sent = { ...asked('T1').messages[0]!, body: first.body, at: first.createdAt };
    const chat = asked('T1', { messages: [sent, note] });
    show(item({ pullRequest: pullRequestDetail({ threads: [duplicate] }) }), {}, vi.fn(), [chat]);
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    await openChat(box);
    const badge = within(box).getByText(/Auto-fix sent a comment in this thread to Claude/);
    expect(badge.closest('[data-reply]')).toBeNull();
  });

  it('uses the quoted comment even when a newer comment was already mirrored', async () => {
    const host = asked('T1').messages[0]!;
    const messages = [
      { ...host, id: 1, hostId: 'C1' },
      { ...host, id: 2, hostId: 'C2' },
      { ...note, quoteId: 1 },
    ];
    show(item(), {}, vi.fn(), [asked('T1', { messages })]);
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    await openChat(box);
    expect(box).toHaveTextContent(
      /Name the constant\.\s*Auto-fix sent this to Claude ·.*Which one\?/,
    );
  });

  it('keeps the note outside the remaining comments when the sent reply disappears', async () => {
    const sent = { ...asked('T1').messages[0]!, hostId: 'C2', body: 'Which one?' };
    const chat = asked('T1', { messages: [sent, { ...note, quoteId: sent.id, at: 35 }] });
    const remaining = { ...thread, comments: thread.comments.slice(0, 1) };
    show(item({ pullRequest: pullRequestDetail({ threads: [remaining] }) }), {}, vi.fn(), [chat]);
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    await openChat(box);
    const badge = within(box).getByText(/Auto-fix sent a comment in this thread to Claude/);
    expect(badge).toBeVisible();
    expect(badge.closest('[data-reply]')).toBeNull();
  });

  it.each([
    [35, 'an earlier version'],
    [23, 'a version of this comment'],
  ] as const)(
    'describes the sent version when the code comment was edited at %i',
    async (editedAt, subject) => {
      const sent = { ...asked('T1').messages[0]!, hostId: 'C1', body: 'Name both constants.' };
      const chat = asked('T1', { messages: [sent, { ...note, quoteId: sent.id }] });
      const edited = { ...thread.comments[0]!, body: 'Name both constants.', editedAt };
      const updated = { ...thread, comments: [edited, thread.comments[1]!] };
      show(item({ pullRequest: pullRequestDetail({ threads: [updated] }) }), {}, vi.fn(), [chat]);
      await openConversation();
      const box = entry('src/export.ts lines 10-12');
      await openChat(box);
      const badge = within(box).getByText(`Auto-fix sent ${subject} to Claude ·`, { exact: false });
      expect(badge.closest('[data-reply]')).toHaveTextContent('Name both constants.');
    },
  );

  it('identifies the earlier version when a standalone comment changes after sending', async () => {
    const edited = { ...comment('IC_1', 'Please rename it.', 10), editedAt: 30 };
    const chat = asked('IC_1', {}, 'comment');
    chat.messages.push(note);
    show(item({ pullRequest: pullRequestDetail({ comments: [edited] }) }), {}, vi.fn(), [chat]);
    await openConversation();
    const box = entry('erin commented');
    await openChat(box);
    expect(within(box).getByText(/Auto-fix sent an earlier version to Claude/)).toBeVisible();
    expect(box).not.toHaveTextContent('Auto-fix sent this to Claude');
  });

  it('shows the auto-fix note above the reply tabs for a standalone comment', async () => {
    const chat = asked('IC_1', {}, 'comment');
    show(item(), {}, vi.fn(), [{ ...chat, messages: [...chat.messages, note] }]);
    await openConversation();
    const box = entry('erin commented');
    await openChat(box);
    expect(box).toHaveTextContent(
      /Looks useful\.\s*Auto-fix sent this to Claude ·.*Claude · Private/,
    );
    const privateChat = within(box).getByRole('region', { name: /only you see this/ });
    expect(within(privateChat).queryByText(/Auto-fix sent this/)).not.toBeInTheDocument();
    expect(within(privateChat).getByText('Is it?')).toBeInTheDocument();
  });

  it('shows the private messages only when the entry opens', async () => {
    show(item(), {}, vi.fn(), [asked('IC_1', {}, 'comment')]);
    await openConversation();
    const box = entry('erin commented');
    expect(within(box).queryByRole('textbox')).toBeNull();
    await openChat(box);
    expect(within(box).getByText('Yes, it is.')).toBeVisible();
    expect(within(box).getByRole('textbox', { name: 'Message Claude' })).toBeVisible();
  });
  it('asks the session about a comment with Enter in the message field', async () => {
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
    await openChat(box);
    await user.type(
      within(box).getByRole('textbox', { name: 'Message the session' }),
      'Is it?{Enter}',
    );
    await waitFor(() => expect(asks).toHaveLength(1));
    expect(asks[0]).toEqual({
      key: 'github:acme/widgets#5',
      sessionId: 's1',
      entry: { kind: 'comment', id: 'IC_1' },
      body: 'Is it?',
      fix: false,
      askedAt: null,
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
    await openChat(box);
    await user.click(within(box).getByRole('button', { name: 'Send to fix' }));
    await waitFor(() => expect(asks).toHaveLength(1));
    expect(asks[0]).toMatchObject({ entry: { kind: 'thread', id: 'T1' }, body: '', fix: true });
  });

  it('sends the text of the message field as the instruction of Send to fix', async () => {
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
    await openChat(box);
    await user.type(within(box).getByRole('textbox', { name: /^Message/ }), 'Rename it.');
    await user.click(within(box).getByRole('button', { name: 'Send to fix' }));
    await waitFor(() => expect(asks).toHaveLength(1));
    expect(asks[0]).toMatchObject({ body: 'Rename it.', fix: true });
  });

  it('sends nothing from the message field while Send to fix still runs, and keeps the draft', async () => {
    const user = userEvent.setup();
    const asks: unknown[] = [];
    show(item(), {
      'git.ask': (params) => {
        asks.push(params);
        return new Promise(() => {});
      },
    });
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    await openChat(box);
    const field = within(box).getByRole('textbox', { name: /^Message/ });
    await user.type(field, 'Rename it.');
    await user.click(within(box).getByRole('button', { name: 'Send to fix' }));
    await user.type(field, '{Enter}');
    expect(asks).toEqual([expect.objectContaining({ body: 'Rename it.', fix: true })]);
    expect(field).toHaveValue('Rename it.');
  });

  it('keeps text typed while Send to fix still runs', async () => {
    const user = userEvent.setup();
    let answer = () => {};
    show(item(), {
      'git.ask': () =>
        new Promise((resolve) => {
          answer = () => resolve(asked('T1', { fix: true }));
        }),
    });
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    await openChat(box);
    const field = within(box).getByRole('textbox', { name: /^Message/ });
    await user.type(field, 'Rename it.');
    await user.click(within(box).getByRole('button', { name: 'Send to fix' }));
    await user.type(field, ' Also X.');
    await act(async () => answer());
    expect(within(box).getByRole('textbox', { name: /^Message|^Add to/ })).toHaveValue(
      'Rename it. Also X.',
    );
  });

  it('keeps the draft and shows the error once when a message fails', async () => {
    const user = userEvent.setup();
    show(item(), {
      'git.ask': () => Promise.reject(new Error('The session is gone.')),
    });
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    await openChat(box);
    const field = within(box).getByRole('textbox', { name: /^Message/ });
    await user.type(field, 'Why?{Enter}');
    await waitFor(() => expect(within(box).getAllByText('The session is gone.')).toHaveLength(1));
    expect(field).toHaveValue('Why?');
  });

  it('offers no post of an answer that the fix still posts after it resolved the entry', async () => {
    show(item(), {}, vi.fn(), [asked('IC_1', { fix: true, resolved: true }, 'comment')]);
    await openConversation();
    await openChat(entry('erin commented'));
    const chat = within(entry('erin commented')).getByRole('region', {
      name: 'With Claude, only you see this',
    });

    expect(chat).toHaveTextContent('Yes, it is.');
    expect(within(chat).queryByRole('button', { name: /Post to|Send to fix/ })).toBeNull();
    expect(within(chat).getByRole('textbox', { name: 'Message Claude' })).toBeInTheDocument();
  });

  it('shows the private answer with a button that posts only it to the code host', async () => {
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
    await openChat(entry('erin commented'));
    const chat = within(entry('erin commented')).getByRole('region', {
      name: 'With Claude, only you see this',
    });

    expect(chat).toHaveTextContent('Is it?');
    expect(chat).toHaveTextContent('Yes, it is.');
    expect(chat).not.toHaveTextContent('Looks useful.');
    await user.click(within(chat).getByRole('button', { name: 'Post to GitHub' }));
    await waitFor(() => expect(posts).toEqual([{ messageId: 3 }]));
  });

  it('keeps a stale private message visible without waiting for a reply', async () => {
    const messages = asked('T1')
      .messages.slice(0, 2)
      .map((m) => (m.author === 'you' ? { ...m, privateReplyPending: false } : m));
    show(item(), {}, vi.fn(), [asked('T1', { resolved: false, messages })]);
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    await openChat(box);
    const chat = within(box).getByRole('region', { name: /only you see this/ });
    expect(chat).toHaveTextContent(messages[1]!.body);
    expect(chat).not.toHaveTextContent('Waiting for the session to answer.');
  });

  it('keeps waiting when a reply was recorded before a delayed fix receipt', async () => {
    const messages = asked('T1').messages;
    messages[1] = { ...messages[1]!, id: 4 };
    show(item(), {}, vi.fn(), [asked('T1', { resolved: false, fix: true, messages })]);
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    await openChat(box);
    const chat = within(box).getByRole('region', { name: /only you see this/ });
    expect(within(chat).getByRole('status')).toHaveAccessibleName('Waiting for Claude to answer.');
  });

  it('shows a direct answer on a new thread when Gemini confirms the request later', async () => {
    const messages = asked('T1').messages;
    messages[1] = { ...messages[1]!, id: 4 };
    messages[2] = { ...messages[2]!, requestId: 4, authorName: 'Gemini' };
    show(item(), {}, vi.fn(), [asked('T1', { resolved: false, fix: true, messages })]);
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    await openChat(box);
    const chat = within(box).getByRole('region', { name: /only you see this/ });
    expect(chat).toHaveTextContent('Yes, it is.');
    expect(within(chat).getByRole('status')).toHaveAccessibleName('Gemini works on it');
  });

  it('keeps waiting for a sent fix when a later follow-up was rejected', async () => {
    const messages = asked('T1').messages.slice(0, 2);
    messages.push({
      ...messages[1]!,
      id: 3,
      authorName: 'You (not sent)',
      body: 'Also check the retry.',
      privateReplyPending: false,
    });
    show(item(), {}, vi.fn(), [asked('T1', { resolved: false, fix: true, messages })]);
    await openConversation();
    const box = entry('src/export.ts lines 10-12');
    await openChat(box);
    const chat = within(box).getByRole('region', { name: /only you see this/ });
    expect(chat).toHaveTextContent('Also check the retry.');
    expect(within(chat).getByRole('status')).toHaveAccessibleName(
      'Waiting for the session to answer.',
    );
  });

  it('keeps follow-ups private during a fix', async () => {
    const user = userEvent.setup();
    const asks: unknown[] = [];
    show(
      item(),
      {
        'git.ask': (params) => {
          asks.push(params);
          return asked('T1', { fix: true });
        },
      },
      vi.fn(),
      [asked('T1', { fix: true, messages: asked('T1').messages.slice(0, 2) })],
    );
    await openConversation();
    await openChat(entry('src/export.ts lines 10-12'));
    const chat = within(entry('src/export.ts lines 10-12')).getByRole('region', {
      name: /^With the session/,
    });

    expect(within(chat).getByRole('status')).toHaveTextContent(
      'Waiting for the session to answer.',
    );
    expect(within(chat).queryByRole('button', { name: /Post to|Send to fix/ })).toBeNull();
    await user.type(
      within(chat).getByRole('textbox', { name: 'Message the session' }),
      'Also X.{Enter}',
    );
    await waitFor(() => expect(asks).toEqual([expect.objectContaining({ fix: false })]));
  });

  it('shows the note of auto-fix on merge conflicts in the Conflicts tab', async () => {
    const user = userEvent.setup();
    const conflict = asked(`conflict:github:acme/widgets#5`, {}, 'conflict');
    show(prItem(5, { pullRequest: pullRequestDetail({ mergeable: 'conflicting' }) }), {}, vi.fn(), [
      { ...conflict, messages: [note] },
    ]);
    await user.click(await screen.findByRole('tab', { name: 'Conflicts' }));
    expect(screen.getByRole('tabpanel')).toHaveTextContent(/Auto-fix sent this to Claude ·/);
    const chat = screen.getByRole('region', { name: /only you see this/ });
    expect(chat).not.toHaveTextContent('Auto-fix sent this');
  });

  it('opens a chat that the owner closed again when the session asks a new question', async () => {
    const user = userEvent.setup();
    installBridge();
    const chat = (question: string | null, waitingId: string | null) => (
      <SessionChat
        item={item()}
        sessionId="s1"
        entry={{ kind: 'thread', id: 'T1' }}
        thread={asked('T1')}
        question={question}
        waitingId={waitingId}
      />
    );
    const { rerender } = renderWithQueries(chat('Rename it?', 'C2'));
    await user.click(screen.getByRole('button', { name: 'Close chat' }));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    rerender(chat('Rename it?', 'C2'));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    rerender(chat('And the docs?', 'C3'));
    expect(screen.getByRole('textbox', { name: 'Message Claude' })).toBeInTheDocument();
  });

  it('opens a new question privately without hiding the other active composer', async () => {
    installBridge({ 'git.get': () => ({ items: [item()], hosts: [], threads: [] }) });
    const { client } = renderWithQueries(<GitView sessionId="s1" />);
    await openConversation();
    const user = userEvent.setup();
    const box = entry('src/export.ts lines 10-12');
    await openChat(box);
    await user.click(within(box).getByRole('tab', { name: /Public/ }));
    await user.type(within(box).getByRole('textbox'), 'Public draft');
    const other = entry('erin commented');
    await openChat(other);
    const active = within(other).getByRole('textbox');
    await user.type(active, 'Keep typing');
    await act(async () => {
      client.setQueryData<GitViewData>(keys.git('s1'), {
        items: [
          item({
            waiting: [
              {
                kind: 'thread',
                threadId: 'T1',
                id: 'C2',
                at: 31,
                author: erin,
                question: 'Proceed?',
                discussion: true,
              },
            ],
          }),
        ],
        hosts: [],
        threads: [],
      });
    });
    await waitFor(() =>
      expect(within(box).getByRole('tab', { name: /Private/ })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    );
    expect(active).toBeVisible();
    expect(active).toHaveFocus();
    expect(active).toHaveValue('Keep typing');
    await user.click(within(box).getByRole('tab', { name: /Public/ }));
    expect(within(box).getByRole('textbox')).toHaveValue('Public draft');
  });

  const discussionView = (question: string | null, id: string, chat: Thread): GitViewData => ({
    items: [
      item({
        waiting: [
          {
            kind: 'thread',
            threadId: 'T1',
            id,
            at: 30,
            author: erin,
            discussion: true,
            ...(question ? { question } : {}),
          },
        ],
      }),
    ],
    hosts: [],
    threads: [chat],
  });

  it('labels new private messages without interrupting a public draft', async () => {
    const user = userEvent.setup();
    const initial = asked('T1');
    installBridge({ 'git.get': () => discussionView(null, 'C2', initial) });
    const { client } = renderWithQueries(<GitView sessionId="s1" />);
    await openConversation();
    const box = within(entry('src/export.ts lines 10-12'));
    const publicTab = box.getByRole('tab', { name: /Public/ });
    const privateTab = box.getByRole('tab', { name: /Private/ });
    await user.click(publicTab);
    const draft = box.getByRole('textbox');
    await user.type(draft, 'Keep this draft');
    const refresh = (chat: Thread, question: string | null = null) =>
      act(async () => {
        client.setQueryData(keys.git('s1'), discussionView(question, 'C2', chat));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    await refresh(initial);
    expect(privateTab).not.toHaveTextContent('New');
    const reply = asked('T1', {
      messages: [...initial.messages, { ...initial.messages[2]!, id: 99, body: 'Next answer' }],
    });
    await refresh(reply);
    expect(privateTab).toHaveTextContent('New reply');
    expect(draft).toHaveFocus();
    await refresh(reply, 'Proceed?');
    expect(privateTab).toHaveTextContent('New question');
    expect(publicTab).toHaveAttribute('aria-selected', 'true');
    expect(draft).toHaveFocus();
    await user.click(publicTab);
    expect(privateTab).toHaveTextContent('New question');
    await user.keyboard('{ArrowLeft}');
    expect(privateTab).not.toHaveTextContent('New');
    expect(box.getByText('Proceed?')).toBeVisible();
    await user.click(publicTab);
    await refresh(reply, 'Proceed?');
    expect(privateTab).not.toHaveTextContent('New');
    expect(draft).toBeVisible();
    expect(draft).toHaveValue('Keep this draft');
  });

  it('reopens the collapsed row only for new replies, questions or waiting entries', async () => {
    const user = userEvent.setup();
    const initial = asked('T1');
    installBridge({ 'git.get': () => discussionView(null, 'C2', initial) });
    const { client } = renderWithQueries(<GitView sessionId="s1" />);
    await openConversation();
    const box = within(entry('src/export.ts lines 10-12'));
    const collapse = () => user.click(box.getByRole('button', { expanded: true }));
    const refresh = (data: GitViewData) =>
      act(async () => {
        client.setQueryData(keys.git('s1'), data);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    await collapse();
    await refresh(discussionView(null, 'C2', { ...initial, resolved: true }));
    expect(box.queryByRole('textbox')).toBeNull();
    const reply = asked('T1', {
      messages: [...initial.messages, { ...initial.messages[2]!, id: 99, body: 'Next answer' }],
    });
    await refresh(discussionView(null, 'C2', reply));
    expect(box.getByText('Next answer')).toBeVisible();
    await collapse();
    await refresh(discussionView('Proceed?', 'C2', reply));
    expect(box.getByText('Proceed?')).toBeVisible();
    await collapse();
    await refresh(discussionView('Proceed?', 'C3', reply));
    expect(box.getByRole('textbox')).toBeVisible();
  });

  it('reopens a collapsed discussion when a reply arrives', async () => {
    installBridge();
    const chat = (thread: Thread) => (
      <SessionChat
        item={item()}
        sessionId="s1"
        entry={{ kind: 'thread', id: 'T1' }}
        thread={thread}
        waitingId="C2"
        discussion
      />
    );
    const { rerender } = renderWithQueries(
      chat(asked('T1', { messages: asked('T1').messages.slice(0, 2) })),
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Close chat' }));
    const messages = asked('T1').messages;
    const report = { ...messages[2]!, body: 'Fixed.', at: 4, postedToHost: true };
    const before = [...messages.slice(0, 2), report];
    rerender(chat(asked('T1', { messages: before })));
    expect(screen.getByRole('textbox')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Close chat' }));
    rerender(chat(asked('T1', { messages: before })));
    expect(screen.queryByRole('textbox')).toBeNull();
    const recovered = { ...messages[2]!, id: 4, fromTranscript: true, privateReplyPending: false };
    rerender(chat(asked('T1', { messages: [...messages.slice(0, 2), recovered, report] })));
    expect(screen.getByRole('textbox')).toBeVisible();
    expect(screen.getByText(recovered.body)).toBeVisible();
  });

  it('keeps the conflict discussion available after the conflict is fixed', async () => {
    show(
      prItem(5, {
        waiting: [
          {
            kind: 'conflict',
            id: 'conflict',
            threadId: null,
            author: null,
            at: 1,
            discussion: true,
          },
        ],
      }),
    );
    await userEvent.setup().click(await screen.findByRole('tab', { name: 'Conflicts' }));
    expect(screen.getByRole('button', { name: 'Resolve discussion' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Send to fix' })).toBeNull();
  });

  it('keeps the report of a conflict fix in the Conflicts tab until the owner accepts it', async () => {
    const user = userEvent.setup();
    const reviewFix = vi.fn(() => null);
    show(
      prItem(5, { autoFixed: [{ id: 'conflict', threadId: null, at: 20 }] }),
      { 'git.reviewFix': reviewFix },
      vi.fn(),
      [asked('conflict:github:acme/widgets#5', {}, 'conflict')],
    );
    await user.click(await screen.findByRole('tab', { name: 'Conflicts' }));
    expect(screen.getByRole('region', { name: /^With / })).toHaveTextContent(
      asked('T1').messages.findLast((m) => m.author === 'agent')!.body,
    );
    await user.click(screen.getByRole('button', { name: 'Accept fix' }));
    expect(reviewFix).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'conflict', reopen: false }),
    );
  });

  it('says in the Conflicts tab whose turn it is, whatever the last message is', async () => {
    const [host, question, reply] = asked('T1').messages;
    const entry = {
      kind: 'conflict' as const,
      id: 'conflict',
      threadId: null,
      author: null,
      at: 1,
    };
    const chat = (agent: string | null, messages: Thread['messages']) => {
      const discussion = { ...entry, discussion: true };
      const waits = agent
        ? { withAgent: [{ ...discussion, agent }] }
        : { waiting: [discussion], withAgent: [] };
      return (
        <SessionChat
          item={prItem(5, waits)}
          sessionId="s1"
          entry={{ kind: 'conflict', id: 'conflict' }}
          thread={asked('conflict:github:acme/widgets#5', { messages }, 'conflict')}
          discussion
          withAgent={agent}
        />
      );
    };
    installBridge();
    const { rerender } = renderWithQueries(chat(null, [host!, question!]));
    expect(screen.getByRole('region')).toHaveTextContent('Waits for you');
    expect(screen.getByRole('region')).not.toHaveTextContent('works on it');
    expect(screen.getByRole('region')).not.toHaveTextContent(/Waiting for .* to answer/);
    rerender(chat('codex', [host!, question!]));
    expect(screen.getByRole('region')).toHaveTextContent('Waiting for Codex to answer.');
    rerender(chat('codex', [host!, question!, reply!]));
    expect(screen.getByRole('region')).toHaveTextContent('Codex works on it');
    expect(screen.getByRole('region')).not.toHaveTextContent('Waits for you');
  });

  it('names the agent that works on the conflicts, not the one that replied last', async () => {
    const thread = asked('conflict:github:acme/widgets#5', { fix: true }, 'conflict');
    const entry = {
      kind: 'conflict' as const,
      id: 'conflict',
      threadId: null,
      author: null,
      at: 1,
    };
    show(prItem(5, { withAgent: [{ ...entry, discussion: true, agent: 'codex' }] }), {}, vi.fn(), [
      thread,
    ]);
    await userEvent.setup().click(await screen.findByRole('tab', { name: 'Conflicts' }));
    expect(screen.getByRole('region', { name: /^With / })).toHaveTextContent('Codex works on it');
  });

  it('opens the chat of a comment that waits again after the owner closed it and read it', async () => {
    const user = userEvent.setup();
    installBridge();
    const chat = (waitingId: string | null) => (
      <SessionChat
        item={item()}
        sessionId="s1"
        entry={{ kind: 'comment', id: 'IC_1' }}
        thread={asked('IC_1', {}, 'comment')}
        waitingId={waitingId}
      />
    );
    const { rerender } = renderWithQueries(chat('IC_1'));
    await user.click(screen.getByRole('button', { name: 'Close chat' }));
    rerender(chat(null));
    rerender(chat('IC_1'));
    expect(screen.getByRole('textbox', { name: 'Message Claude' })).toBeInTheDocument();
  });

  it('keeps a newer draft when a send ends after the owner closed and opened the chat', async () => {
    const user = userEvent.setup();
    let answer = () => {};
    installBridge({
      'git.ask': () =>
        new Promise((resolve) => {
          answer = () => resolve(asked('T1'));
        }),
    });
    renderWithQueries(
      <SessionChat
        item={item()}
        sessionId="s1"
        entry={{ kind: 'thread', id: 'T1' }}
        thread={asked('T1')}
        question="Rename it?"
        waitingId="C2"
      />,
    );
    const field = () => screen.getByRole('textbox', { name: 'Message Claude' });
    await user.type(field(), 'First{Enter}');
    await user.click(screen.getByRole('button', { name: 'Close chat' }));
    await user.click(screen.getByRole('button', { name: /^Open chat/ }));
    await user.clear(field());
    await user.type(field(), 'Second');
    await act(async () => answer());
    expect(field()).toHaveValue('Second');
  });

  it('shows the error of a Send to fix that fails after the owner closed the chat', async () => {
    const user = userEvent.setup();
    let fail = () => {};
    installBridge({
      'git.ask': () =>
        new Promise((_resolve, reject) => {
          fail = () => reject(new Error('The session is gone.'));
        }),
    });
    renderWithQueries(
      <SessionChat
        item={item()}
        sessionId="s1"
        entry={{ kind: 'thread', id: 'T1' }}
        thread={asked('T1')}
        waitingId="C2"
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Send to fix' }));
    await user.click(screen.getByRole('button', { name: 'Close chat' }));
    await act(async () => fail());
    expect(screen.getByText('The session is gone.')).toBeVisible();
  });

  it('says the session works on a fix while the fix runs after an answer', async () => {
    show(item(), {}, vi.fn(), [asked('T1', { fix: true })]);
    await openConversation();
    await openChat(entry('src/export.ts lines 10-12'));
    const chat = within(entry('src/export.ts lines 10-12')).getByRole('region', {
      name: /only you see this/,
    });
    expect(within(chat).getByRole('status', { name: 'Claude works on it' })).toBeVisible();
    expect(chat).not.toHaveTextContent('Nothing to answer');
  });

  describe('while the session asks the owner a question', () => {
    const question = 'Rename it in the public API too?';
    const waits = () =>
      item({
        waiting: [
          {
            kind: 'thread',
            id: 'C2',
            threadId: 'T1',
            author: erin,
            at: 30,
            askedAt: 35,
            question,
            discussion: true,
          },
        ],
      });
    const askedThread = () =>
      asked('T1', {
        messages: [
          ...asked('T1').messages.slice(0, 2),
          { ...asked('T1').messages[2]!, body: question },
        ],
      });

    it('labels the entry and keeps its chat open with the status of the question', async () => {
      show(waits(), {}, vi.fn(), [askedThread()]);
      await openConversation();
      const box = entry('src/export.ts lines 10-12');
      expect(within(box).getByRole('button', { expanded: true })).toHaveTextContent('Needs you');
      const chat = within(box).getByRole('region', { name: /only you see this/ });
      expect(chat).toHaveTextContent('Claude asks you');
      expect(chat).toHaveTextContent(/pushes changes and posts the fix report to GitHub/);
      expect(within(box).getByRole('tab', { name: /Private/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(within(chat).getByRole('textbox', { name: 'Message Claude' })).toBeInTheDocument();
    });

    it('keeps waiting for the private answer after a public fix report', async () => {
      const thread = askedThread();
      const messages = thread.messages.map((m) =>
        m.author === 'you' ? { ...m, privateReplyPending: true } : m,
      );
      show(waits(), {}, vi.fn(), [{ ...thread, resolved: true, fix: false, messages }]);
      await openConversation();
      const chat = within(entry('src/export.ts lines 10-12')).getByRole('region', {
        name: /only you see this/,
      });
      expect(within(chat).getByRole('status')).toHaveAccessibleName(
        'Waiting for Claude to answer.',
      );
      expect(chat).not.toHaveTextContent('Claude works on it');
    });

    it('marks the question in the chat as waiting, and offers no Mark as read', async () => {
      show(waits(), {}, vi.fn(), [askedThread()]);
      await openConversation();
      const box = entry('src/export.ts lines 10-12');
      const chat = within(box).getByRole('region', { name: /^With Claude/ });
      expect(within(chat).getByText('Waits for you')).toBeInTheDocument();
      expect(within(chat).getAllByText(question)).toHaveLength(1);
      expect(within(box).queryByRole('button', { name: 'Mark read in Sessionhub' })).toBeNull();
    });

    it('keeps Enter private and authorizes a fix only with Go ahead', async () => {
      const user = userEvent.setup();
      const asks: unknown[] = [];
      show(
        waits(),
        {
          'git.ask': (params) => {
            asks.push(params);
            return askedThread();
          },
        },
        vi.fn(),
        [askedThread()],
      );
      await openConversation();
      const chat = within(entry('src/export.ts lines 10-12')).getByRole('region', {
        name: /^With Claude/,
      });
      await user.type(within(chat).getByRole('textbox', { name: 'Message Claude' }), 'No.{Enter}');
      await user.click(within(chat).getByRole('button', { name: 'Go ahead' }));
      await waitFor(() => expect(asks).toHaveLength(2));
      expect(asks).toEqual([
        expect.objectContaining({
          entry: { kind: 'thread', id: 'T1' },
          body: 'No.',
          fix: false,
          askedAt: 35,
        }),
        expect.objectContaining({ body: 'Yes, go ahead as you propose.', fix: true, askedAt: 35 }),
      ]);
    });

    /** Asks the question until the owner answers it. `reply` then closes the discussion with a reply. */
    const showAnswerable = (agent = 'claude') => {
      let answered = false;
      let replied = false;
      installBridge({
        'git.resolveDiscussion': () => {
          replied = true;
          void client.invalidateQueries({ queryKey: keys.git('s1') });
          return null;
        },
        'git.get': () => ({
          items: [
            answered
              ? item({
                  withAgent: replied
                    ? []
                    : [
                        {
                          kind: 'thread',
                          id: 'C2',
                          threadId: 'T1',
                          author: erin,
                          at: 30,
                          discussion: true,
                          agent,
                        },
                      ],
                })
              : waits(),
          ],
          hosts: [],
          threads: [
            answered
              ? asked('T1', {
                  messages: [
                    ...askedThread().messages,
                    { ...asked('T1').messages[1]!, id: 99, body: 'Yes, there too.' },
                    ...(replied
                      ? [{ ...asked('T1').messages[2]!, id: 100, body: 'I will rename both.' }]
                      : []),
                  ],
                })
              : askedThread(),
          ],
        }),
        'git.ask': () => {
          answered = true;
          void client.invalidateQueries({ queryKey: keys.git('s1') });
          return askedThread();
        },
      });
      const { client } = renderWithQueries(<GitView sessionId="s1" />);
      const reply = () => {
        replied = true;
        return act(() => client.invalidateQueries({ queryKey: keys.git('s1') }));
      };
      return { reply };
    };
    const answer = (user: ReturnType<typeof userEvent.setup>) =>
      user.type(screen.getByRole('textbox', { name: 'Message Claude' }), 'Yes, there too.{Enter}');

    it('takes an answered entry out of Needs you, and says that it waits for the session', async () => {
      const user = userEvent.setup();
      showAnswerable();
      await openConversation();
      expect(screen.getByLabelText('1 wait for you')).toBeVisible();
      await answer(user);
      const box = entry('src/export.ts lines 10-12');
      expect(
        await within(box).findByRole('button', { expanded: true, name: /^Collapse/ }),
      ).toHaveTextContent('Waiting for Claude');
      expect(box).not.toHaveTextContent('Needs you');
      expect(screen.queryByLabelText(/wait for you/)).toBeNull();
      await user.click(within(box).getByRole('button', { expanded: true }));
      expect(headerOf(box)).toHaveTextContent('Waiting for Claude');
      expect(headerOf(box)).not.toHaveTextContent('Answer Claude');
      await user.click(filter('Needs you'));
      expect(screen.queryByRole('article', { name: 'src/export.ts lines 10-12' })).toBeNull();
    });

    it('names the agent that owes the answer, not the one that replied last', async () => {
      const user = userEvent.setup();
      showAnswerable('codex');
      await openConversation();
      await answer(user);
      expect(await screen.findByText('Waiting for Codex')).toBeVisible();
    });

    it('keeps the reply that closes the discussion in view until the owner changes the filter', async () => {
      const user = userEvent.setup();
      const { reply } = showAnswerable();
      await openConversation();
      await user.click(filter('Needs you'));
      await answer(user);
      await screen.findByText('Yes, there too.');
      await reply();
      expect(await screen.findByText('I will rename both.')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Resolve discussion' })).toBeNull();
      await user.click(filter('Needs you'));
      expect(screen.getByText('I will rename both.')).not.toBeVisible();
    });

    it('drops an answered entry from Needs you when the owner resolves the discussion', async () => {
      const user = userEvent.setup();
      showAnswerable();
      await openConversation();
      await user.click(filter('Needs you'));
      await answer(user);
      await screen.findByText('Yes, there too.');
      await user.click(screen.getByRole('button', { name: 'Resolve discussion' }));
      await waitFor(() =>
        expect(screen.queryByRole('article', { name: 'src/export.ts lines 10-12' })).toBeNull(),
      );
    });

    it.each(['All', 'Needs you'])(
      'keeps the entry and its open chat after the owner answers, with the filter %s',
      async (name) => {
        const user = userEvent.setup();
        showAnswerable();
        await openConversation();
        await user.click(filter(name));
        await user.type(
          screen.getByRole('textbox', { name: 'Message Claude' }),
          'Yes, there too.{Enter}',
        );
        await screen.findByText('Yes, there too.');
        const field = screen.getByRole('textbox', { name: 'Message Claude' });
        expect(field).toBeVisible();
        const chat = within(entry('src/export.ts lines 10-12')).getByRole('region', {
          name: /^With Claude/,
        });
        expect(within(chat).getByText('Yes, there too.')).toBeVisible();
        expect(within(chat).getByText(question)).toBeVisible();
      },
    );

    it('lets the owner resolve the discussion while the session works on an approved fix', async () => {
      const user = userEvent.setup();
      showAnswerable();
      await openConversation();
      await user.click(screen.getByRole('button', { name: 'Go ahead' }));
      await screen.findByText('Yes, there too.');
      expect(screen.getByRole('button', { name: 'Resolve discussion' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Mark read in Sessionhub' })).toBeNull();
    });

    it('resolves the discussion without sending an answer', async () => {
      const user = userEvent.setup();
      const reads: unknown[] = [];
      show(waits(), {
        'git.resolveDiscussion': (params) => {
          reads.push(params);
          return null;
        },
        'git.ask': () => {
          throw new Error('nothing goes to the session');
        },
      });
      await openConversation();
      await user.click(
        within(entry('src/export.ts lines 10-12')).getByRole('button', {
          name: 'Resolve discussion',
        }),
      );
      await waitFor(() =>
        expect(reads).toEqual([{ key: 'github:acme/widgets#5', ref: 'T1', askedAt: 35 }]),
      );
    });
  });

  it('sends merge conflicts to fix from the Conflicts tab, and keeps messages there private', async () => {
    const user = userEvent.setup();
    const asks: unknown[] = [];
    show(prItem(5, { pullRequest: pullRequestDetail({ mergeable: 'conflicting' }) }), {
      'git.ask': (params) => {
        asks.push(params);
        return asked(`conflict:github:acme/widgets#5`, {}, 'conflict');
      },
    });
    await user.click(await screen.findByRole('tab', { name: 'Conflicts' }));
    await user.click(screen.getByRole('button', { name: 'Send to fix' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Message the session about the conflicts' }),
      'Keep ours.{Enter}',
    );
    await waitFor(() => expect(asks).toHaveLength(2));
    expect(asks).toEqual([
      expect.objectContaining({ entry: { kind: 'conflict', id: 'conflict' }, body: '', fix: true }),
      expect.objectContaining({ body: 'Keep ours.', fix: false }),
    ]);
  });
});

describe('Conversation with the keyboard', () => {
  const move = (step: Move) => {
    let claimed = false;
    act(() => {
      claimed = claimMove(document.activeElement!, step);
    });
    return claimed;
  };

  it('walks the filters, each entry and the Comment box with Shift Down and Shift Up', async () => {
    show(item());
    await openConversation();
    act(() => filter('All').focus());
    expect(move('down')).toBe(true);
    expect(entry('carol requested changes')).toHaveFocus();
    expect(move('down')).toBe(true);
    expect(entry('src/export.ts lines 10-12')).toHaveFocus();
    expect(move('down')).toBe(true);
    expect(entry('erin commented')).toHaveFocus();
    expect(move('down')).toBe(true);
    expect(screen.getByRole('button', { name: 'Comment on GitHub' })).toHaveFocus();
    expect(move('up')).toBe(true);
    expect(entry('erin commented')).toHaveFocus();
  });

  it('leaves the filter as it is on Shift Right', async () => {
    show(item());
    await openConversation();
    const radios = within(screen.getByRole('radiogroup', { name: 'Show entries' })).getAllByRole(
      'radio',
    );
    const last = radios.at(-1)!;
    const user = userEvent.setup();
    await user.click(radios[0]!);
    act(() => radios[0]!.focus());
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(radios[0]).toHaveAttribute('aria-checked', 'true');
    expect(last).toHaveAttribute('aria-checked', 'false');
  });
});
