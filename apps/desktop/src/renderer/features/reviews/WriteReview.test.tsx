import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RpcError,
  type Message,
  type ReviewComment,
  type ReviewView as View,
} from '@sessionhub/protocol';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { changeFile, diffFile, fileContent, thread, workspace } from '../../test/changes.ts';
import {
  concerns,
  hostComment,
  hostThread,
  reviewComment,
  reviewView,
  sentReview,
} from '../../test/reviews.ts';
import { ReviewView } from './ReviewView.tsx';
import { setWriting } from './writing.ts';

type Handlers = Parameters<typeof installBridge>[0];
const head = '0123456789abcdef';
const base = 'fedcba9876543210';
const suggestion = (patch: Partial<ReviewComment> = {}) =>
  reviewComment({ id: 2, state: 'proposed', origin: 'agent', toLine: 5, ...patch });
const proposal = (body: string, at: number) => ({
  body,
  event: 'comment' as const,
  at,
  head,
  base,
});

const show = (view: View, handlers: Handlers = {}) => {
  const { request } = installBridge({
    'reviews.get': () => view,
    'reviews.readFile': () => ({ content: fileContent }),
    ...handlers,
  });
  const onOpenReviews = vi.fn();
  const result = renderWithQueries(
    <ReviewView sessionId="s1" agent="Claude" onOpenReviews={onOpenReviews} />,
  );
  return { ...result, request, onOpenReviews, user: userEvent.setup() };
};
type User = ReturnType<typeof userEvent.setup>;
/** A comment of the review under its line. */
const block = (name: RegExp) => screen.findByRole('group', { name });
const openList = async () => {
  const tab = await screen.findByRole('tab', { name: /^Your review/ });
  if (tab.getAttribute('aria-selected') !== 'true') await userEvent.click(tab);
  return screen.findByRole('region', { name: 'Your new review' });
};
const entry = async (name: RegExp) => within(await openList()).findByRole('button', { name });
/** Opens the page of the overall comment. */
const openOverall = async (user: User) => {
  await user.click(await entry(/^Overall comment/));
  return screen.findByRole('region', { name: 'Overall comment' });
};
/** What the foot of Changes says. */
const bar = (name = 'Your review') =>
  within(screen.getByRole('group', { name })).getByRole('status');
const scrolled = vi.fn();

beforeEach(() => {
  Element.prototype.scrollIntoView = scrolled;
});
afterEach(() => {
  setWriting('s1', null);
  scrolled.mockClear();
});

/** Two concerns of a sent review: one that needs the owner, and one that waits for the author. */
const followed = (patch: Partial<View> = {}): View => {
  const mine = (id: string, line: number, body: string) =>
    hostThread({
      id,
      line,
      comments: [hostComment({ id: `${id}-1`, author: { login: 'owner', bot: false }, body })],
    });
  return reviewView({
    reviewedHead: head,
    host: { viewer: 'owner', comments: [], reviews: [], sentReviews: [sentReview()] },
    ...concerns(
      [mine('T1', 6, 'No limit here.'), 'needs_you'],
      [mine('T2', 20, 'Name it.'), 'waiting'],
    ),
    ...patch,
  });
};

describe('the two states of Changes', () => {
  it('starts with the new review while no review was sent, with nothing to go back to', async () => {
    show(reviewView());
    expect(within(await openList()).queryByRole('button', { name: 'Close' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Submit review…' })).toBeVisible();
  });

  it('follows the concerns after a sent review, without the comments that wait to be sent', async () => {
    const { user } = show(followed({ comments: [suggestion(), reviewComment({ id: 3 })] }));
    const thread = await screen.findByRole('region', { name: 'Your comment, line 6' });
    expect(within(thread).getByText('No limit here.')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Your new review' })).toBeNull();
    expect(screen.queryByRole('group', { name: /^Suggested comment/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit review…' })).toBeNull();
    expect(bar()).toHaveTextContent(
      'Your new review, not sent: 1 line comment. 1 suggestion to decide.',
    );
    await user.click(screen.getByRole('button', { name: 'Continue your review' }));
    expect(await block(/^Suggested comment/)).toBeVisible();
    expect(screen.queryByRole('region', { name: /^Your comment/ })).toBeNull();
    expect(
      screen.getByRole('tab', { name: 'Your review 1 suggestion to decide', selected: true }),
    ).toBeVisible();
  });

  it('shows the earlier concerns beside the new review on request', async () => {
    const { user } = show(followed());
    await user.click(await screen.findByRole('button', { name: 'Write a review' }));
    await user.click(screen.getByRole('checkbox', { name: 'Show 2 earlier concerns' }));
    expect(screen.getAllByRole('region', { name: /^Your comment/ })).toHaveLength(2);
  });

  it('keeps a text that is not saved when the owner closes the review and comes back', async () => {
    const { user } = show(followed({ comments: [reviewComment({ body: 'Mine.' })] }));
    await user.click(await screen.findByRole('button', { name: 'Continue your review' }));
    await user.click(within(await block(/line 20/i)).getByRole('button', { name: 'Edit' }));
    await user.type(screen.getByRole('textbox', { name: 'Comment text' }), ' More.');
    const overall = await openOverall(user);
    await user.type(within(overall).getByRole('textbox'), 'Half a sent');
    await user.click(within(await openList()).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('textbox', { name: 'Overall comment' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Continue your review' }));
    expect(screen.getByRole('textbox', { name: 'Overall comment' })).toHaveValue('Half a sent');
    await user.click(await entry(/line 20/));
    expect(screen.getByRole('textbox', { name: 'Comment text' })).toHaveValue('Mine. More.');
  });

  it('keeps the thread with a draft reply in the new review', async () => {
    const { user } = show(followed({ comments: [reviewComment({ replyTo: 'T1', toLine: 6 })] }));
    await user.click(await screen.findByRole('button', { name: 'Continue your review' }));
    expect(screen.getAllByRole('region', { name: /^Your comment/ })).toHaveLength(1);
    expect(screen.getByRole('group', { name: /Your reply/ })).toBeVisible();
  });

  it('follows again after a Submit, and leads to the concerns', async () => {
    const { user, onOpenReviews } = show(followed({ comments: [reviewComment()] }), {
      'reviews.submit': () => ({ submitted: 1, reviewId: 'PRR_2' }),
    });
    await user.click(await screen.findByRole('button', { name: 'Continue your review' }));
    await user.click(screen.getByRole('button', { name: 'Submit review…' }));
    await user.click(screen.getByRole('menuitem', { name: /^Comment/ }));
    await user.click(await screen.findByRole('button', { name: 'See your concerns' }));
    expect(onOpenReviews).toHaveBeenCalledWith({ kind: 'concerns' });
    expect(screen.queryByRole('region', { name: 'Your new review' })).toBeNull();
    expect(bar()).toHaveTextContent(
      'Your review is on GitHub. Its comments are now concerns that wait for dana.',
    );
  });
});

describe('the list of the new review', () => {
  it('names each comment with its lines, its state and its text', async () => {
    show(
      reviewView({
        comments: [
          suggestion({ fromLine: 4, body: 'No limit.' }),
          reviewComment({ id: 3, body: 'Rename it.' }),
          reviewComment({ id: 4, toLine: 21, outdated: true, body: 'Log it.' }),
          suggestion({ id: 5, state: 'rejected' }),
        ],
      }),
    );
    const items = within(await openList()).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Overall commentNot written',
      'retry.go · lines 4-5To decideNo limit.',
      'retry.go · line 20In reviewRename it.',
      'retry.go · line 21OutdatedLog it.',
    ]);
  });

  it('opens the file of a comment and scrolls to it', async () => {
    const { user } = show(
      reviewView({
        workspace: workspace({
          diff: [diffFile({ path: 'a.go' }), diffFile()],
          changes: [
            { ...workspace().changes[0]!, files: [changeFile({ path: 'a.go' }), changeFile()] },
          ],
        }),
        comments: [suggestion()],
      }),
    );
    await openOverall(user);
    await user.click(await entry(/retry\.go/));
    const found = await block(/^Suggested comment/);
    await waitFor(() => expect(scrolled.mock.contexts).toContain(found));
    expect(screen.getByRole('tab', { name: /^Your review/, selected: true })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Overall comment' })).toBeNull();
    expect(await entry(/retry\.go/)).toHaveAttribute('aria-current', 'true');
    const row = screen.getByTitle('retry.go');
    expect(scrolled.mock.contexts).not.toContain(row);
    await user.click(screen.getByRole('tab', { name: 'Files' }));
    expect(scrolled.mock.contexts).toContain(row);
  });

  it('keeps an edit and a private message while another file shows, and holds Submit', async () => {
    const files = [changeFile({ path: 'a.go' }), changeFile()];
    const view = reviewView({
      workspace: workspace({
        diff: [diffFile({ path: 'a.go' }), diffFile()],
        changes: [{ ...workspace().changes[0]!, files }],
      }),
      comments: [suggestion({ body: 'Old.' }), reviewComment({ id: 3, path: 'a.go' })],
    });
    const { user, request } = show(view, { 'reviews.updateComment': () => null });
    await user.click(await entry(/retry\.go/));
    const suggested = within(await block(/^Suggested comment/));
    await user.type(suggested.getByRole('textbox'), 'Is it');
    await user.click(suggested.getByRole('button', { name: 'Edit' }));
    await user.type(suggested.getByRole('textbox', { name: 'Comment text' }), ' Mine.');
    await user.click(await entry(/a\.go/));
    const other = within(await block(/^Comment in your review/));
    expect(screen.queryByRole('group', { name: /^Suggested comment/ })).toBeNull();
    expect(await entry(/retry\.go/)).toHaveTextContent('Not saved');
    expect(screen.getByRole('button', { name: 'Submit review…' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await user.click(other.getByRole('button', { name: 'Edit' }));
    await user.click(await entry(/retry\.go/));
    const back = within(await block(/^Suggested comment/));
    expect(back.getByRole('textbox', { name: /^Discuss/ })).toHaveValue('Is it');
    expect(back.getByRole('textbox', { name: 'Comment text' })).toHaveValue('Old. Mine.');
    await user.click(back.getByRole('button', { name: 'Add to review' }));
    expect(request).toHaveBeenCalledWith('reviews.updateComment', {
      sessionId: 's1',
      id: 2,
      action: 'edit',
      body: 'Old. Mine.',
      replaces: 'Old.',
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Submit review…' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
  });

  it('keeps a field open that came back when the owner takes the change back', async () => {
    const files = [changeFile({ path: 'a.go' }), changeFile()];
    const { user } = show(
      reviewView({
        workspace: workspace({
          diff: [diffFile({ path: 'a.go' }), diffFile()],
          changes: [{ ...workspace().changes[0]!, files }],
        }),
        comments: [reviewComment({ body: 'Old.' }), reviewComment({ id: 3, path: 'a.go' })],
      }),
    );
    const field = () => screen.getByRole('textbox', { name: 'Comment text' });
    await user.click(await entry(/retry\.go/));
    await user.click(
      within(await block(/^Comment in your review/)).getByRole('button', { name: 'Edit' }),
    );
    await user.type(field(), '!');
    await user.click(await entry(/a\.go/));
    await user.click(
      within(await block(/^Comment in your review/)).getByRole('button', { name: 'Edit' }),
    );
    await user.click(await entry(/retry\.go/));
    await user.type(field(), '{Backspace}');
    expect(field()).toHaveValue('Old.');
  });

  it('does not offer a private message again that went out while another file opened', async () => {
    const files = [changeFile({ path: 'a.go' }), changeFile()];
    const answer = Promise.withResolvers<ReturnType<typeof thread>>();
    const { user } = show(
      reviewView({
        workspace: workspace({
          diff: [diffFile({ path: 'a.go' }), diffFile()],
          changes: [{ ...workspace().changes[0]!, files }],
        }),
        comments: [suggestion(), reviewComment({ id: 3, path: 'a.go' })],
      }),
      { 'threads.create': () => answer.promise },
    );
    await user.click(await entry(/retry\.go/));
    const chat = within(await block(/^Suggested comment/)).getByRole('textbox');
    await user.type(chat, 'Is it?{Enter}');
    await user.click(await entry(/a\.go/));
    await act(async () => answer.resolve(thread()));
    await user.click(await entry(/retry\.go/));
    expect(within(await block(/^Suggested comment/)).getByRole('textbox')).toHaveValue('');
  });

  /** A review with a comment in each of two files, whose answers wait. */
  const twoFiles = (handlers: Handlers) =>
    show(
      reviewView({
        workspace: workspace({
          diff: [diffFile({ path: 'a.go' }), diffFile()],
          changes: [
            { ...workspace().changes[0]!, files: [changeFile({ path: 'a.go' }), changeFile()] },
          ],
        }),
        comments: [suggestion({ body: 'Old.' }), reviewComment({ id: 3, path: 'a.go' })],
      }),
      handlers,
    );
  const leaveAndReturn = async (user: User) => {
    await user.click(await entry(/a\.go/));
    await user.click(await entry(/retry\.go/));
  };

  it('empties the field of a private message that went out after its file opened again', async () => {
    const answer = Promise.withResolvers<ReturnType<typeof thread>>();
    const { user } = twoFiles({ 'threads.create': () => answer.promise });
    const chat = async () => within(await block(/^Suggested comment/)).getByRole('textbox');
    await user.click(await entry(/retry\.go/));
    await user.type(await chat(), 'Is it?{Enter}');
    await leaveAndReturn(user);
    expect(await chat()).toHaveValue('Is it?');
    await act(async () => answer.resolve(thread()));
    expect(await chat()).toHaveValue('');
  });

  it('keeps what the owner adds to a private message while it goes out', async () => {
    const answer = Promise.withResolvers<ReturnType<typeof thread>>();
    const { user } = twoFiles({ 'threads.create': () => answer.promise });
    const chat = async () => within(await block(/^Suggested comment/)).getByRole('textbox');
    await user.click(await entry(/retry\.go/));
    await user.type(await chat(), 'Is it?{Enter}');
    await leaveAndReturn(user);
    await user.type(await chat(), ' Why?');
    await act(async () => answer.resolve(thread()));
    expect(await chat()).toHaveValue('Is it? Why?');
    await leaveAndReturn(user);
    expect(await chat()).toHaveValue('Is it? Why?');
  });

  describe('an edit that is saved while its file closes and opens again', () => {
    const saving = async () => {
      const answer = Promise.withResolvers<ReviewComment>();
      const { user } = twoFiles({ 'reviews.updateComment': () => answer.promise });
      await user.click(await entry(/retry\.go/));
      const suggested = within(await block(/^Suggested comment/));
      await user.click(suggested.getByRole('button', { name: 'Edit' }));
      await user.type(field(), ' Mine.');
      await user.click(
        within(field().closest<HTMLElement>('[data-composer]')!).getByRole('button', {
          name: 'Add to review',
        }),
      );
      await leaveAndReturn(user);
      return {
        user,
        saved: () =>
          act(async () => answer.resolve(suggestion({ state: 'draft', body: 'Old. Mine.' }))),
      };
    };
    const field = () => screen.getByRole('textbox', { name: 'Comment text' });

    it('keeps what the owner types after the save started', async () => {
      const { user, saved } = await saving();
      await user.type(field(), ' More.');
      await saved();
      await leaveAndReturn(user);
      expect(field()).toHaveValue('Old. Mine. More.');
      expect(screen.getByText(/You have a text that is not saved/)).toBeVisible();
    });

    it('holds nothing that is not saved when the owner typed nothing more', async () => {
      const { saved } = await saving();
      expect(screen.getByText(/You have a text that is not saved/)).toBeVisible();
      await saved();
      expect(screen.queryByText(/You have a text that is not saved/)).toBeNull();
      expect(await entry(/retry\.go/)).toHaveTextContent('In review');
    });
  });

  it('goes through the suggestions, the overall comment first', async () => {
    const { user } = show(
      reviewView({
        proposedReview: proposal('Too slow.', 7),
        comments: [suggestion({ id: 3, toLine: 20 }), suggestion()],
      }),
    );
    const next = await screen.findByRole('button', { name: 'Next to decide' });
    for (const name of [/^Overall/, /line 5/, /line 20/, /^Overall/]) {
      await user.click(next);
      expect(
        screen.getByRole('tab', { name: 'Your review 3 suggestions to decide', selected: true }),
      ).toBeVisible();
      expect(screen.getByRole('button', { name, current: true })).toBeVisible();
    }
  });

  it('keeps the unsaved overall comment and selection when the owner checks the files', async () => {
    const { user } = show(reviewView({ comments: [suggestion()] }));
    const overall = await openOverall(user);
    await user.type(within(overall).getByRole('textbox'), 'Needs a limit.');
    await user.click(screen.getByRole('tab', { name: 'Files' }));
    expect(screen.getByRole('navigation', { name: 'Changed files' })).toBeVisible();
    expect(within(overall).getByRole('textbox')).toHaveValue('Needs a limit.');
    await user.click(screen.getByRole('tab', { name: /^Your review/ }));
    expect(await entry(/^Overall comment/)).toHaveAttribute('aria-current', 'true');
    expect(within(overall).getByRole('textbox')).toHaveValue('Needs a limit.');
  });

  it('keeps Files selected when the owner adds a comment on a line', async () => {
    const { user, request } = show(reviewView({ comments: [suggestion()] }), {
      'reviews.addDraft': () => reviewComment({ id: 3 }),
    });
    await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
    const field = screen.getByRole('textbox', { name: 'Comment on line 5' });
    await user.type(field, 'Too short{Enter}');
    await waitFor(() => expect(field).not.toBeInTheDocument());
    expect(request).toHaveBeenCalledWith('reviews.addDraft', expect.anything());
    expect(screen.getByRole('tab', { name: 'Files', selected: true })).toBeVisible();
  });

  it('opens the draft list again when the owner continues the review', async () => {
    const { user } = show(followed({ comments: [suggestion()] }));
    const next = async () =>
      user.click(await screen.findByRole('button', { name: 'Continue your review' }));
    await next();
    await user.click(await entry(/^Close$/));
    expect(screen.getByRole('region', { name: 'Open concerns' })).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Files' }));
    await next();
    expect(screen.getByRole('button', { name: /retry.go.*line 5.*To decide/ })).toBeVisible();
  });

  it('keeps the entry that the owner goes to in view', async () => {
    const { user } = show(reviewView({ comments: [suggestion()] }));
    const next = await screen.findByRole('button', { name: 'Next to decide' });
    await user.click(next);
    expect(scrolled.mock.contexts).toContain(await entry(/line 5/));
    // The owner scrolled the list since, and the same suggestion is the next one again.
    scrolled.mockClear();
    await user.click(next);
    expect(scrolled.mock.contexts).toContain(await entry(/line 5/));
  });

  it('discards the review after a question', async () => {
    const { user, request } = show(reviewView({ comments: [reviewComment(), suggestion()] }), {
      'reviews.discard': () => null,
    });
    await user.click(within(await openList()).getByRole('button', { name: 'Discard review' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Discard your review?' }));
    expect(request).not.toHaveBeenCalledWith('reviews.discard', expect.anything());
    await user.click(dialog.getByRole('button', { name: 'Discard' }));
    expect(request).toHaveBeenCalledWith('reviews.discard', { sessionId: 's1' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  /** Discards the review in the app, over a daemon that then has no comment. */
  const discard = async (user: User) => {
    await user.click(within(await openList()).getByRole('button', { name: 'Discard review' }));
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };

  it('discards a line comment that the owner did not add yet, and keeps a private question', async () => {
    const { user } = show(reviewView({ comments: [reviewComment()] }), {
      'reviews.discard': () => null,
    });
    await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
    await user.type(screen.getByRole('textbox', { name: 'Comment on line 5' }), 'Half');
    await discard(user);
    expect(screen.queryByRole('textbox', { name: 'Comment on line 5' })).toBeNull();
    expect(screen.queryByText(/a text that is not saved/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Select line 5' }));
    await user.click(screen.getByRole('tab', { name: /Private/ }));
    await user.type(screen.getByRole('textbox', { name: /^Ask Claude/ }), 'Why');
    await discard(user);
    expect(screen.getByRole('textbox', { name: /^Ask Claude/ })).toHaveValue('Why');
  });

  it('gives no text of a comment that is gone to a new comment with its id', async () => {
    const comment = suggestion({ body: 'Old.' });
    const { user, client } = show(reviewView({ comments: [comment] }));
    const suggested = within(await block(/^Suggested comment/));
    await user.type(suggested.getByRole('textbox'), 'Is it');
    await user.click(suggested.getByRole('button', { name: 'Edit' }));
    await user.type(suggested.getByRole('textbox', { name: 'Comment text' }), ' Mine.');
    const arrive = (comments: ReviewComment[]) =>
      act(() => {
        client.setQueryData(keys.review('s1'), reviewView({ comments }));
      });
    arrive([]);
    await waitFor(() => expect(screen.queryByRole('group', { name: /^Suggested/ })).toBeNull());
    arrive([{ ...comment, body: 'New.' }]);
    const next = within(await block(/^Suggested comment/));
    expect(next.getByRole('textbox', { name: /^Discuss/ })).toHaveValue('');
    expect(next.queryByRole('textbox', { name: 'Comment text' })).toBeNull();
  });

  it('says to restart a daemon that cannot discard a review', async () => {
    const { discards: _none, ...older } = reviewView({ comments: [reviewComment()] });
    show(older);
    expect(await openList()).toHaveTextContent(
      'This version of the daemon cannot discard a review.',
    );
    expect(screen.queryByRole('button', { name: 'Discard review' })).toBeNull();
  });

  it('offers nothing to discard while nothing is written', async () => {
    show(reviewView());
    expect(within(await openList()).queryByRole('button', { name: 'Discard review' })).toBeNull();
  });
});

describe('comments of the new review', () => {
  it('marks every line of a comment', async () => {
    const { container } = show(reviewView({ comments: [suggestion({ fromLine: 4 })] }));
    await block(/lines 4.*5/i);
    const marked = [...container.querySelectorAll('tr[data-comment-kind="suggestion"]')];
    expect(marked.map((row) => row.textContent)).toEqual([
      expect.stringContaining('line 4'),
      expect.stringContaining('line 5'),
    ]);
  });

  it('accepts, takes out and undoes a suggestion in place', async () => {
    const states = { accept: 'draft', reject: 'rejected', undo: 'draft' } as const;
    const { user } = show(reviewView({ comments: [suggestion()] }), {
      'reviews.updateComment': ({ action }) =>
        suggestion({ state: states[action as keyof typeof states] }),
    });
    const comment = await block(/line 5/i);
    await user.click(within(comment).getByRole('button', { name: 'Add to review' }));
    expect(await within(comment).findByText('In your review')).toBeVisible();
    expect(comment).toHaveFocus();
    await user.click(within(comment).getByRole('button', { name: 'Remove' }));
    await user.click(await within(comment).findByRole('button', { name: 'Undo' }));
    expect(await within(comment).findByText('In your review')).toBeVisible();
  });

  it('accepts every suggestion that waits, and no outdated one', async () => {
    const { user, request } = show(
      reviewView({
        comments: [
          suggestion({ id: 1 }),
          suggestion({ id: 2 }),
          suggestion({ id: 3, outdated: true }),
          reviewComment({ id: 4 }),
        ],
      }),
      { 'reviews.updateComment': ({ id }) => suggestion({ id, state: 'draft' }) },
    );
    await user.click(
      within(await openList()).getByRole('button', { name: 'Add all 2 to your review' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /^Add all/ })).not.toBeInTheDocument(),
    );
    const accepted = request.mock.calls
      .filter(([method]) => method === 'reviews.updateComment')
      .map(([, params]) => params);
    const { body: replaces } = suggestion();
    expect(accepted).toEqual(
      [1, 2].map((id) => ({ sessionId: 's1', id, action: 'accept', replaces })),
    );
  });

  it('holds Submit until all suggestions are accepted, also after the owner left the session', async () => {
    const settle: Array<() => void> = [];
    const view = reviewView({
      comments: [reviewComment({ id: 3 }), suggestion({ id: 1 }), suggestion({ id: 2 })],
    });
    const answers: Parameters<typeof show>[1] = {
      'reviews.updateComment': ({ id }) =>
        new Promise((resolve) => settle.push(() => resolve(suggestion({ id, state: 'draft' })))),
    };
    const first = show(view, answers);
    await first.user.click(
      within(await openList()).getByRole('button', { name: 'Add all 2 to your review' }),
    );
    const submit = () => screen.getByRole('button', { name: 'Submit review…' });
    expect(submit()).toHaveAttribute('aria-disabled', 'true');
    settle[0]!();
    await waitFor(() => expect(settle).toHaveLength(2));
    first.unmount();
    show(view, answers);
    await screen.findByRole('button', { name: 'Submit review…' });
    expect(submit()).toHaveAttribute('aria-disabled', 'true');
    expect(
      screen.getByText('Submit waits until every suggestion is in your review.'),
    ).toBeVisible();
    settle[1]!();
    await waitFor(() => expect(submit()).not.toHaveAttribute('aria-disabled', 'true'));
  });

  it('names a draft reply with the lines of its thread now', async () => {
    show(
      reviewView({
        // A push moved the thread after the owner wrote the reply on line 6.
        hostThreads: [hostThread({ line: 5 })],
        comments: [reviewComment({ replyTo: 'PRRT_1', toLine: 6 })],
      }),
    );
    expect(await entry(/line 5/)).toHaveTextContent('Reply');
  });
});

describe('Submit of the new review', () => {
  it('keeps the first review open after a reply while the next read waits', async () => {
    const view = reviewView({
      hostThreads: [hostThread()],
      comments: [reviewComment({ replyTo: 'PRRT_1' })],
    });
    let sent = false;
    const { user } = show(view, {
      'reviews.get': () => (sent ? new Promise<View>(() => {}) : view),
      'reviews.submit': () => {
        sent = true;
        return { submitted: 1, reviewId: null };
      },
    });
    await openList();
    await user.click(await screen.findByRole('button', { name: 'Submit review…' }));
    await user.click(screen.getByRole('menuitem', { name: /^Comment/ }));
    expect(await screen.findByText('Nothing to send yet.')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Your new review' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Write a review' })).toBeNull();
  });

  it.each(['is slow', 'fails'])('offers no sent text again when the next read %s', async (how) => {
    let sent = false;
    const view = reviewView({
      overall: { body: 'Two concerns.', event: null, by: 'you', at: 1, head, base },
      comments: [
        reviewComment({ id: 1 }),
        suggestion({ id: 2 }),
        suggestion({ id: 3, state: 'rejected' }),
      ],
    });
    const { user, request } = show(view, {
      'reviews.get': () => {
        if (!sent) return view;
        if (how === 'fails') throw new Error('The daemon is busy.');
        return new Promise<View>(() => {});
      },
      'reviews.submit': () => {
        sent = true;
        return { submitted: 1, reviewId: 'PRR_1' };
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Submit review…' }));
    await user.click(screen.getByRole('menuitem', { name: /^Comment/ }));
    expect(await screen.findByText(/Your review is on GitHub/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Write a review' }));
    const items = within(await openList()).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['Overall commentNot written']);
    expect(request.mock.calls.filter(([method]) => method === 'reviews.submit')).toHaveLength(1);
  });

  it('keeps a text of the agent and a rejection that arrived while the review went out', async () => {
    const view = reviewView({
      proposedReview: proposal('Two concerns.', 1),
      comments: [reviewComment({ id: 1 }), suggestion()],
    });
    let sent = false;
    const { user, client } = show(view, {
      'reviews.get': () => (sent ? new Promise<View>(() => {}) : view),
      'reviews.submit': () => {
        sent = true;
        client.setQueryData<View>(keys.review('s1'), {
          ...view,
          proposedReview: proposal('One more concern.', 2),
          comments: [reviewComment({ id: 1 }), suggestion({ state: 'rejected' })],
        });
        return { submitted: 1, reviewId: 'PRR_1' };
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Submit review…' }));
    await user.click(screen.getByRole('menuitem', { name: /^Comment/ }));
    await user.click(await screen.findByRole('button', { name: 'Continue your review' }));
    expect(await openOverall(user)).toHaveTextContent('One more concern.');
    expect(screen.queryByText('Two concerns.')).not.toBeInTheDocument();
    expect(within(await openList()).getAllByRole('listitem')).toHaveLength(1);
  });

  it('deletes an accepted suggestion on an older daemon, which cannot reject it', async () => {
    const { overall: _none, ...older } = reviewView({
      comments: [suggestion({ state: 'draft' }), suggestion({ id: 3 })],
    });
    const { user, request } = show(older, { 'reviews.updateComment': () => null });
    expect(await screen.findAllByRole('button', { name: 'Reject' })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(request).toHaveBeenCalledWith('reviews.updateComment', {
      sessionId: 's1',
      id: 2,
      action: 'delete',
      replaces: suggestion().body,
    });
  });

  it('rejects a text of the agent for a comment of the owner', async () => {
    const { user, request } = show(
      reviewView({ comments: [suggestion({ origin: 'you', previous: 'Mine.' })] }),
      { 'reviews.updateComment': () => suggestion({ origin: 'you', state: 'rejected' }) },
    );
    await user.click(await screen.findByRole('button', { name: 'Reject' }));
    expect(request).toHaveBeenCalledWith('reviews.updateComment', {
      sessionId: 's1',
      id: 2,
      action: 'reject',
      replaces: suggestion().body,
    });
  });

  it('offers no Undo on an older daemon, which cannot take a rejection back', async () => {
    const { overall: _none, ...older } = reviewView({ comments: [suggestion()] });
    const { user } = show(older, {
      'reviews.updateComment': () => suggestion({ state: 'rejected' }),
    });
    await user.click(await screen.findByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: /^Suggested/ })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it.each(['fails', 'finds a merge'])(
    'sends nothing from the open menu after a read that %s',
    async (how) => {
      const before = reviewView({ comments: [reviewComment()] });
      const merged: View = {
        ...before,
        pullRequest: { ...before.pullRequest, state: 'merged' },
      };
      let changed = false;
      const { user, client, request } = show(before, {
        'reviews.get': () => {
          if (!changed) return before;
          if (how === 'fails') throw new Error('The daemon is busy.');
          return merged;
        },
        'reviews.submit': () => ({ submitted: 1, reviewId: 'PRR_1' }),
      });
      await user.click(await screen.findByRole('button', { name: 'Submit review…' }));
      const approve = screen.getByRole('menuitem', { name: /^Approve/ });
      expect(approve).not.toHaveAttribute('aria-disabled');
      changed = true;
      void client.invalidateQueries();
      await waitFor(() => expect(approve).toHaveAttribute('aria-disabled', 'true'));
      await user.click(approve);
      expect(request).not.toHaveBeenCalledWith('reviews.submit', expect.anything());
    },
  );

  it('waits while a changed text is not saved', async () => {
    const { user } = show(reviewView({ comments: [reviewComment({ body: 'Rename it.' })] }));
    const submit = await screen.findByRole('button', { name: 'Submit review…' });
    await user.click(within(await block(/line 20/i)).getByRole('button', { name: 'Edit' }));
    expect(submit).toHaveAttribute('aria-disabled', 'false');
    await user.type(screen.getByRole('textbox', { name: 'Comment text' }), ' Please.');
    await user.click(submit);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByText(/You have a text that is not saved/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(submit).toHaveAttribute('aria-disabled', 'false');
  });
});

describe('the overall comment', () => {
  const setOverall = { 'reviews.setOverall': () => null };

  it.each([
    ['a save', 'reviews.setOverall', 'Save'],
    ['the use of a newer text', 'reviews.useProposedOverall', 'Use this text'],
  ])('keeps Submit off after %s until the review shows the text', async (_, method, button) => {
    const before = reviewView({
      overall: { body: 'Mine.', event: null, by: 'you', at: 1, head, base },
      proposedReview: proposal('All good.', 8),
    });
    let saved = false;
    let read!: () => void;
    const reading = new Promise<void>((resolve) => (read = resolve));
    const { user } = show(before, {
      'reviews.get': async () => {
        if (!saved) return before;
        await reading;
        return { ...before, overall: { ...before.overall!, body: 'New.' }, proposedReview: null };
      },
      [method]: () => {
        saved = true;
        return null;
      },
    });
    const section = within(await openOverall(user));
    const submit = screen.getByRole('button', { name: 'Submit review…' });
    if (button === 'Save') {
      await user.click(section.getByRole('button', { name: 'Edit' }));
      await user.type(section.getByRole('textbox', { name: 'Overall comment' }), ' More.');
    }
    await user.click(section.getByRole('button', { name: button }));
    await waitFor(() => expect(saved).toBe(true));
    expect(submit).toHaveAttribute('aria-disabled', 'true');
    read();
    await waitFor(() => expect(submit).toHaveAttribute('aria-disabled', 'false'));
    expect(section.getByText('New.')).toBeVisible();
  });

  it('holds the field, Cancel and Submit while an unchanged text is saved', async () => {
    let done!: () => void;
    const { user } = show(
      reviewView({ overall: { body: 'Mine.', event: null, by: 'you', at: 1, head, base } }),
      { 'reviews.setOverall': () => new Promise<null>((resolve) => (done = () => resolve(null))) },
    );
    await openOverall(user);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const field = screen.getByRole('textbox', { name: 'Overall comment' });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const submit = screen.getByRole('button', { name: 'Submit review…' });
    expect(submit).toHaveAttribute('aria-disabled', 'true');
    await user.type(field, ' Lost words.');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(field).toHaveValue('Mine.');
    expect(field).toBeInTheDocument();
    done();
    await waitFor(() => expect(field).not.toBeInTheDocument());
    await waitFor(() => expect(submit).toHaveAttribute('aria-disabled', 'false'));
  });

  it('keeps Submit off after a save whose read failed, until a read succeeds', async () => {
    const before = reviewView({
      overall: { body: 'Mine.', event: null, by: 'you', at: 1, head, base },
    });
    let saved = false;
    let down = true;
    const { user } = show(before, {
      'reviews.get': () => {
        if (saved && down) throw new Error('The daemon is busy.');
        return before;
      },
      'reviews.setOverall': () => {
        saved = true;
        return null;
      },
    });
    await openOverall(user);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const again = await screen.findByRole('button', { name: 'Read it again' });
    const submit = screen.getByRole('button', { name: 'Submit review…' });
    expect(submit).toHaveAttribute('aria-disabled', 'true');
    down = false;
    await user.click(again);
    await waitFor(() => expect(submit).toHaveAttribute('aria-disabled', 'false'));
    expect(again).not.toBeInTheDocument();
  });

  it('keeps Submit off when a decision on a comment follows a save whose read failed', async () => {
    const view = reviewView({
      overall: { body: 'Old.', event: null, by: 'you', at: 1, head, base },
      comments: [suggestion()],
    });
    let failing = false;
    let reads = 0;
    const { user } = show(view, {
      'reviews.get': () => {
        reads += 1;
        if (failing) throw new Error('The daemon stopped.');
        return view;
      },
      'reviews.setOverall': () => {
        failing = true;
        return null;
      },
      'reviews.updateComment': () => reviewComment({ state: 'draft' }),
    });
    const section = await openOverall(user);
    const submit = screen.getByRole('button', { name: 'Submit review…' });
    await user.click(within(section).getByRole('button', { name: 'Edit' }));
    const field = within(section).getByRole('textbox');
    await user.clear(field);
    await user.type(field, 'New.');
    await user.click(within(section).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(submit).toHaveAttribute('aria-disabled', 'true'));
    const before = reads;
    await user.click(await entry(/line 5/));
    await user.click(within(await block(/line 5/i)).getByRole('button', { name: 'Add to review' }));
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    expect(submit).toHaveAttribute('aria-disabled', 'true');
  });

  it('says to restart a daemon that cannot keep an overall comment', async () => {
    const older = reviewView({
      proposedReview: proposal('Too slow.', 7),
      comments: [suggestion()],
    });
    delete older.overall;
    delete older.discussions;
    const { user } = show(older);
    const section = await openOverall(user);
    expect(section).toHaveTextContent('Too slow.');
    expect(section).toHaveTextContent(
      /cannot keep an overall comment\. Run sessionhub daemon stop/,
    );
    expect(within(section).queryByRole('button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discuss' })).toBeNull();
  });

  it('says to restart a daemon that cannot discuss a comment', async () => {
    const older = reviewView({
      overall: { body: 'Mine.', event: null, by: 'you', at: 1, head, base },
      comments: [suggestion()],
    });
    delete older.discussions;
    const { user } = show(older);
    await openOverall(user);
    expect(screen.getByText(/cannot discuss a comment\. Run sessionhub daemon stop/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Discuss' })).toBeNull();
  });

  it('offers no chat about a suggestion on an older daemon, which would add it to the review', async () => {
    const proposedReview = proposal('Too slow.', 7);
    const { discards: _none, ...older } = reviewView({ proposedReview });
    const { user } = show(older);
    const page = await openOverall(user);
    expect(within(page).getByRole('group', { name: 'Suggested overall comment' })).toBeVisible();
    expect(within(page).queryByRole('textbox')).toBeNull();
    expect(page).toHaveTextContent('This version of the daemon cannot discuss a suggestion.');
  });

  it('edits the text of the agent, and names the proposal that it started from', async () => {
    const { user, request, client } = show(
      reviewView({ proposedReview: proposal('Too slow.', 7) }),
      setOverall,
    );
    const section = await openOverall(user);
    expect(section).toHaveTextContent('Claude suggests');
    await user.click(within(section).getByRole('button', { name: 'Edit' }));
    const field = within(section).getByRole('textbox', { name: 'Overall comment' });
    expect(field).toHaveValue('Too slow.');
    await user.type(field, ' Cache it.');
    // A newer proposal arrives while the owner writes.
    client.setQueryData(
      ['reviews', 's1'],
      reviewView({ head: 'newer', proposedReview: proposal('All good.', 8) }),
    );
    await user.click(within(section).getByRole('button', { name: 'Add to review' }));
    expect(request).toHaveBeenCalledWith('reviews.setOverall', {
      sessionId: 's1',
      body: 'Too slow. Cache it.',
      replaces: 'Too slow.',
      head,
      base,
      proposal: 7,
    });
    await waitFor(() =>
      expect(within(section).getByRole('group', { name: /^Suggested/ })).toHaveFocus(),
    );
  });

  it('saves the edited text of the agent without a decision', async () => {
    const { user, request } = show(
      reviewView({ proposedReview: proposal('Too slow.', 7) }),
      setOverall,
    );
    const section = within(await openOverall(user));
    await user.click(section.getByRole('button', { name: 'Edit' }));
    await user.type(section.getByRole('textbox', { name: 'Overall comment' }), ' Cache it.');
    await user.click(section.getByRole('button', { name: 'Save' }));
    expect(request).toHaveBeenCalledWith('reviews.setOverall', {
      sessionId: 's1',
      body: 'Too slow. Cache it.',
      replaces: 'Too slow.',
      head,
      base,
      proposal: 7,
      proposed: true,
    });
  });

  describe('that the owner discussed before a decision', () => {
    const discussed = {
      body: 'One concern.',
      previous: { body: 'Two concerns.', by: 'agent' as const },
      event: 'comment' as const,
      by: 'agent' as const,
      at: 1,
      head: 'older',
      base,
      proposed: true as const,
    };
    const set = { sessionId: 's1', replaces: 'One concern.' };

    it.each([
      ['Add to review', { body: 'One concern.', head: 'older', base }],
      ['Reject', { body: '', head, base }],
      ['Restore the old text', { body: 'Two concerns.', head: 'older', base, proposed: true }],
    ])('stays a suggestion until %s', async (name, sent) => {
      const { user, request } = show(reviewView({ overall: discussed }), setOverall);
      const section = within(await openOverall(user));
      expect(section.getByRole('group', { name: 'Suggested overall comment' })).toBeVisible();
      expect(bar('Submit the review')).toHaveTextContent(
        'Nothing to send yet. 1 suggestion to decide.',
      );
      await user.click(section.getByRole('button', { name }));
      expect(request).toHaveBeenCalledWith('reviews.setOverall', { ...set, ...sent });
    });

    it('joins the review with the text that the owner gives it', async () => {
      const { user, request } = show(reviewView({ overall: discussed }), setOverall);
      const section = within(await openOverall(user));
      await user.click(section.getByRole('button', { name: 'Edit' }));
      await user.type(section.getByRole('textbox', { name: 'Overall comment' }), ' Mine.');
      await user.click(section.getByRole('button', { name: 'Add to review' }));
      const sent = { body: 'One concern. Mine.', head, base };
      expect(request).toHaveBeenCalledWith('reviews.setOverall', { ...set, ...sent });
    });

    it('stays a suggestion with a text that the owner saves', async () => {
      const { user, request } = show(reviewView({ overall: discussed }), setOverall);
      const section = within(await openOverall(user));
      await user.click(section.getByRole('button', { name: 'Edit' }));
      await user.type(section.getByRole('textbox', { name: 'Overall comment' }), ' Mine.');
      await user.click(section.getByRole('button', { name: 'Save' }));
      const sent = { body: 'One concern. Mine.', head, base, proposed: true };
      expect(request).toHaveBeenCalledWith('reviews.setOverall', { ...set, ...sent });
    });

    it('stands beside a newer text of the agent', async () => {
      const { user, request } = show(
        reviewView({ overall: discussed, proposedReview: proposal('All good.', 8) }),
        { 'reviews.useProposedOverall': () => null },
      );
      const section = within(await openOverall(user));
      expect(section.getByRole('group', { name: 'Suggested overall comment' })).toHaveTextContent(
        'One concern.',
      );
      await user.click(section.getByRole('button', { name: 'Use this text' }));
      expect(request).toHaveBeenCalledWith('reviews.useProposedOverall', { ...set, proposal: 8 });
    });
  });

  it('sends no waiting text of the agent in place of one that the owner removed', async () => {
    const { user } = show(
      reviewView({
        overall: { body: '', event: null, by: 'you', at: 1, head, base },
        proposedReview: proposal('All good.', 8),
      }),
    );
    const section = await openOverall(user);
    expect(section).toHaveTextContent('Claude suggests');
    expect(within(section).getByRole('button', { name: 'Add to review' })).toBeVisible();
    expect(bar('Submit the review')).toHaveTextContent(
      'Nothing to send yet. 1 suggestion to decide.',
    );
  });

  it('says that the pull request changed when only its base moved since the text', async () => {
    const { user } = show(
      reviewView({
        overall: { body: 'Mine.', event: null, by: 'you', at: 1, head, base: 'older' },
      }),
    );
    const section = await openOverall(user);
    expect(
      within(section).getByText('The pull request changed since this text was written.'),
    ).toBeVisible();
  });

  it('shows a newer text of the agent beside the one of the owner, and takes it on request', async () => {
    const { user, request } = show(
      reviewView({
        overall: { body: 'Mine.', event: null, by: 'you', at: 1, head: 'older', base },
        proposedReview: proposal('All good.', 8),
      }),
      { 'reviews.useProposedOverall': () => null },
    );
    const section = await openOverall(user);
    expect(within(section).getByText('Mine.')).toBeVisible();
    expect(
      within(section).getByText('The pull request changed since this text was written.'),
    ).toBeVisible();
    const newer = within(section).getByRole('group', { name: 'Newer text by Claude' });
    expect(newer).toHaveTextContent('All good.');
    await user.click(within(newer).getByRole('button', { name: 'Use this text' }));
    expect(request).toHaveBeenCalledWith('reviews.useProposedOverall', {
      sessionId: 's1',
      proposal: 8,
      replaces: 'Mine.',
    });
  });

  it.each([
    ['a save', 'reviews.setOverall', 'Save'],
    ['the use of a newer text', 'reviews.useProposedOverall', 'Use this text'],
    ['a restore', 'reviews.setOverall', 'Restore the old text'],
  ])('reads the review again after the refusal of %s', async (_, method, button) => {
    const previous = { body: 'Older.', by: 'you' } as const;
    const before = reviewView({
      overall: { body: 'Mine.', event: null, by: 'you', at: 1, head, base, previous },
      proposedReview: proposal('All good.', 8),
    });
    let refused = false;
    const { user } = show(before, {
      'reviews.get': () =>
        refused ? { ...before, overall: { ...before.overall!, body: 'Agreed.' } } : before,
      [method]: () => {
        refused = true;
        throw new RpcError('The text changed since you read it.', 'outdated');
      },
    });
    const section = within(await openOverall(user));
    if (button === 'Save') {
      await user.click(section.getByRole('button', { name: 'Edit' }));
      await user.type(section.getByRole('textbox', { name: 'Overall comment' }), ' More.');
    }
    if (button.startsWith('Restore'))
      await user.click(section.getByRole('button', { name: 'Show the old text' }));
    await user.click(section.getByRole('button', { name: button }));
    expect(await section.findByText('Agreed.')).toBeVisible();
    expect(section.getByText('The text changed since you read it.')).toBeVisible();
  });

  it('says that a proposal went out during its edit, and names that in the save', async () => {
    const { user, request, client } = show(
      reviewView({ proposedReview: proposal('All good.', 8) }),
      setOverall,
    );
    await openOverall(user);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.type(screen.getByRole('textbox', { name: 'Overall comment' }), ' More.');
    act(() => {
      client.setQueryData(keys.review('s1'), reviewView());
    });
    expect(await screen.findByText(/The text was removed while you edited it/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Add to review' }));
    expect(request).toHaveBeenCalledWith(
      'reviews.setOverall',
      expect.objectContaining({ body: 'All good. More.', replaces: '' }),
    );
  });

  it('says that the overall comment was removed during an edit, and names that in the save', async () => {
    const mine = { body: 'Mine.', event: null, by: 'you', at: 1, head, base } as const;
    const { user, request, client } = show(reviewView({ overall: mine }), setOverall);
    await openOverall(user);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await user.type(screen.getByRole('textbox', { name: 'Overall comment' }), ' More.');
    act(() => {
      client.setQueryData(keys.review('s1'), reviewView());
    });
    expect(await screen.findByText(/The text was removed while you edited it/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(request).toHaveBeenCalledWith(
      'reviews.setOverall',
      expect.objectContaining({ body: 'Mine. More.', replaces: '' }),
    );
  });

  it('starts with an empty page after a Submit with the editor open', async () => {
    const mine = { body: 'Mine.', event: null, by: 'you', at: 1, head, base } as const;
    let view = reviewView({ overall: mine });
    const { user } = show(view, {
      'reviews.get': () => view,
      'reviews.submit': () => {
        view = reviewView({ reviewedHead: head });
        return { submitted: 0, reviewId: 'PRR_1' };
      },
    });
    const section = within(await openOverall(user));
    await user.click(section.getByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: 'Submit review…' }));
    await user.click(screen.getByRole('menuitem', { name: /^Comment/ }));
    await user.click(await screen.findByRole('button', { name: 'Write a review' }));
    const after = within(await openOverall(user));
    expect(after.queryByRole('group')).toBeNull();
    expect(after.getByRole('textbox', { name: 'Overall comment' })).toHaveValue('');
  });

  it('keeps a text that the owner writes apart from the use of a newer one', async () => {
    const { user, request } = show(
      reviewView({
        overall: { body: 'Mine.', event: null, by: 'you', at: 1, head, base },
        proposedReview: proposal('All good.', 8),
      }),
      { 'reviews.useProposedOverall': () => new Promise<null>(() => {}) },
    );
    await openOverall(user);
    const use = screen.getByRole('button', { name: 'Use this text' });
    const edit = screen.getByRole('button', { name: 'Edit' });
    await user.click(edit);
    await user.type(screen.getByRole('textbox', { name: 'Overall comment' }), ' More.');
    await user.click(use);
    expect(request).not.toHaveBeenCalledWith('reviews.useProposedOverall', expect.anything());
    expect(screen.getByRole('textbox', { name: 'Overall comment' })).toHaveValue('Mine. More.');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(use);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.queryByRole('textbox', { name: 'Overall comment' })).not.toBeInTheDocument();
  });
});

describe('the private chat about a comment', () => {
  const say = (at: number, author: 'you' | 'agent', body: string): Message => ({
    id: at,
    threadId: 9,
    author,
    authorName: author,
    body,
    at,
    postedToHost: false,
    fromTranscript: false,
  });
  const discussion = (messages: Message[]) =>
    thread({ id: 9, about: { kind: 'comment', id: 2 }, messages });
  const answered = [say(1, 'you', 'Is it worth it?'), say(3, 'agent', 'Yes, say why.')];
  const chat = async () => within(await block(/line 5/i));

  it('sends a question about a comment to the agent, and offers no update before an answer', async () => {
    const { user, request } = show(reviewView({ comments: [suggestion()] }), {
      'threads.create': () => discussion([]),
    });
    const article = await chat();
    expect(article.queryByRole('button', { name: 'Update the comment' })).toBeNull();
    await user.type(article.getByRole('textbox'), 'Is it worth it?{Enter}');
    expect(request).toHaveBeenCalledWith(
      'threads.create',
      expect.objectContaining({ body: 'Is it worth it?', about: { kind: 'comment', id: 2 } }),
    );
  });

  it('keeps a message that is not sent when the owner folds the discussion', async () => {
    const { user } = show(reviewView({ comments: [reviewComment({ toLine: 5 })] }));
    const article = await chat();
    await user.click(article.getByRole('button', { name: 'Discuss' }));
    await user.type(article.getByRole('textbox'), 'Is it');
    const fold = article.getByRole('button', { name: 'Discuss' });
    await user.click(fold);
    expect(article.queryByRole('textbox')).toBeNull();
    await user.click(fold);
    expect(article.getByRole('textbox')).toHaveValue('Is it');
  });

  it('reads the review again when the text of a suggestion changed before its Accept', async () => {
    let reads = 0;
    const { user } = show(reviewView({ comments: [suggestion()] }), {
      'reviews.get': () => {
        reads += 1;
        return reviewView({ comments: [suggestion(reads > 1 ? { body: 'Newer.' } : {})] });
      },
      'reviews.updateComment': () => {
        throw new RpcError('The text changed since you read it.', 'outdated');
      },
    });
    const article = within(await block(/line 5/i));
    await user.click(article.getByRole('button', { name: 'Add to review' }));
    expect(await article.findByText('Newer.')).toBeVisible();
    expect(article.getByText('The text changed since you read it.')).toBeVisible();
  });

  it('asks the agent to update the comment once it answered', async () => {
    const { user, request } = show(
      reviewView({ comments: [suggestion()], threads: [discussion(answered)] }),
      { 'threads.create': () => discussion(answered) },
    );
    const article = await chat();
    expect(article.getByText('Yes, say why.')).toBeVisible();
    await user.click(article.getByRole('button', { name: 'Update the comment' }));
    expect(request).toHaveBeenCalledWith(
      'threads.create',
      expect.objectContaining({
        body: 'Update the comment with what we agreed.',
        about: { kind: 'comment', id: 2 },
      }),
    );
  });

  it('says that the agent updated the comment, and gives the old text back', async () => {
    const updated = suggestion({ body: 'New text.', previous: 'Old text.', updatedAt: 9 });
    const { user, request } = show(
      reviewView({
        comments: [updated],
        threads: [{ ...discussion(answered), appliedAt: 2 }],
      }),
      { 'reviews.updateComment': () => suggestion({ body: 'Old text.', previous: null }) },
    );
    const article = await chat();
    expect(article.getByText('Updated by Claude after your discussion')).toBeVisible();
    expect(article.queryByRole('button', { name: 'Update the comment' })).toBeNull();
    expect(article.queryByText('Old text.')).toBeNull();
    await user.click(article.getByRole('button', { name: 'Show the old text' }));
    expect(article.getByText('Old text.')).toBeVisible();
    await user.click(article.getByRole('button', { name: 'Restore the old text' }));
    expect(request).toHaveBeenCalledWith('reviews.updateComment', {
      sessionId: 's1',
      id: 2,
      action: 'restore',
      replaces: updated.body,
    });
    await waitFor(() => expect(article.queryByText(/^Updated by Claude/)).toBeNull());
    expect(document.activeElement).not.toBe(document.body);
  });

  it('discusses the overall comment, and restores its old text at the head of the text', async () => {
    const { user, request } = show(
      reviewView({
        overall: {
          body: 'New.',
          previous: { body: 'Old.', by: 'you' },
          event: null,
          by: 'agent',
          at: 1,
          head: 'older',
          base: 'older-base',
        },
      }),
      { 'threads.create': () => thread(), 'reviews.setOverall': () => null },
    );
    const section = within(await openOverall(user));
    await user.click(section.getByRole('button', { name: 'Discuss' }));
    await user.type(section.getByRole('textbox'), 'Too harsh?{Enter}');
    expect(request).toHaveBeenCalledWith(
      'threads.create',
      expect.objectContaining({ body: 'Too harsh?', about: { kind: 'overall' } }),
    );
    await user.click(section.getByRole('button', { name: 'Restore the old text' }));
    expect(request).toHaveBeenCalledWith('reviews.setOverall', {
      sessionId: 's1',
      body: 'Old.',
      replaces: 'New.',
      head: 'older',
      base: 'older-base',
    });
  });

  it('offers an update again after a question that the last update did not hold', async () => {
    const updated = suggestion({ body: 'New.', previous: 'Old.', state: 'draft', updatedAt: 9 });
    show(
      reviewView({
        comments: [updated],
        threads: [
          {
            ...discussion([...answered, say(5, 'you', 'Shorter?'), say(6, 'agent', 'Yes.')]),
            appliedAt: 4,
          },
        ],
      }),
    );
    const article = await chat();
    expect(article.getByRole('button', { name: 'Update the comment' })).toBeVisible();
  });

  it('keeps an unsent message and the focus when the owner edits the comment', async () => {
    const { user } = show(
      reviewView({ comments: [suggestion()], threads: [discussion(answered)] }),
    );
    const article = await chat();
    await user.type(article.getByRole('textbox'), 'Half a mess');
    await user.click(article.getByRole('button', { name: 'Edit' }));
    expect(article.getByRole('textbox', { name: 'Comment text' })).toHaveFocus();
    await user.click(article.getByRole('button', { name: 'Cancel' }));
    expect(article.getByRole('textbox')).toHaveValue('Half a mess');
    expect(article.getByRole('textbox')).not.toHaveFocus();
  });

  it('saves an edited suggestion without a decision', async () => {
    const saved = suggestion({ body: 'Old. Mine.' });
    const { user, request } = show(reviewView({ comments: [suggestion({ body: 'Old.' })] }), {
      'reviews.updateComment': () => saved,
    });
    const article = within(await block(/^Suggested comment/));
    await user.click(article.getByRole('button', { name: 'Edit' }));
    await user.type(article.getByRole('textbox', { name: 'Comment text' }), ' Mine.');
    await user.click(article.getByRole('button', { name: 'Save' }));
    expect(request).toHaveBeenCalledWith('reviews.updateComment', {
      sessionId: 's1',
      id: 2,
      action: 'edit',
      body: 'Old. Mine.',
      replaces: 'Old.',
      proposed: true,
    });
    expect(await article.findByText('Old. Mine.')).toBeVisible();
    expect(article.getByRole('button', { name: 'Add to review' })).toBeVisible();
    expect(article.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('offers no save without a decision on an older daemon, which would accept the suggestion', async () => {
    const { savesSuggestions: _none, ...older } = reviewView({
      proposedReview: proposal('Too slow.', 7),
      comments: [suggestion()],
    });
    const { user } = show(older);
    const article = within(await block(/^Suggested comment/));
    await user.click(article.getByRole('button', { name: 'Edit' }));
    expect(article.queryByRole('button', { name: 'Save' })).toBeNull();
    await user.click(article.getByRole('button', { name: 'Cancel' }));
    const section = within(await openOverall(user));
    await user.click(section.getByRole('button', { name: 'Edit' }));
    expect(section.getByRole('button', { name: 'Add to review' })).toBeVisible();
    expect(section.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('shows an update that arrives during an edit, and names it in the save', async () => {
    const comment = suggestion({ body: 'Old.' });
    const { user, request, client } = show(reviewView({ comments: [comment] }), {
      'reviews.updateComment': () => suggestion({ body: 'Old. Mine.', state: 'draft' }),
    });
    const article = within(await block(/line 5/i));
    const arrive = (body: string) =>
      act(() => {
        client.setQueryData(['reviews', 's1'], reviewView({ comments: [{ ...comment, body }] }));
      });
    await user.click(article.getByRole('button', { name: 'Edit' }));
    const field = article.getByRole('textbox', { name: 'Comment text' });
    arrive('Agreed.');
    await waitFor(() => expect(field).toHaveValue('Agreed.'));
    await user.type(field, ' Mine.');
    expect(article.queryByRole('status')).toBeNull();
    arrive('Agreed again.');
    expect(await article.findByRole('status')).toHaveTextContent('Agreed again.');
    expect(field).toHaveValue('Agreed. Mine.');
    await user.click(article.getByRole('button', { name: 'Add to review' }));
    expect(request).toHaveBeenCalledWith('reviews.updateComment', {
      sessionId: 's1',
      id: 2,
      action: 'edit',
      body: 'Agreed. Mine.',
      replaces: 'Agreed again.',
    });
  });

  it('offers no discussion on a draft reply', async () => {
    show(
      reviewView({
        hostThreads: [hostThread({ line: 5 })],
        comments: [reviewComment({ replyTo: 'PRRT_1', toLine: 5 })],
      }),
    );
    expect(
      within(await block(/^Your reply/)).queryByRole('button', { name: 'Discuss' }),
    ).toBeNull();
  });
});

describe('the request for suggestions', () => {
  it('asks the agent for the first suggestions', async () => {
    const { user, request } = show(reviewView(), { 'reviews.propose': () => true });
    await user.click(
      within(await openList()).getByRole('button', { name: 'Let Claude suggest comments' }),
    );
    expect(request).toHaveBeenCalledWith('reviews.propose', { sessionId: 's1' });
  });

  it.each([0, 2])('asks for more suggestions after an answer with %i', async (found) => {
    const { user, request } = show(
      reviewView({ proposedOnce: true, suggestions: { state: 'done', at: 1, found } }),
      { 'reviews.propose': () => true },
    );
    await user.click(
      within(await openList()).getByRole('button', { name: 'Suggest more comments' }),
    );
    expect(request).toHaveBeenCalledWith('reviews.propose', { sessionId: 's1' });
  });

  it('says so when the agent does not run', async () => {
    const { user } = show(reviewView(), { 'reviews.propose': () => false });
    await user.click(
      within(await openList()).getByRole('button', { name: 'Let Claude suggest comments' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Claude is not running.');
  });

  it.each([
    [{ state: 'asked' as const, at: 1, found: 0 }, 'Claude reads the changes'],
    [{ state: 'done' as const, at: 1, found: 0 }, 'Claude read the changes and found nothing new.'],
  ])('says what came of the request %o', async (suggestions, text) => {
    show(reviewView({ proposedOnce: true, suggestions }));
    expect(await openList()).toHaveTextContent(text);
    expect(screen.queryByRole('button', { name: 'Let Claude suggest comments' })).toBeNull();
  });
});
