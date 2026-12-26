import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { HostReviewThread, Message, ReviewView as View } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { thread } from '../../test/changes.ts';
import { renderWithQueries } from '../../test/render.tsx';
import {
  hostComment,
  hostThread,
  reviewComment,
  reviewView,
  sentReview,
} from '../../test/reviews.ts';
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
const file = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n';

const show = (view: View, handlers: Handlers = {}) => {
  let now = view;
  const { request, openUrl } = installBridge({
    'reviews.get': () => now,
    'reviews.readCommitFile': () => ({ content: file, gone: false }),
    'reviews.reply': () => null,
    'threads.create': () => thread(),
    ...handlers,
  });
  const onOpenFile = vi.fn();
  const result = renderWithQueries(
    <ReviewsView sessionId="s1" agent="Claude" onOpenFile={onOpenFile} />,
  );
  const change = async (next: View) => {
    now = next;
    await result.client.invalidateQueries();
  };
  return { ...result, request, openUrl, onOpenFile, change, user: userEvent.setup() };
};
const entry = (name: RegExp) => screen.findByRole('button', { name });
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

describe('a sent review', () => {
  it('lists the newest first, with its verdict and what became of its comments', async () => {
    show(
      reviewView({
        host: host({ sentReviews: [sentReview(), sentReview({ id: 'PRR_2', state: 'approved' })] }),
        hostThreads: [mine({ id: 'T1', resolved: true }), mine({ id: 'T2' })],
      }),
    );
    expect(await entry(/^New review/)).toHaveAttribute('aria-current', 'true');
    const [, newest, oldest] = within(
      screen.getByRole('navigation', { name: 'Reviews' }),
    ).getAllByRole('button');
    expect(newest).toHaveTextContent('Approved');
    expect(oldest).toHaveTextContent(/Changes requested.*2 comments, 1 resolved/);
  });

  it('shows each comment under the code of its commit, with its state and its answers', async () => {
    const answer = hostComment({ id: 'c2', author: by('dana'), body: 'Done in the last push.' });
    const { user, request, onOpenFile } = show(
      reviewView({
        host: host(),
        hostThreads: [
          mine({ id: 'T1', comments: [...mine().comments, answer] }),
          mine({ id: 'T2', originalLine: 6, line: null, outdated: true }),
          mine({ id: 'T3', originalLine: 7, resolved: true }),
          mine({ id: 'other', reviewId: 'R_9' }),
        ],
      }),
    );
    await user.click(await entry(/^Changes requested/));
    expect(screen.getByText('The loop has no limit.')).toBeVisible();
    const cards = screen.getAllByRole('article');
    expect(cards).toHaveLength(3);
    expect(cards[0]).toHaveTextContent('Answered');
    expect(cards[0]).toHaveTextContent('Done in the last push.');
    expect(cards[1]).toHaveTextContent(/No reply yet.*Outdated/);
    expect(cards[2]).toHaveTextContent('Resolved');
    expect(request).toHaveBeenCalledWith('reviews.readCommitFile', {
      sessionId: 's1',
      path: 'retry.go',
      commit: 'c'.repeat(40),
    });
    await waitFor(() =>
      expect(cards[0]!.querySelectorAll('tr[data-comment-kind]')).toHaveLength(1),
    );
    expect(cards[0]!.querySelector('tr[data-comment-kind]')).toHaveTextContent('3three');
    await user.click(within(cards[1]!).getByRole('button', { name: 'Open in Changes' }));
    expect(onOpenFile).toHaveBeenCalledWith('retry.go');
    await user.click(within(cards[0]!).getByRole('button', { name: 'Open in Changes' }));
    expect(onOpenFile).toHaveBeenCalledWith('retry.go', 20);
  });

  it.each([
    ['its commit is gone', {}, { content: null, gone: true }, /commit of this review is gone/],
    ['its file is not there', {}, { content: null, gone: false }, /does not have these lines/],
    ['its lines were removed', { oldSide: true }, { content: file, gone: false }, /removed/],
  ])('says why it has no code when %s', async (_, patch, answer, reason) => {
    const { user } = show(reviewView({ host: host(), hostThreads: [mine(patch)] }), {
      'reviews.readCommitFile': () => answer,
    });
    await user.click(await entry(/^Changes requested/));
    const card = await screen.findByRole('article');
    expect(await within(card).findByText(reason)).toBeVisible();
    expect(within(card).getByText('Add a limit.')).toBeVisible();
    expect(card.querySelector('table')).toBeNull();
  });

  it('shows a review without a text or a comment', async () => {
    const { user } = show(
      reviewView({ host: host({ sentReviews: [sentReview({ state: 'approved', body: '' })] }) }),
    );
    await user.click(await entry(/^Approved/));
    expect(screen.getByText('This review has no overall comment.')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Line comments' })).not.toBeInTheDocument();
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
    await user.click(await entry(/^Changes requested/));
    await user.click(await entry(/^Approved/));
    await user.click(screen.getByRole('button', { name: 'Open on GitHub' }));
    expect(openUrl.mock.calls).toEqual([[`${url}2`]]);
  });

  it('says why GitHub did not open', async () => {
    const { user, openUrl } = show(
      reviewView({ host: host({ sentReviews: [sentReview({ url: 'https://github.com/r' })] }) }),
    );
    openUrl.mockRejectedValueOnce(new Error('Cannot start the browser.'));
    await user.click(await entry(/^Changes requested/));
    await user.click(screen.getByRole('button', { name: 'Open on GitHub' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot start the browser.');
  });

  it('has no button for GitHub when older data has no link to the review', async () => {
    const { user } = show(reviewView({ host: host() }));
    await user.click(await entry(/^Changes requested/));
    expect(screen.getByText('The loop has no limit.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open on GitHub' })).not.toBeInTheDocument();
  });
});

describe('Reply or discuss', () => {
  it('opens private, keeps the text of each side, and tells of an answer behind the public side', async () => {
    const about = { kind: 'hostThread', id: 'PRRT_1' } as const;
    const view = reviewView({ host: host(), hostThreads: [mine()] });
    const { user, request, change } = show(view);
    await user.click(await entry(/^Changes requested/));
    const card = screen.getByRole('article');
    await user.click(within(card).getByRole('button', { name: 'Reply or discuss' }));
    await user.type(
      within(card).getByRole('textbox', { name: 'Ask Claude about this' }),
      'Is it fixed?{Enter}',
    );
    expect(request).toHaveBeenCalledWith(
      'threads.create',
      expect.objectContaining({ about, body: 'Is it fixed?' }),
    );
    await user.type(within(card).getByRole('textbox'), 'Half a question');
    await user.click(within(card).getByRole('tab', { name: 'GitHub · Public' }));
    const reply = within(card).getByRole('textbox', { name: 'Reply on GitHub' });
    await user.type(reply, 'Half a reply');
    await change({
      ...view,
      threads: [
        thread({
          id: 9,
          about,
          messages: [say(1, 'you', 'Is it fixed?'), say(2, 'agent', 'Yes.')],
        }),
      ],
    });
    const back = await within(card).findByRole('tab', { name: /Claude · Private.*New reply/ });
    await user.click(back);
    expect(within(card).getByText('Yes.')).toBeVisible();
    expect(within(card).getByRole('textbox')).toHaveValue('Half a question');
    expect(within(card).queryByText('New reply')).not.toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: 'Reply or discuss (2)' }));
    expect(within(card).queryByRole('textbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^New review/ }));
    await user.click(screen.getByRole('button', { name: /^Changes requested/ }));
    await user.click(within(card).getByRole('button', { name: 'Reply or discuss (2)' }));
    await user.click(within(card).getByRole('tab', { name: 'GitHub · Public' }));
    expect(reply).toHaveValue('Half a reply');
    await user.click(within(card).getByRole('button', { name: 'Post' }));
    expect(request).toHaveBeenCalledWith('reviews.reply', {
      sessionId: 's1',
      target: { kind: 'thread', threadId: 'PRRT_1' },
      body: 'Half a reply',
    });
  });

  it('says to restart a daemon that cannot answer', async () => {
    const { host: _, ...older } = reviewView({ hostThreads: [hostThread()] });
    const { user } = show(older);
    await user.click(await entry(/^Other comments/));
    expect(screen.getByText(/does not read the comments on the pull request/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: /lee/ }));
    await user.click(screen.getByRole('button', { name: 'Reply or discuss' }));
    expect(screen.getByText(/cannot answer from here/)).toBeVisible();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});

describe('Other comments', () => {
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

  it('holds everything outside the reviews of the owner, oldest first', async () => {
    const { user, onOpenFile } = show(view);
    await user.click(await entry(/^Other comments.*3 conversations/));
    const texts = [/Fine by me/, /Too long/, /I will split this up/].map((text) =>
      screen.getByText(text),
    );
    for (const [index, text] of texts.slice(1).entries())
      expect(texts[index]!.compareDocumentPosition(text)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByText('Add a limit.')).not.toBeInTheDocument();
    const line = screen.getByRole('button', { name: /lee.*on retry.go, line 51.*1 comment/ });
    expect(line).toHaveAttribute('aria-expanded', 'false');
    await user.click(line);
    await user.click(screen.getByRole('button', { name: 'Open in Changes' }));
    expect(onOpenFile).toHaveBeenCalledWith('retry.go');
  });

  it('answers a comment, and writes a new one on the pull request', async () => {
    const { user, request } = show(view);
    await user.click(await entry(/^Other comments/));
    const card = screen.getByRole('article', { name: 'Comment by dana' });
    await user.click(within(card).getByRole('button', { name: 'Reply or discuss' }));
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
});

it('stays at the entry that the owner opened while Submit ran, with its text', async () => {
  let view = reviewView({ comments: [reviewComment()], host: host({ sentReviews: [] }) });
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => (finish = resolve));
  const { user } = show(view, {
    'reviews.get': () => view,
    'reviews.submit': async () => {
      await gate;
      view = reviewView({ host: host(), hostThreads: [mine()] });
      return { submitted: 1, reviewId: 'PRR_1' };
    },
  });
  await user.click(await screen.findByRole('button', { name: 'Submit review…' }));
  await user.click(screen.getByRole('menuitem', { name: /^Request changes/ }));
  await user.click(await entry(/^Other comments/));
  const field = screen.getAllByRole('textbox').at(-1)!;
  await user.type(field, 'Thanks');
  finish();
  await entry(/^Changes requested/);
  expect(field).toBeVisible();
  expect(field).toHaveValue('Thanks');
  expect(field).toHaveFocus();
  expect(await entry(/^Other comments/)).toHaveAttribute('aria-current', 'true');
});

it('opens the review that went out, and hides Submit there', async () => {
  let view = reviewView({ comments: [reviewComment()] });
  const { user } = show(view, {
    'reviews.get': () => view,
    'reviews.submit': () => {
      view = reviewView({ host: host(), hostThreads: [mine()] });
      return { submitted: 1, reviewId: 'PRR_1' };
    },
  });
  await user.click(await screen.findByRole('button', { name: 'Submit review…' }));
  await user.click(screen.getByRole('menuitem', { name: /^Request changes/ }));
  expect(await screen.findByText('The loop has no limit.')).toBeVisible();
  expect(screen.getByRole('button', { name: /^Changes requested/ })).toHaveAttribute(
    'aria-current',
    'true',
  );
  expect(screen.queryByRole('button', { name: 'Submit review…' })).not.toBeInTheDocument();
});
