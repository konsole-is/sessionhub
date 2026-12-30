import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type {
  HostReviewThread,
  Message,
  ReviewConcern,
  ReviewView as View,
} from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { thread } from '../../test/changes.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { concerns, hostComment, hostThread, reviewView, sentReview } from '../../test/reviews.ts';
import { ReviewsView } from './ReviewsView.tsx';

type Handlers = Parameters<typeof installBridge>[0];
const by = (login: string) => ({ login, bot: false });
const mine = (id: string, body: string, patch: Partial<HostReviewThread> = {}) =>
  hostThread({
    id,
    reviewId: 'PRR_1',
    originalLine: 20,
    comments: [hostComment({ id: `${id}-1`, author: by('owner'), body })],
    ...patch,
  });
const answered = (id: string, body: string, patch: Partial<HostReviewThread> = {}) =>
  mine(id, body, {
    comments: [
      ...mine(id, body).comments,
      hostComment({ id: `${id}-2`, body: 'Done in the last push.' }),
    ],
    ...patch,
  });
const host = { viewer: 'owner', comments: [], reviews: [], sentReviews: [sentReview()] };
const file = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n';

const show = (view: View, handlers: Handlers = {}) => {
  let now = view;
  const { request } = installBridge({
    'reviews.get': () => now,
    'reviews.readCommitFile': () => ({ content: file, gone: false }),
    'reviews.markSeen': () => null,
    'reviews.reply': () => null,
    'reviews.resolveThread': () => null,
    'reviews.settle': () => null,
    'threads.create': () => thread(),
    ...handlers,
  });
  const onOpenFile = vi.fn();
  const result = renderWithQueries(
    <ReviewsView sessionId="s1" agent="Claude" onOpenFile={onOpenFile} onWrite={() => {}} />,
  );
  const change = async (next: View) => {
    now = next;
    await result.client.invalidateQueries();
  };
  return { ...result, request, onOpenFile, change, user: userEvent.setup() };
};
const row = (name: RegExp) => screen.findByRole('article', { name });
const toggle = (article: HTMLElement) => article.querySelector<HTMLElement>('[aria-expanded]')!;
const texts = () => screen.getAllByRole('article').map((article) => toggle(article).textContent);
const say = (id: number, author: 'you' | 'agent', body: string): Message => ({
  id,
  threadId: 9,
  author,
  authorName: author,
  body,
  at: id,
  postedToHost: false,
  fromTranscript: false,
});

describe('the list of concerns', () => {
  const three = reviewView({
    host,
    ...concerns(
      [mine('T1', 'Name the constant.', { line: 4 }), 'waiting'],
      [mine('T2', 'Log it.', { line: 5, resolved: true, resolvedBy: 'owner' }), 'settled'],
      [answered('T3', 'Add a limit.', { startLine: 5, line: 7 }), 'needs_you'],
    ),
  });

  it('opens first after a sent review, with the ones that need the owner on top', async () => {
    show(three);
    const tab = await screen.findByRole('tab', { name: 'Your concerns 1 concern needs you' });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    expect(texts()).toEqual([
      expect.stringMatching(/Add a limit.*retry.go · lines 5-7 · dana replied.*Needs you/),
      expect.stringMatching(/Name the constant.*line 4 · no reply yet/),
      expect.stringMatching(/Log it.*line 5 · resolved by you.*Settled/),
    ]);
  });

  it('counts each group, and shows only the chosen one', async () => {
    const { user } = show(three);
    const filters = within(await screen.findByRole('radiogroup', { name: 'Show concerns' }));
    expect(filters.getAllByRole('radio').map((radio) => radio.textContent)).toEqual([
      'All 3',
      'Needs you 1',
      'Waiting for dana 1',
      'Settled 1',
    ]);
    await user.click(filters.getByRole('radio', { name: /Waiting for dana/ }));
    expect(texts()).toEqual([expect.stringContaining('Name the constant.')]);
  });

  it('waits for nobody after the pull request ended', async () => {
    const { pullRequest } = three;
    show({ ...three, pullRequest: { ...pullRequest, state: 'merged' } });
    const filters = within(await screen.findByRole('radiogroup', { name: 'Show concerns' }));
    expect(filters.getByRole('radio', { name: /^Not settled/ })).toBeVisible();
    expect(screen.queryByText(/Waiting for/)).toBeNull();
  });

  it('shows the full text of a long comment', async () => {
    const long = 'If ten workers fail together, they all try again together. '.repeat(20).trim();
    show(reviewView({ host, ...concerns([mine('T1', long), 'waiting']) }));
    expect(await screen.findByText(long)).toBeVisible();
  });

  it('says so when no review went out, and when one has no concern', async () => {
    const { user, change } = show(reviewView({ concerns: [] }));
    await user.click(await screen.findByRole('tab', { name: 'Your concerns' }));
    expect(screen.getByText('You did not send a review yet.')).toBeVisible();
    await change(reviewView({ host, concerns: [] }));
    expect(await screen.findByText(/You raised no concern on this pull request/)).toBeVisible();
  });

  it('gives the reason of the agent also when no concern is left', async () => {
    const advice = { outcome: 'approve' as const, reason: 'Nothing is open.', at: 1 };
    show(reviewView({ host, concerns: [], advice }));
    const region = await screen.findByRole('region', { name: 'Ready to approve' });
    expect(region).toHaveTextContent('Nothing is open.');
    expect(screen.getByText(/You raised no concern on this/)).toBeVisible();
  });

  it('says to restart a daemon that does not list them, and shows the threads elsewhere', async () => {
    const { concerns: _, ...older } = reviewView({
      host,
      hostThreads: [mine('T1', 'Add a limit.')],
    });
    const { user } = show(older);
    expect(await screen.findByText(/does not list your concerns/)).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Everyone else' }));
    expect(screen.getByText('Add a limit.')).toBeVisible();
  });
});

describe('an open concern', () => {
  it('opens in place with its replies, and leads to its lines', async () => {
    const { user, onOpenFile } = show(
      reviewView({ host, ...concerns([answered('T1', 'Add a limit.'), 'needs_you']) }),
    );
    const article = await row(/Your comment on retry.go, line 20/);
    await user.click(toggle(article));
    expect(within(article).getByText('Done in the last push.')).toBeVisible();
    expect(article).toHaveTextContent('Unresolved on GitHub');
    expect(article.querySelector('table')).toBeNull();
    await user.click(within(article).getByRole('button', { name: 'Open in Changes' }));
    expect(onOpenFile).toHaveBeenCalledWith('retry.go', 20);
  });

  it('shows the code of the reviewed commit when Changes no longer has its lines', async () => {
    const lost = mine('T1', 'Add a limit.', { line: null, originalLine: 3, outdated: true });
    const { user, request } = show(reviewView({ host, ...concerns([lost, 'waiting']) }));
    const article = await row(/Your comment on retry.go, line 3/);
    await user.click(toggle(article));
    await waitFor(() =>
      expect(article.querySelector('tr[data-comment-kind]')).toHaveTextContent('3three'),
    );
    expect(request).toHaveBeenCalledWith('reviews.readCommitFile', {
      sessionId: 's1',
      path: 'retry.go',
      commit: 'c'.repeat(40),
    });
  });

  it.each([
    ['its commit is gone', {}, { content: null, gone: true }, /commit of this review is gone/],
    ['its file is not there', {}, { content: null, gone: false }, /does not have these lines/],
    ['its lines were removed', { oldSide: true }, { content: file, gone: false }, /removed/],
  ])('says why it has no code when %s', async (_, patch, answer, reason) => {
    const { user } = show(
      reviewView({
        host,
        ...concerns([mine('T1', 'Add a limit.', { line: null, ...patch }), 'waiting']),
      }),
      { 'reviews.readCommitFile': () => answer },
    );
    const article = await row(/Your comment/);
    await user.click(toggle(article));
    expect(await within(article).findByText(reason)).toBeVisible();
    expect(article.querySelector('table')).toBeNull();
  });

  it('keeps the text of each side, and tells of an answer behind the public side', async () => {
    const about = { kind: 'hostThread', id: 'T1' } as const;
    const view = reviewView({ host, ...concerns([mine('T1', 'Add a limit.'), 'waiting']) });
    const { user, request, change } = show(view);
    const article = await row(/Your comment/);
    const card = within(article);
    await user.click(toggle(article));
    await user.type(card.getByRole('textbox', { name: 'Ask Claude about this' }), 'Fixed?{Enter}');
    expect(request).toHaveBeenCalledWith(
      'threads.create',
      expect.objectContaining({ about, body: 'Fixed?' }),
    );
    await user.type(card.getByRole('textbox'), 'Half a question');
    await user.click(card.getByRole('tab', { name: 'GitHub · Public' }));
    const reply = card.getByRole('textbox', { name: 'Reply on GitHub' });
    await user.type(reply, 'Half a reply');
    await change({
      ...view,
      threads: [
        thread({ id: 9, about, messages: [say(1, 'you', 'Fixed?'), say(2, 'agent', 'Yes.')] }),
      ],
    });
    await user.click(await card.findByRole('tab', { name: /Claude · Private.*New reply/ }));
    expect(card.getByText('Yes.')).toBeVisible();
    expect(card.getByRole('textbox')).toHaveValue('Half a question');
    await user.click(toggle(article));
    expect(card.queryByRole('textbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Everyone else' }));
    await user.click(screen.getByRole('tab', { name: /^Your concerns/ }));
    await user.click(toggle(article));
    await user.click(card.getByRole('tab', { name: 'GitHub · Public' }));
    expect(reply).toHaveValue('Half a reply');
  });
});

describe('a decision on a concern', () => {
  const resolved = { resolved: true, resolvedBy: 'dana' };
  it.each([
    [
      'Resolve',
      'an open one',
      {},
      'needs_you',
      'resolveThread',
      { threadId: 'T1', resolved: true },
    ],
    [
      'Settle',
      'one that the author resolved',
      resolved,
      'needs_you',
      'settle',
      { id: 'T1', settled: true },
    ],
    [
      'Reopen',
      'one that the author resolved',
      resolved,
      'needs_you',
      'resolveThread',
      { threadId: 'T1', resolved: false },
    ],
    [
      'Reopen',
      'a settled and resolved one',
      resolved,
      'settled',
      'resolveThread',
      { threadId: 'T1', resolved: false },
    ],
    [
      'Reopen',
      'one settled only in sessionhub',
      {},
      'settled',
      'settle',
      { id: 'T1', settled: false },
    ],
  ] as const)('sends %s for %s', async (name, _, patch, group, method, params) => {
    const { user, request } = show(
      reviewView({ host, ...concerns([answered('T1', 'Add a limit.', patch), group]) }),
    );
    const article = await row(/Your comment/);
    await user.click(toggle(article));
    await user.click(within(article).getByRole('button', { name }));
    expect(request).toHaveBeenCalledWith(`reviews.${method}`, { sessionId: 's1', ...params });
  });

  it('offers no second way to settle a settled one', async () => {
    const { user } = show(
      reviewView({ host, ...concerns([answered('T1', 'Add a limit.', resolved), 'settled']) }),
    );
    const article = await row(/Your comment/);
    await user.click(toggle(article));
    expect(within(article).queryByRole('button', { name: /^(Settle|Resolve)$/ })).toBeNull();
  });

  it('says why GitHub refused it', async () => {
    const { user } = show(
      reviewView({ host, ...concerns([answered('T1', 'Add a limit.'), 'needs_you']) }),
      {
        'reviews.resolveThread': () => {
          throw new Error('GitHub is not reachable.');
        },
      },
    );
    const article = await row(/Your comment/);
    await user.click(toggle(article));
    await user.click(within(article).getByRole('button', { name: 'Resolve' }));
    expect(await within(article).findByRole('alert')).toHaveTextContent('GitHub is not reachable.');
  });

  it('keeps the texts in a row that a filter hides', async () => {
    const { user } = show(
      reviewView({ host, ...concerns([mine('T1', 'Add a limit.'), 'waiting']) }),
    );
    await user.click(toggle(await row(/Your comment/)));
    await user.type(screen.getByRole('textbox'), 'Half a question');
    await user.click(screen.getByRole('radio', { name: /Settled/ }));
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    expect(screen.getByText('No concern is in this group.')).toBeVisible();
    await user.click(screen.getByRole('radio', { name: /All/ }));
    expect(screen.getByRole('textbox')).toHaveValue('Half a question');
  });

  it('keeps the row open and in its place, until the owner chooses a filter', async () => {
    const first = answered('T1', 'Add a limit.');
    const second = answered('T2', 'Name the constant.', { line: 21 });
    const { user, change } = show(
      reviewView({ host, ...concerns([first, 'needs_you'], [second, 'needs_you']) }),
    );
    const needsYou = await screen.findByRole('radio', { name: /Needs you/ });
    await user.click(needsYou);
    const article = await row(/line 20/);
    await user.click(toggle(article));
    await user.click(within(article).getByRole('tab', { name: 'GitHub · Public' }));
    await user.type(within(article).getByRole('textbox'), 'Not yet.{Enter}');
    await change(reviewView({ host, ...concerns([first, 'waiting'], [second, 'needs_you']) }));
    await waitFor(() => expect(needsYou).toHaveTextContent('Needs you 1'));
    expect(within(article).getByText(/Waiting for dana/)).toBeVisible();
    expect(screen.getAllByRole('article')).toEqual([article, await row(/line 21/)]);
    await user.type(within(article).getByRole('textbox'), 'One more thing.{Enter}');
    expect(screen.getAllByRole('article')).toEqual([article, await row(/line 21/)]);
    await user.click(needsYou);
    expect(screen.getAllByRole('article')).toHaveLength(1);
  });

  const settledOnGitHub = answered('T1', 'Add a limit.', resolved);
  it.each([
    ['Settle', 'waiting', 'settled', /Waiting for dana/, settledOnGitHub],
    ['Reopen', 'settled', 'waiting', /Settled/, answered('T1', 'Add a limit.')],
  ] as const)(
    'moves the row out of the chosen group after %s, also when the owner replied before',
    async (name, from, to, chosen, first) => {
      const second = answered('T2', 'Name the constant.', { line: 21 });
      const { user, change } = show(
        reviewView({ host, ...concerns([first, from], [second, from]) }),
      );
      await user.click(await screen.findByRole('radio', { name: chosen }));
      const article = await row(/line 20/);
      await user.click(toggle(article));
      await user.click(within(article).getByRole('tab', { name: 'GitHub · Public' }));
      await user.type(within(article).getByRole('textbox'), 'I look at it.{Enter}');
      await user.click(within(article).getByRole('button', { name }));
      await change(reviewView({ host, ...concerns([first, to], [second, from]) }));
      await waitFor(() => expect(article).not.toBeVisible());
      expect(screen.getAllByRole('article')).toEqual([await row(/line 21/)]);
    },
  );

  it('moves the row out of the chosen group after a decision below its sent review', async () => {
    const first = answered('T1', 'Add a limit.');
    const { user, change } = show(reviewView({ host, ...concerns([first, 'needs_you']) }));
    await user.click(await screen.findByRole('radio', { name: /Needs you/ }));
    const article = await row(/Your comment/);
    await user.click(toggle(article));
    await user.click(within(article).getByRole('tab', { name: 'GitHub · Public' }));
    await user.type(within(article).getByRole('textbox'), 'Fine.{Enter}');
    await change(reviewView({ host, ...concerns([first, 'waiting']) }));
    await user.click(screen.getByRole('tab', { name: /^Reviews you sent/ }));
    await user.click(toggle(screen.getAllByRole('article')[0]!));
    await user.click(screen.getByRole('button', { name: 'Resolve' }));
    await change(reviewView({ host, ...concerns([first, 'settled']) }));
    await user.click(screen.getByRole('tab', { name: /^Your concerns/ }));
    await waitFor(() => expect(article).not.toBeVisible());
    expect(screen.getByText('No concern is in this group.')).toBeVisible();
  });

  it('moves the row out of the chosen group after a reply that settles it', async () => {
    const [first, second] = [
      answered('T1', 'Add a limit.'),
      answered('T2', 'Name the constant.', { line: 21 }),
    ];
    const { user, request, change } = show(
      reviewView({ host, ...concerns([first, 'needs_you'], [second, 'needs_you']) }),
    );
    await user.click(await screen.findByRole('radio', { name: /Needs you/ }));
    const article = await row(/line 20/);
    await user.click(toggle(article));
    await user.click(within(article).getByRole('tab', { name: 'GitHub · Public' }));
    await user.type(within(article).getByRole('textbox'), 'Fine for me.');
    await user.click(within(article).getByRole('button', { name: 'Reply and settle' }));
    expect(request).toHaveBeenCalledWith('reviews.reply', {
      sessionId: 's1',
      target: { kind: 'thread', threadId: 'T1' },
      body: 'Fine for me.',
      settle: true,
    });
    await change(reviewView({ host, ...concerns([first, 'settled'], [second, 'needs_you']) }));
    await waitFor(() => expect(article).not.toBeVisible());
    expect(screen.getAllByRole('article')).toEqual([await row(/line 21/)]);
  });

  it.each([
    ['a settled concern', 'settled', {}],
    ['a daemon that cannot settle with a reply', 'needs_you', { settlesReplies: undefined }],
  ] as const)('offers no reply that settles for %s', async (_, group, patch) => {
    const { user } = show(
      reviewView({ host, ...concerns([answered('T1', 'Add a limit.'), group]), ...patch }),
    );
    const article = await row(/Your comment/);
    await user.click(toggle(article));
    await user.click(within(article).getByRole('tab', { name: 'GitHub · Public' }));
    expect(within(article).getByRole('button', { name: 'Post' })).toBeVisible();
    expect(
      within(article).queryByRole('button', { name: 'Reply and settle' }),
    ).not.toBeInTheDocument();
  });

  it('keeps the row and the error in the chosen group when the decision fails', async () => {
    const first = answered('T1', 'Add a limit.');
    const { user, change } = show(reviewView({ host, ...concerns([first, 'needs_you']) }), {
      'reviews.resolveThread': () => {
        throw new Error('GitHub is not reachable.');
      },
    });
    await user.click(await screen.findByRole('radio', { name: /Needs you/ }));
    const article = await row(/Your comment/);
    await user.click(toggle(article));
    await user.click(within(article).getByRole('tab', { name: 'GitHub · Public' }));
    await user.type(within(article).getByRole('textbox'), 'Not yet.{Enter}');
    await change(reviewView({ host, ...concerns([first, 'waiting']) }));
    expect(await within(article).findByText(/Waiting for dana/)).toBeVisible();
    await user.click(within(article).getByRole('button', { name: 'Resolve' }));
    expect(await within(article).findByRole('alert')).toBeVisible();
  });
});

describe('what the agent found', () => {
  const found = (patch: Partial<ReviewConcern>, view: Partial<View> = {}) => {
    const base = reviewView({
      host,
      ...concerns([answered('T1', 'Add a limit.'), 'needs_you']),
      ...view,
    });
    return { ...base, concerns: [{ ...base.concerns![0]!, ...patch }] };
  };
  const reply = 'Can you keep the limit in the configuration?';
  const open = async (view: View, handlers: Handlers = {}) => {
    const shown = show(view, handlers);
    const article = await row(/Your comment/);
    await shown.user.click(toggle(article));
    return { ...shown, article, inside: within(article) };
  };

  it('shows in the private chat, between the messages by its time, with the place of the fix', async () => {
    const chat = thread({
      about: { kind: 'hostThread', id: 'T1' },
      messages: [say(1, 'you', 'Is it fixed?'), say(3, 'agent', 'Yes, all of it.')],
    });
    const fix = { commit: '3f9a2c1d5e6b', path: 'retry.go', fromLine: 5, line: 7 };
    const { inside } = await open(
      found({ note: 'Retries stop after 5 attempts.', assessedAt: 2, fix }, { threads: [chat] }),
    );
    const messages = inside
      .getAllByRole('listitem')
      .filter((item) => item.dataset.author)
      .map((item) => item.textContent);
    expect(messages).toEqual([
      expect.stringContaining('Is it fixed?'),
      expect.stringMatching(
        /Claude.*Retries stop after 5 attempts\.\s*Fix: commit 3f9a2c1 · retry.go · lines 5-7/,
      ),
      expect.stringContaining('Yes, all of it.'),
    ]);
  });

  it('says on the row and in the chat that the agent is checking', async () => {
    const { article, inside } = await open(found({ checking: true }));
    expect(toggle(article)).toHaveTextContent('dana replied · Claude is checking');
    expect(inside.getByRole('status', { name: 'Claude is checking what changed' })).toBeVisible();
  });

  it.each([
    [1, '1 decision for you waits until dana is done.'],
    [2, '2 decisions for you wait until dana is done.'],
  ])('says that %i of its questions wait until the author is done', async (count, text) => {
    const at = (id: string, line: number) => mine(id, 'Add a limit.', { line, originalLine: line });
    const { concerns: all, hostThreads } = concerns(
      [at('T1', 20), 'waiting'],
      [at('T2', 21), 'waiting'],
    );
    const held = all!.map((each, index) =>
      index < count ? { ...each, note: 'The fix differs.', held: true as const } : each,
    );
    show(reviewView({ host, hostThreads, concerns: held }));
    expect(await screen.findByText(text)).toBeVisible();
    const rows = screen.getAllByRole('article').map((article) => article.textContent);
    expect(rows.filter((row) => row.includes('you decide once dana is done'))).toHaveLength(count);
  });

  it('says nothing about held questions when there are none', async () => {
    show(reviewView({ host, ...concerns([mine('T1', 'Add a limit.'), 'waiting']) }));
    await row(/Your comment/);
    expect(screen.queryByText(/until dana is done/)).not.toBeInTheDocument();
  });

  it('posts the suggested reply as it is, only on the click of the owner', async () => {
    const { user, request, inside } = await open(found({ suggestedReply: reply }));
    const box = within(inside.getByRole('region', { name: 'Suggested reply to dana, not sent' }));
    expect(box.getByText(reply)).toBeVisible();
    expect(request).not.toHaveBeenCalledWith('reviews.reply', expect.anything());
    await user.click(box.getByRole('button', { name: 'Post on GitHub' }));
    expect(request).toHaveBeenCalledWith('reviews.reply', {
      sessionId: 's1',
      target: { kind: 'thread', threadId: 'T1' },
      body: reply,
    });
  });

  it('says why GitHub refused the suggested reply, and keeps it', async () => {
    const { user, inside } = await open(found({ suggestedReply: reply }), {
      'reviews.reply': () => {
        throw new Error('GitHub is not reachable.');
      },
    });
    await user.click(inside.getByRole('button', { name: 'Post on GitHub' }));
    expect(await inside.findByRole('alert')).toHaveTextContent('GitHub is not reachable.');
    expect(inside.getByText(reply)).toBeVisible();
  });

  it('puts the suggested reply in the public field to edit, after what the owner wrote there', async () => {
    const { user, inside } = await open(found({ suggestedReply: reply }));
    await user.click(inside.getByRole('tab', { name: 'GitHub · Public' }));
    await user.type(inside.getByRole('textbox'), 'Thanks.');
    await user.click(inside.getByRole('tab', { name: /Claude/ }));
    await user.click(inside.getByRole('button', { name: 'Edit first' }));
    expect(inside.getByRole('textbox', { name: 'Reply on GitHub' })).toHaveValue(
      `Thanks.\n\n${reply}`,
    );
  });

  it('clears the public field after the owner posts the suggested reply from there', async () => {
    const { user, request, inside } = await open(found({ suggestedReply: reply }));
    await user.click(inside.getByRole('button', { name: 'Edit first' }));
    await user.click(inside.getByRole('button', { name: 'Post' }));
    expect(request).toHaveBeenCalledWith('reviews.reply', expect.objectContaining({ body: reply }));
    await waitFor(() =>
      expect(inside.getByRole('textbox', { name: 'Reply on GitHub' })).toHaveValue(''),
    );
  });

  it.each([
    ['approve', 'Ready to approve'],
    ['review_again', 'Review again'],
    ['ask_owner', 'Your decision'],
  ] as const)('gives the reason of the outcome %s above the list', async (outcome, name) => {
    show(found({}, { advice: { outcome, reason: 'The retry is new.', at: 1 } }));
    expect(await screen.findByRole('region', { name })).toHaveTextContent('The retry is new.');
  });
});
