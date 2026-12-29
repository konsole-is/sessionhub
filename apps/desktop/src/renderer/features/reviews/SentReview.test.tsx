import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { HostReviewThread, ReviewView as View } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { concerns, hostComment, hostThread, reviewView, sentReview } from '../../test/reviews.ts';
import { ReviewsView } from './ReviewsView.tsx';

type Handlers = Parameters<typeof installBridge>[0];
const by = (login: string) => ({ login, bot: false });
const mine = (patch: Partial<HostReviewThread> = {}) =>
  hostThread({
    reviewId: 'PRR_1',
    originalLine: 3,
    comments: [hostComment({ id: 'c1', author: by('owner'), body: 'Add a limit.' })],
    ...patch,
  });
const host = (patch: Partial<NonNullable<View['host']>> = {}) => ({
  viewer: 'owner',
  comments: [],
  reviews: [],
  sentReviews: [sentReview()],
  ...patch,
});

const show = (view: View, handlers: Handlers = {}) => {
  const { request, openUrl } = installBridge({
    'reviews.get': () => view,
    'reviews.readCommitFile': () => ({ content: null, gone: true }),
    'reviews.reply': () => null,
    ...handlers,
  });
  const onOpenFile = vi.fn();
  const result = renderWithQueries(
    <ReviewsView sessionId="s1" agent="Claude" onOpenFile={onOpenFile} onWrite={() => {}} />,
  );
  return { ...result, request, openUrl, onOpenFile, user: userEvent.setup() };
};
const entry = (name: RegExp) => screen.findByRole('button', { name });
const tab = (name: RegExp) => screen.findByRole('tab', { name });
const openSent = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(await tab(/^Reviews you sent/));

describe('a sent review', () => {
  it('lists the newest first, with its verdict and what became of its concerns', async () => {
    const { user } = show(
      reviewView({
        host: host({ sentReviews: [sentReview(), sentReview({ id: 'PRR_2', state: 'approved' })] }),
        ...concerns(
          [mine({ id: 'T1', resolved: true }), 'settled'],
          [mine({ id: 'T2' }), 'waiting'],
        ),
      }),
    );
    await openSent(user);
    const [newest, oldest] = screen.getAllByRole('article');
    expect(newest).toHaveTextContent('Approved');
    expect(oldest).toHaveTextContent(/Changes requested.*2 concerns, 1 settled/);
  });

  it('opens to its overall comment and only its own concerns, which open in place', async () => {
    const { user } = show(
      reviewView({
        host: host(),
        ...concerns(
          [mine({ id: 'T1' }), 'waiting'],
          [mine({ id: 'T2', reviewId: 'PRR_9' }), 'waiting'],
        ),
      }),
    );
    await openSent(user);
    const card = screen.getByRole('article');
    await user.click(within(card).getByRole('button'));
    expect(within(card).getByText('The loop has no limit.')).toBeVisible();
    const list = within(within(card).getByRole('list', { name: 'Concerns of this review' }));
    expect(list.getAllByRole('listitem')).toHaveLength(1);
    await user.click(list.getByRole('button'));
    expect(list.getByRole('textbox', { name: 'Ask Claude about this' })).toBeVisible();
  });

  it('shows a review without a text or a comment', async () => {
    const { user } = show(
      reviewView({ host: host({ sentReviews: [sentReview({ state: 'approved', body: '' })] }) }),
    );
    await openSent(user);
    await user.click(await entry(/Approved/));
    expect(screen.getByText('This review has no overall comment.')).toBeVisible();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('opens the shown review on GitHub, not another one', async () => {
    const url = 'https://github.com/acme/widgets-api/pull/412#pullrequestreview-';
    const { user, openUrl } = show(
      reviewView({
        host: host({
          sentReviews: [
            sentReview({ url: `${url}1` }),
            sentReview({ id: 'PRR_2', state: 'approved', body: '', url: `${url}2` }),
          ],
        }),
      }),
    );
    await openSent(user);
    await user.click(await entry(/Changes requested/));
    const approved = screen.getByRole('article', { name: /^Approved/ });
    await user.click(within(approved).getByRole('button'));
    await user.click(within(approved).getByRole('button', { name: /Open on GitHub/ }));
    expect(openUrl.mock.calls).toEqual([[`${url}2`]]);
  });

  it('says why GitHub did not open', async () => {
    const { user, openUrl } = show(
      reviewView({ host: host({ sentReviews: [sentReview({ url: 'https://github.com/r' })] }) }),
    );
    openUrl.mockRejectedValueOnce(new Error('Cannot start the browser.'));
    await openSent(user);
    await user.click(await entry(/Changes requested/));
    await user.click(screen.getByRole('button', { name: /Open on GitHub/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot start the browser.');
  });

  it('has no button for GitHub when older data has no link to the review', async () => {
    const { user } = show(reviewView({ host: host() }));
    await openSent(user);
    await user.click(await entry(/Changes requested/));
    expect(screen.getByText('The loop has no limit.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Open on GitHub/ })).not.toBeInTheDocument();
  });
});

it('says to restart a daemon that cannot answer', async () => {
  const { host: _, ...older } = reviewView({ hostThreads: [hostThread()] });
  const { user } = show(older);
  await user.click(await tab(/^Everyone else/));
  expect(screen.getByText(/does not read the comments on the pull request/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: /lee/ }));
  expect(screen.getByText(/cannot answer from here/)).toBeVisible();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
});

describe('Everyone else', () => {
  const view = reviewView({
    host: host({
      comments: [hostComment({ createdAt: 3 })],
      reviews: [
        sentReview({
          id: 'R_9',
          author: by('lee'),
          state: 'approved',
          body: 'Fine by me.',
          submittedAt: 1,
        }),
      ],
    }),
    concerns: [{ id: 'PRRT_1', kind: 'thread', group: 'waiting' }],
    hostThreads: [
      mine(),
      hostThread({
        id: 'T_9',
        reviewId: 'R_9',
        line: null,
        originalLine: 51,
        comments: [hostComment({ id: 'c9', author: by('lee'), body: 'Too long.', createdAt: 2 })],
      }),
    ],
  });

  it('holds everything outside the reviews and the concerns of the owner, oldest first', async () => {
    const { user, onOpenFile } = show(view);
    await user.click(await tab(/^Everyone else/));
    const texts = [/Fine by me/, /Too long/, /I will split this up/].map((text) =>
      screen.getByText(text),
    );
    for (const [index, text] of texts.slice(1).entries())
      expect(texts[index]!.compareDocumentPosition(text)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByText('Add a limit.')).not.toBeVisible();
    const line = screen.getByRole('button', { name: /lee.*on retry.go, line 51/ });
    expect(line).toHaveAttribute('aria-expanded', 'false');
    await user.click(line);
    await user.click(screen.getByRole('button', { name: 'Open in Changes' }));
    expect(onOpenFile).toHaveBeenCalledWith('retry.go');
  });

  it('answers a comment, and writes a new one on the pull request', async () => {
    const { user, request } = show(view);
    await user.click(await tab(/^Everyone else/));
    const card = screen.getByRole('article', { name: 'Comment by dana' });
    await user.click(within(card).getByRole('button'));
    await user.click(within(card).getByRole('tab', { name: 'GitHub · Public' }));
    await user.type(within(card).getByRole('textbox', { name: 'Reply on GitHub' }), 'Good.{Enter}');
    await user.type(
      screen.getByRole('textbox', { name: 'Comment on the pull request' }),
      'Done.{Enter}',
    );
    const targets = request.mock.calls
      .filter(([method]) => method === 'reviews.reply')
      .map(([, params]) => params);
    expect(targets).toEqual([
      { sessionId: 's1', target: { kind: 'comment', commentId: 'IC_1' }, body: 'Good.' },
      { sessionId: 's1', target: { kind: 'pullRequest' }, body: 'Done.' },
    ]);
  });

  it.each([
    ['Reply on GitHub', true],
    ['Comment on the pull request', true],
    ['Ask Claude about this', false],
  ])('tells the daemon of a text in "%s" until it is posted: %s', async (name, isTold) => {
    const sent = Promise.withResolvers<null>();
    const { user, request } = show(view, {
      'reviews.setWriting': () => null,
      'reviews.reply': () => sent.promise,
      'threads.create': () => sent.promise as never,
    });
    const told = () =>
      request.mock.calls.flatMap(([method, params]) =>
        method === 'reviews.setWriting' ? (params as { writing: boolean }).writing : [],
      );
    await user.click(await tab(/^Everyone else/));
    const card = screen.getByRole('article', { name: 'Comment by dana' });
    await user.click(within(card).getByRole('button'));
    if (name === 'Reply on GitHub')
      await user.click(within(card).getByRole('tab', { name: 'GitHub · Public' }));
    const field = screen.getAllByRole('textbox', { name })[0]!;
    await user.type(field, 'Done.{Enter}');
    expect(told()).toEqual(isTold ? [true] : []);
    await act(async () => sent.resolve(null));
    expect(field).toHaveValue('');
    expect(told()).toEqual(isTold ? [true, false] : []);
  });
});
