import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ReviewConcern, ReviewPoint, ReviewView as View } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { thread } from '../../test/changes.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { hostComment, reviewPullRequest, reviewView, sentReview } from '../../test/reviews.ts';
import { waitingIn } from './review.ts';
import { ReviewsView, type ReviewsPage } from './ReviewsView.tsx';

type Handlers = Parameters<typeof installBridge>[0];
const BODY = 'Nice work.\n\nCan we move the retry to the queue?';
const own = hostComment({
  id: 'IC_1',
  author: { login: 'owner', bot: false },
  body: 'Please add a test.',
});
const answer = hostComment({ id: 'IC_2', body: 'The queue has no delay today.' });
const point = (patch: Partial<ReviewPoint> = {}): ReviewPoint => ({
  id: 'P1',
  commentId: 'PRR_1',
  text: 'Move the retry to the queue.',
  quote: 'Can we move the retry to the queue?',
  by: 'agent',
  since: [
    { kind: 'comment', id: 'IC_2' },
    { kind: 'commit', oid: '3f9a2c1d'.repeat(5), subject: 'Add a queue', at: 0 },
  ],
  ...patch,
});
const concern = (patch: Partial<ReviewConcern> = {}): ReviewConcern => ({
  id: 'P1',
  kind: 'point',
  group: 'needs_you',
  note: 'dana wants to do it later.',
  ...patch,
});
const viewOf = (patch: Partial<View> = {}) =>
  reviewView({
    host: {
      viewer: 'owner',
      comments: [own, answer],
      reviews: [],
      sentReviews: [sentReview({ body: BODY })],
    },
    concerns: [concern()],
    points: [point()],
    unreadComments: [],
    ...patch,
  });

const show = (view: View, asked: ReviewsPage | null = null, handlers: Handlers = {}) => {
  const { request } = installBridge({
    'reviews.get': () => view,
    'reviews.markSeen': () => null,
    'reviews.reply': () => null,
    'reviews.settle': () => null,
    'reviews.editPoint': () => null,
    'reviews.markConcern': () => null,
    'threads.create': () => thread(),
    ...handlers,
  });
  const { client } = renderWithQueries(
    <ReviewsView
      sessionId="s1"
      agent="Claude"
      asked={asked}
      onOpenFile={vi.fn()}
      onWrite={() => {}}
    />,
  );
  return { client, request, user: userEvent.setup() };
};
const card = (name = 'Your concern: Move the retry to the queue.') =>
  screen.findByRole('article', { name });
const toggle = (article: HTMLElement) => article.querySelector<HTMLElement>('[aria-expanded]')!;
const opened = async (view = viewOf(), handlers: Handlers = {}) => {
  const all = show(view, null, handlers);
  const article = await card();
  await all.user.click(toggle(article));
  return { ...all, article, press: (name: string) => press(all.user, article, name) };
};
const press = (user: ReturnType<typeof userEvent.setup>, article: HTMLElement, name: string) =>
  user.click(within(article).getByRole('button', { name }));

describe('a concern from a comment on the whole pull request', () => {
  it('shows its sentence and where it is from, and counts beside the threads', async () => {
    show(viewOf());
    const article = await card();
    expect(article).toHaveTextContent('From your overall comment · commit 3f9a2c1');
    expect(article).toHaveTextContent('Needs you');
    expect(screen.getByRole('radio', { name: 'Needs you 1' })).toBeInTheDocument();
    expect(screen.queryByText(/Nice work/)).not.toBeInTheDocument();
  });

  it('opens the whole comment below the sentence', async () => {
    const { article, press: click } = await opened();
    expect(article).not.toHaveTextContent('Nice work.');
    await click('Show my whole comment');
    expect(article).toHaveTextContent('Nice work.');
    await click('Hide my comment');
    expect(article).not.toHaveTextContent('Nice work.');
  });

  it('shows the answer that went out in the text of a review', async () => {
    const reply = sentReview({ id: 'PRR_2', body: '[Claude Autoreview]\n\nThe delay is missing.' });
    const host = { viewer: 'owner', comments: [own, answer], reviews: [] };
    const { article } = await opened(
      viewOf({
        host: { ...host, sentReviews: [sentReview({ body: BODY }), reply] },
        points: [point({ since: [{ kind: 'comment', id: 'PRR_2' }] })],
      }),
    );
    const since = within(article).getByRole('list', { name: 'Since then' });
    expect(since).toHaveTextContent('[Claude Autoreview]');
    expect(since).toHaveTextContent('The delay is missing.');
  });

  it('lists what the author did since then, and undoes a wrong match', async () => {
    const { article, request, press: click } = await opened();
    const since = within(article).getByRole('list', { name: 'Since then' });
    expect(since).toHaveTextContent('The queue has no delay today.');
    expect(since).toHaveTextContent('3f9a2c1');
    expect(since).toHaveTextContent('Add a queue');
    await click('Not about this');
    expect(request).toHaveBeenCalledWith('reviews.editPoint', {
      sessionId: 's1',
      id: 'P1',
      action: 'unmatch',
      commentId: 'IC_2',
    });
  });

  it('marks a new comment about it, which the owner saw once the card is open', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const { request, user } = show(viewOf({ newComments: ['IC_2'] }));
    const article = await card();
    const seen = () => request.mock.calls.filter(([method]) => method === 'reviews.markSeen');
    expect(seen()).toEqual([]);
    await user.click(toggle(article));
    const since = within(article).getByRole('list', { name: 'Since then' });
    expect(since).toHaveTextContent('New');
    await waitFor(() =>
      expect(seen()).toEqual([['reviews.markSeen', { sessionId: 's1', ids: ['IC_2'] }]]),
    );
  });

  it('counts a new comment about it once, also when two concerns have it', async () => {
    const second = { id: 'P2', text: 'Say when it runs.' };
    const view = viewOf({
      concerns: [concern({ group: 'waiting' }), concern({ id: 'P2', group: 'settled' })],
      points: [point(), point(second)],
      newComments: ['IC_2'],
    });
    show(view);
    const tab = await screen.findByRole('tab', { name: /^Your concerns/ });
    expect(within(tab).getByRole('img', { name: '1 new comment' })).toHaveTextContent('1');
    expect(waitingIn(view)).toEqual({ count: 1, label: '1 new comment' });
  });

  it('answers with a comment that quotes the owner, and asks the agent in private', async () => {
    const {
      article,
      request,
      user,
      press: click,
    } = await opened(viewOf({ concerns: [concern({ suggestedReply: 'Later is fine.' })] }));
    await user.type(within(article).getByPlaceholderText(/^Ask Claude/), 'Is it hard?{Enter}');
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'threads.create',
        expect.objectContaining({ about: { kind: 'point', id: 'P1' }, body: 'Is it hard?' }),
      ),
    );
    await click('Post on GitHub');
    expect(request).toHaveBeenCalledWith('reviews.reply', {
      sessionId: 's1',
      target: { kind: 'point', id: 'P1' },
      body: 'Later is fine.',
    });
    await click('Edit first');
    expect(article).toHaveTextContent('goes out as a new comment that quotes you');
  });

  it('is settled by a reply that settles it', async () => {
    const { article, request, user, press: click } = await opened();
    await user.click(within(article).getByRole('tab', { name: 'GitHub · Public' }));
    await user.type(within(article).getByRole('textbox'), 'Later is fine.');
    await click('Reply and settle');
    expect(request).toHaveBeenCalledWith('reviews.reply', {
      sessionId: 's1',
      target: { kind: 'point', id: 'P1' },
      body: 'Later is fine.',
      settle: true,
    });
  });

  it('is settled, opened again and removed in sessionhub only', async () => {
    const { article, request, press: click } = await opened();
    await click('Settle');
    expect(request).toHaveBeenCalledWith('reviews.settle', {
      sessionId: 's1',
      id: 'P1',
      settled: true,
    });
    expect(within(article).queryByRole('button', { name: 'Reopen' })).not.toBeInTheDocument();
    await click('Not a concern');
    expect(request).toHaveBeenCalledWith('reviews.editPoint', {
      sessionId: 's1',
      id: 'P1',
      action: 'remove',
    });
  });

  it.each([
    ['Settle', 'waiting', 'settled', /Waiting for dana/],
    ['Reopen', 'settled', 'waiting', /Settled/],
  ] as const)('leaves the chosen group after %s', async (name, from, to, chosen) => {
    let now = viewOf({ concerns: [concern({ group: from })] });
    const { client, user } = show(now, null, {
      'reviews.get': () => now,
      'reviews.settle': () => {
        now = viewOf({ concerns: [concern({ group: to })] });
        return null;
      },
    });
    await user.click(await screen.findByRole('radio', { name: chosen }));
    const article = await card();
    await user.click(toggle(article));
    await press(user, article, name);
    await client.invalidateQueries();
    await waitFor(() => expect(article).not.toBeVisible());
  });

  it('opens again after it was settled', async () => {
    const { request, press: click } = await opened(
      viewOf({ concerns: [concern({ group: 'settled', settledBy: 'you' })] }),
    );
    await click('Reopen');
    expect(request).toHaveBeenCalledWith('reviews.settle', {
      sessionId: 's1',
      id: 'P1',
      settled: false,
    });
  });
});

describe('a sent review', () => {
  const page: ReviewsPage = { kind: 'sent', id: 'PRR_1' };
  const settled = concern({ group: 'waiting' });
  const review = () => screen.findByRole('article', { name: /^Changes requested/ });

  it('lists the points of its overall comment below it', async () => {
    show(viewOf({ concerns: [settled] }), page);
    const article = await review();
    const comment = within(article).getByRole('region', { name: 'Overall comment' });
    const list = within(article).getByRole('list', { name: 'Concerns of this review' });
    expect(comment.compareDocumentPosition(list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(list).toHaveTextContent('Move the retry to the queue.');
    expect(article).toHaveTextContent('1 concern, 0 settled');
  });

  it('opens its concern when that one needs the owner', async () => {
    show(viewOf(), page);
    expect(toggle(await card())).toHaveAttribute('aria-expanded', 'true');
  });

  it('becomes a concern as a whole when the agent found none in it', async () => {
    const { request, user } = show(viewOf({ concerns: [], points: [] }), page);
    await press(user, await review(), 'Mark as a concern');
    expect(request).toHaveBeenCalledWith('reviews.markConcern', {
      sessionId: 's1',
      commentId: 'PRR_1',
    });
  });

  it('says that the agent did not read it yet, and takes back "Not a concern"', async () => {
    const { request, user } = show(
      viewOf({ concerns: [], points: [point({ removed: true })], unreadComments: ['PRR_1'] }),
      page,
    );
    const article = await review();
    expect(article).toHaveTextContent('Claude did not look for concerns in this comment yet.');
    expect(article).toHaveTextContent('Not a concern: Move the retry to the queue.');
    await press(user, article, 'Undo');
    expect(request).toHaveBeenCalledWith('reviews.editPoint', {
      sessionId: 's1',
      id: 'P1',
      action: 'restore',
    });
  });

  it('has no concern to mark without a text, or with an older daemon', async () => {
    const { points: _, ...older } = viewOf({ concerns: [] });
    show(older, page);
    const article = await review();
    expect(within(article).queryByRole('button', { name: 'Mark as a concern' })).toBeNull();
  });
});

describe('the comments of everyone', () => {
  it('name the concern that they answer, with a link and a way to undo it', async () => {
    const { request, user } = show(viewOf(), { kind: 'others' });
    const article = await screen.findByRole('article', { name: 'Comment by dana' });
    await user.click(toggle(article));
    expect(article).toHaveTextContent('About your concern');
    await press(user, article, 'Not about this');
    expect(request).toHaveBeenCalledWith('reviews.editPoint', {
      sessionId: 's1',
      id: 'P1',
      action: 'unmatch',
      commentId: 'IC_2',
    });
    await press(user, article, 'Move the retry to the queue.');
    expect(screen.getByRole('tab', { name: /^Your concerns/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(toggle(await card())).toHaveAttribute('aria-expanded', 'true');
  });

  it('offer nothing to mark on a pull request of the owner', async () => {
    const pullRequest = reviewPullRequest({ author: 'owner', isOwn: true });
    const { user } = show(viewOf({ pullRequest, concerns: [], points: [] }), { kind: 'others' });
    const article = await screen.findByRole('article', { name: 'Comment by owner' });
    await user.click(toggle(article));
    expect(within(article).queryByRole('button', { name: 'Mark as a concern' })).toBeNull();
  });

  it('lets the owner undo a removed point on a sent review of their own pull request', async () => {
    const pullRequest = reviewPullRequest({ author: 'owner', isOwn: true });
    const removed = point({ id: 'P1', commentId: 'PRR_1', removed: true });
    const { request, user } = show(viewOf({ pullRequest, concerns: [], points: [removed] }), {
      kind: 'sent',
      id: 'PRR_1',
    });
    const article = await screen.findByRole('article', { name: /^Changes requested/ });
    expect(within(article).queryByRole('button', { name: 'Mark as a concern' })).toBeNull();
    await press(user, article, 'Undo');
    expect(request).toHaveBeenCalledWith('reviews.editPoint', {
      sessionId: 's1',
      id: 'P1',
      action: 'restore',
    });
  });

  it('offer to mark a comment of the owner', async () => {
    const { request, user } = show(viewOf(), { kind: 'others' });
    const article = await screen.findByRole('article', { name: 'Comment by owner' });
    await user.click(toggle(article));
    await press(user, article, 'Mark as a concern');
    expect(request).toHaveBeenCalledWith('reviews.markConcern', {
      sessionId: 's1',
      commentId: 'IC_1',
    });
    const other = screen.getByRole('article', { name: 'Comment by dana' });
    await user.click(toggle(other));
    expect(within(other).queryByRole('button', { name: 'Mark as a concern' })).toBeNull();
  });
});
