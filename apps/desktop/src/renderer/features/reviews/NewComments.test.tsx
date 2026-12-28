import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import type { ConcernGroup, ReviewEntry, ReviewView as View } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { hostComment, hostThread, reviewView, sentReview } from '../../test/reviews.ts';
import { ReviewsView } from './ReviewsView.tsx';

const by = (login: string) => ({ login, bot: false });
const view = (newComments: string[], group: ConcernGroup): View =>
  reviewView({
    newComments,
    concerns: [{ id: 'T_1', kind: 'thread', group }],
    host: {
      viewer: 'owner',
      reviews: [],
      sentReviews: [
        sentReview(),
        sentReview({ id: 'PRR_2', state: 'approved', body: 'Looks good.' }),
      ],
      comments: [hostComment()],
    },
    hostThreads: [
      hostThread({
        id: 'T_1',
        reviewId: 'PRR_1',
        comments: [
          hostComment({ id: 'q', author: by('owner'), body: 'Why?' }),
          hostComment({ id: 'answer', body: 'It is the default.' }),
        ],
      }),
      hostThread({ id: 'T_2', comments: [hostComment({ id: 'wrote', body: 'Too long.' })] }),
    ],
  });

let focused = true;
beforeEach(() => {
  focused = true;
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
});

const show = (asked: ReviewEntry | null = null, group: ConcernGroup = 'needs_you') => {
  let left = ['answer', 'IC_1', 'wrote'];
  const { request } = installBridge({
    'reviews.get': () => view(left, group),
    'reviews.readCommitFile': () => ({ content: null, gone: true }),
    'reviews.markSeen': ({ ids }) => {
      left = left.filter((id) => !ids.includes(id));
      return null;
    },
  });
  const onAskedShown = vi.fn();
  const ui = (visible = true) => (
    <ReviewsView
      sessionId="s1"
      agent="Claude"
      visible={visible}
      asked={asked}
      onAskedShown={onAskedShown}
      onOpenFile={() => {}}
      onWrite={() => {}}
    />
  );
  const result = renderWithQueries(ui());
  const read = () => result.client.invalidateQueries();
  const marked = () =>
    request.mock.calls.filter(([method]) => method === 'reviews.markSeen').map(([, p]) => p);
  return { ...result, ui, read, marked, onAskedShown, user: userEvent.setup() };
};
const tab = (name: RegExp) => screen.findByRole('tab', { name });
const concern = async () =>
  within(await screen.findByRole('article', { name: /^Your comment/ })).getAllByRole('button')[0]!;

it('takes a comment in a concern as seen when the row opens, and keeps the mark until the owner leaves', async () => {
  const { user, marked, read, rerender, ui } = show();
  expect(await tab(/^Everyone else 2 new comments/)).toBeVisible();
  expect(marked()).toEqual([]);
  await user.click(await concern());
  expect(marked()).toEqual([{ sessionId: 's1', ids: ['answer'] }]);
  await read();
  const card = screen.getByRole('article');
  expect(within(card).getByText('New')).toBeVisible();
  rerender(ui(false));
  rerender(ui(true));
  expect(within(card).queryByText('New')).not.toBeInTheDocument();
  expect(await tab(/^Everyone else 2 new comments/)).toBeVisible();
});

it('marks a concern with a new comment that does not need the owner', async () => {
  const { read } = show(null, 'settled');
  await read();
  expect(await tab(/^Your concerns 1 new comment$/)).toBeVisible();
  expect(await concern()).toHaveTextContent('New');
});

it('opens what is new from everyone else, so that the owner sees it', async () => {
  const { user } = show();
  await user.click(await tab(/^Everyone else/));
  expect(screen.getByText('Too long.')).toBeVisible();
  expect(screen.getAllByText('New')).toHaveLength(2);
});

it('waits for the focus of the window before it takes a comment as seen', async () => {
  focused = false;
  const { user, marked } = show();
  await user.click(await concern());
  expect(screen.getByText('New')).toBeVisible();
  expect(marked()).toEqual([]);
  focused = true;
  fireEvent.focus(window);
  await waitFor(() => expect(marked()).toHaveLength(1));
});

it.each([
  ['a dialog', { role: 'dialog', 'aria-modal': 'true' }],
  ['the inbox', { 'data-inbox-open': '' }],
])('takes comments as seen only after %s closes, and only on the open page', async (_, attrs) => {
  const { user, marked } = show();
  await tab(/^Everyone else 2 new comments/);
  const cover = document.createElement('div');
  for (const [name, value] of Object.entries(attrs)) cover.setAttribute(name, value);
  document.body.append(cover);
  onTestFinished(() => cover.remove());
  await user.click(await concern());
  expect(screen.getByText('New')).toBeVisible();
  await user.click(await tab(/^Everyone else/));
  expect(marked()).toEqual([]);
  cover.remove();
  await waitFor(() => expect(marked()).toEqual([{ sessionId: 's1', ids: ['IC_1', 'wrote'] }]));
});

it('opens the concern that a notification is about, and says that it shows', async () => {
  const { onAskedShown } = show({ kind: 'sent', id: 'PRR_1' });
  expect(await screen.findByText('It is the default.')).toBeVisible();
  expect(onAskedShown).toHaveBeenCalled();
});

it('opens the overall comment of a sent review that has nothing to act on', async () => {
  show({ kind: 'sent', id: 'PRR_2' });
  expect(await screen.findByText('Looks good.')).toBeVisible();
  expect(await tab(/^Reviews you sent/)).toHaveAttribute('aria-selected', 'true');
});
