import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import type { ReviewEntry, ReviewView as View } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { hostComment, hostThread, reviewView, sentReview } from '../../test/reviews.ts';
import { ReviewsView } from './ReviewsView.tsx';

const by = (login: string) => ({ login, bot: false });
const view = (newComments: string[]): View =>
  reviewView({
    newComments,
    host: { viewer: 'owner', reviews: [], sentReviews: [sentReview()], comments: [hostComment()] },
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

const show = (asked: ReviewEntry | null = null) => {
  let left = ['answer', 'IC_1', 'wrote'];
  const { request } = installBridge({
    'reviews.get': () => view(left),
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
    />
  );
  const result = renderWithQueries(ui());
  const read = () => result.client.invalidateQueries();
  const marked = () =>
    request.mock.calls.filter(([method]) => method === 'reviews.markSeen').map(([, p]) => p);
  return { ...result, ui, read, marked, onAskedShown, user: userEvent.setup() };
};
const entry = (name: RegExp) => screen.findByRole('button', { name });

it('clears the count when the entry opens, and keeps the mark until the owner leaves it', async () => {
  const { user, marked, read, rerender, ui } = show();
  expect(await entry(/^Other comments.*2 new/)).toBeVisible();
  expect(marked()).toEqual([]);
  await user.click(await entry(/^Changes requested.*1 new/));
  expect(marked()).toEqual([{ sessionId: 's1', ids: ['answer'] }]);
  await read();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: /^Changes requested/ })).not.toHaveTextContent('new'),
  );
  const card = screen.getByRole('article');
  expect(within(card).getByText('New')).toBeVisible();
  rerender(ui(false));
  rerender(ui(true));
  expect(within(card).queryByText('New')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /^Other comments/ })).toHaveTextContent('2 new');
});

it('opens a thread with a new comment, so that the owner sees it', async () => {
  const { user } = show();
  await user.click(await entry(/^Other comments/));
  expect(screen.getByRole('button', { name: /dana.*on retry.go/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  expect(screen.getByText('Too long.')).toBeVisible();
  expect(screen.getAllByText('New')).toHaveLength(2);
});

it('waits for the focus of the window before it takes a comment as seen', async () => {
  focused = false;
  const { user, marked } = show();
  await user.click(await entry(/^Changes requested/));
  expect(screen.getByText('New')).toBeVisible();
  expect(marked()).toEqual([]);
  focused = true;
  fireEvent.focus(window);
  await waitFor(() => expect(marked()).toHaveLength(1));
});

it.each([
  ['a dialog', { role: 'dialog', 'aria-modal': 'true' }],
  ['the inbox', { 'data-inbox-open': '' }],
])('takes comments as seen only after %s closes, and only in the open entry', async (_, attrs) => {
  const { user, marked } = show();
  await entry(/^Other comments.*2 new/);
  const cover = document.createElement('div');
  for (const [name, value] of Object.entries(attrs)) cover.setAttribute(name, value);
  document.body.append(cover);
  onTestFinished(() => cover.remove());
  await user.click(await entry(/^Changes requested/));
  expect(screen.getByText('New')).toBeVisible();
  await user.click(await entry(/^Other comments/));
  expect(marked()).toEqual([]);
  cover.remove();
  await waitFor(() => expect(marked()).toEqual([{ sessionId: 's1', ids: ['IC_1', 'wrote'] }]));
});

it('opens the entry of a notification, and says that it shows', async () => {
  const { onAskedShown } = show({ kind: 'sent', id: 'PRR_1' });
  expect(await screen.findByText('It is the default.')).toBeVisible();
  expect(onAskedShown).toHaveBeenCalled();
});
