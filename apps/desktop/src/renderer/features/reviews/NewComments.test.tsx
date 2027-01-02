import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import type { ConcernGroup, ReviewEntry, ReviewView as View } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { hostComment, hostThread, reviewView, sentReview } from '../../test/reviews.ts';
import { ReviewsView } from './ReviewsView.tsx';

const by = (login: string) => ({ login, bot: false });
/** The comments that arrived later, by thread. */
type Later = Partial<Record<'T_1' | 'T_2', string>>;
const view = (newComments: string[], group: ConcernGroup, later: Later = {}): View =>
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
          ...(later.T_1 ? [hostComment({ id: later.T_1 })] : []),
        ],
      }),
      hostThread({
        id: 'T_2',
        comments: [
          hostComment({ id: 'wrote', body: 'Too long.' }),
          ...(later.T_2 ? [hostComment({ id: later.T_2 })] : []),
        ],
      }),
    ],
  });

let focused = true;
beforeEach(() => {
  focused = true;
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
});

const show = (asked: ReviewEntry | null = null, group: ConcernGroup = 'needs_you') => {
  let left = ['answer', 'IC_1', 'wrote'];
  let later: Later = {};
  const { request } = installBridge({
    'reviews.get': () => view(left, group, later),
    'reviews.readCommitFile': () => ({ content: null, gone: true }),
    'reviews.markSeen': ({ ids }) => {
      left = left.filter((id) => !ids.includes(id));
      return null;
    },
  });
  const onAskedShown = vi.fn();
  const ui = (visible = true, entry = asked) => (
    <ReviewsView
      sessionId="s1"
      agent="Claude"
      visible={visible}
      asked={entry}
      onAskedShown={onAskedShown}
      onOpenFile={() => {}}
      onWrite={() => {}}
    />
  );
  const result = renderWithQueries(ui());
  const read = () => result.client.invalidateQueries();
  const arrive = (threadId: keyof Later, id: string) => {
    left = [...left, id];
    later = { ...later, [threadId]: id };
    return read();
  };
  const marked = () =>
    request.mock.calls.filter(([method]) => method === 'reviews.markSeen').map(([, p]) => p);
  return { ...result, ui, read, arrive, marked, onAskedShown, user: userEvent.setup() };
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

it('sends the displayed version again when the same visible reply changes', async () => {
  let version = 'first';
  const receipts: unknown[] = [];
  installBridge({
    'reviews.get': () => {
      const current = view(['answer', 'wrote'], 'needs_you');
      current.hostThreads[0]!.comments[1]!.body = version;
      return { ...current, newCommentVersions: { answer: version, wrote: 'hidden' } };
    },
    'reviews.markSeen': (receipt) => {
      receipts.push(receipt);
      return null;
    },
  });
  const { client } = renderWithQueries(
    <ReviewsView sessionId="s1" agent="Claude" onOpenFile={() => {}} onWrite={() => {}} />,
  );
  await userEvent.setup().click(await concern());
  const receipt = (answer: string) => ({ sessionId: 's1', ids: ['answer'], versions: { answer } });
  await waitFor(() => expect(receipts).toEqual([receipt('first')]));
  version = 'edited';
  await client.invalidateQueries();
  expect(await screen.findByText('edited')).toBeVisible();
  await waitFor(() => expect(receipts).toEqual([receipt('first'), receipt('edited')]));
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

it('keeps a reply new in a thread of someone else that the owner folded', async () => {
  const { user, marked, arrive } = show();
  await user.click(await tab(/^Everyone else/));
  const thread = screen.getByRole('article', { name: /^Thread/ });
  const toggle = within(thread).getAllByRole('button')[0]!;
  await user.click(toggle);
  await arrive('T_2', 'later');
  expect(await tab(/^Everyone else 1 new comment$/)).toBeVisible();
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(toggle).toHaveTextContent('New');
  expect(JSON.stringify(marked())).not.toContain('later');
  await user.click(toggle);
  await waitFor(() => expect(marked().at(-1)).toEqual({ sessionId: 's1', ids: ['later'] }));
});

it('keeps a reply new in an open concern that a filter hides', async () => {
  const { user, marked, arrive } = show(null, 'waiting');
  await user.click(await concern());
  await waitFor(() => expect(marked()).toEqual([{ sessionId: 's1', ids: ['answer'] }]));
  await user.click(screen.getByRole('radio', { name: /Settled/ }));
  await arrive('T_1', 'later');
  expect(await tab(/^Your concerns 1 new comment$/)).toBeVisible();
  expect(marked()).toHaveLength(1);
  await user.click(screen.getByRole('radio', { name: /All/ }));
  await waitFor(() => expect(marked().at(-1)).toEqual({ sessionId: 's1', ids: ['later'] }));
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

it('shows the concern that a notification is about when a filter hides it', async () => {
  const { user, rerender, ui } = show();
  await tab(/^Your concerns/);
  await user.click(screen.getByRole('radio', { name: /Settled/ }));
  rerender(ui(true, { kind: 'sent', id: 'PRR_1' }));
  expect(await screen.findByText('It is the default.')).toBeVisible();
});

it('opens the overall comment of a sent review that has nothing to act on', async () => {
  show({ kind: 'sent', id: 'PRR_2' });
  expect(await screen.findByText('Looks good.')).toBeVisible();
  expect(await tab(/^Reviews you sent/)).toHaveAttribute('aria-selected', 'true');
});

it('opens the concern of an answer whose review GitHub did not list', async () => {
  const listed = view(['answer', 'IC_1'], 'needs_you');
  installBridge({
    'reviews.get': () => ({ ...listed, host: { ...listed.host!, sentReviews: [] } }),
    'reviews.markSeen': () => null,
  });
  renderWithQueries(
    <ReviewsView
      sessionId="s1"
      agent="Claude"
      asked={{ kind: 'others', comment: 'answer' }}
      onOpenFile={() => {}}
      onWrite={() => {}}
    />,
  );
  expect(await concern()).toHaveAttribute('aria-expanded', 'true');
});

it('moves between the tabs and between the filters with the arrow keys', async () => {
  const { user } = show();
  const concerns = await tab(/^Your concerns/);
  expect(screen.getByRole('tablist', { name: 'Reviews' })).toHaveAttribute(
    'aria-orientation',
    'vertical',
  );
  expect(screen.getByRole('heading', { name: 'Your concerns' })).toBeVisible();
  concerns.focus();
  await user.keyboard('{ArrowDown}');
  const sent = await tab(/^Reviews you sent/);
  expect(sent).toHaveFocus();
  expect(sent).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('heading', { name: 'Reviews you sent' })).toBeVisible();
  await user.keyboard('{End}');
  expect(await tab(/^Everyone else/)).toHaveFocus();
  expect(screen.getByRole('heading', { name: 'Everyone else' })).toBeVisible();
  await user.keyboard('{ArrowUp}');
  expect(sent).toHaveFocus();
  await user.keyboard('{Home}');
  expect(concerns).toHaveFocus();
  await user.keyboard('{ArrowRight}');
  expect(sent).toHaveFocus();
  await user.keyboard('{ArrowLeft}');
  expect(concerns).toHaveFocus();
  const filters = within(screen.getByRole('radiogroup', { name: 'Show concerns' }));
  filters.getByRole('radio', { name: /^All/ }).focus();
  await user.keyboard('{ArrowRight}');
  const next = filters.getAllByRole('radio')[1];
  expect(next).toHaveFocus();
  expect(next).toBeChecked();
});
