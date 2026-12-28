import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  RpcError,
  type Message,
  type ReviewComment,
  type ReviewView as View,
} from '@sessionhub/protocol';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { thread } from '../../test/changes.ts';
import { hostThread, reviewComment, reviewView } from '../../test/reviews.ts';
import { ReviewsView } from './ReviewsView.tsx';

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
  const { request } = installBridge({ 'reviews.get': () => view, ...handlers });
  const onOpenFile = vi.fn();
  const result = renderWithQueries(
    <ReviewsView sessionId="s1" agent="Claude" onOpenFile={onOpenFile} />,
  );
  return { ...result, request, onOpenFile, user: userEvent.setup() };
};
const card = (name: RegExp) => screen.findByRole('article', { name });

describe('ReviewsView comments', () => {
  it('shows each comment under its lines, in the order of the lines', async () => {
    show(reviewView({ comments: [suggestion({ id: 1, toLine: 6 }), suggestion({ fromLine: 4 })] }));
    const first = await card(/lines 4.*5/);
    expect(
      screen.getAllByRole('article').map((article) => article.getAttribute('aria-label')),
    ).toEqual([expect.stringMatching(/4.*5/), expect.stringMatching(/6/)]);
    const marked = [...first.querySelectorAll('tr[data-comment-kind="suggestion"]')];
    expect(marked.map((row) => row.textContent)).toEqual([
      expect.stringContaining('line 4'),
      expect.stringContaining('line 5'),
    ]);
  });

  it('opens a comment in Changes at its line, and an outdated one at its file', async () => {
    const { user, onOpenFile } = show(
      reviewView({ comments: [suggestion(), reviewComment({ id: 3, toLine: 6, outdated: true })] }),
    );
    for (const [name, call] of [
      [/line 5/, ['retry.go', 5]],
      [/line 6/, ['retry.go']],
    ] as const) {
      await user.click(within(await card(name)).getByRole('button', { name: 'Open in Changes' }));
      expect(onOpenFile).toHaveBeenLastCalledWith(...call);
    }
    expect(within(await card(/line 6/)).getByText('Outdated: the code changed')).toBeVisible();
    expect((await card(/line 6/)).querySelector('table')).toBeNull();
  });

  it('accepts, rejects and undoes a suggestion in place', async () => {
    const states = { accept: 'draft', reject: 'rejected', undo: 'draft' } as const;
    const { user } = show(reviewView({ comments: [suggestion()] }), {
      'reviews.updateComment': ({ action }) =>
        suggestion({ state: states[action as keyof typeof states] }),
    });
    const article = await card(/line 5/);
    await user.click(within(article).getByRole('button', { name: 'Accept' }));
    expect(await within(article).findByText('Will be sent')).toBeVisible();
    expect(article).toHaveFocus();
    await user.click(within(article).getByRole('button', { name: 'Reject' }));
    await user.click(await within(article).findByRole('button', { name: 'Undo' }));
    expect(await within(article).findByText('Will be sent')).toBeVisible();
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
    await user.click(await screen.findByRole('button', { name: 'Accept all 2' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /^Accept all/ })).not.toBeInTheDocument(),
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
    await first.user.click(await screen.findByRole('button', { name: 'Accept all 2' }));
    const submit = () => screen.getByRole('button', { name: 'Submit review…' });
    expect(submit()).toHaveAttribute('aria-disabled', 'true');
    settle[0]!();
    await waitFor(() => expect(settle).toHaveLength(2));
    first.unmount();
    show(view, answers);
    await screen.findByRole('button', { name: 'Submit review…' });
    expect(submit()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Submit waits until every suggestion is accepted.')).toBeVisible();
    settle[1]!();
    await waitFor(() => expect(submit()).not.toHaveAttribute('aria-disabled', 'true'));
  });

  it('shows a draft reply with the lines of its thread', async () => {
    show(
      reviewView({
        // A push moved the thread after the owner wrote the reply on line 6.
        hostThreads: [hostThread({ line: 5 })],
        comments: [reviewComment({ replyTo: 'PRRT_1', toLine: 6 })],
      }),
    );
    const article = await card(/line 5/);
    expect(within(article).getByText(/^Your reply to/)).toBeVisible();
    expect(article.querySelectorAll('tr[data-comment-kind="review"]')).toHaveLength(1);
  });

  it('puts a draft reply where its thread is now', async () => {
    show(
      reviewView({
        hostThreads: [hostThread({ line: 20 })],
        comments: [
          reviewComment({ id: 1, replyTo: 'PRRT_1', toLine: 6 }),
          reviewComment({ id: 2, toLine: 10 }),
        ],
      }),
    );
    const names = (await screen.findAllByRole('article')).map((each) => each.textContent);
    expect(names[0]).toMatch(/line 10/i);
    expect(names[1]).toMatch(/line 20/i);
  });
});

describe('ReviewsView submit', () => {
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
    expect(await screen.findByText(/Your review is on GitHub. It shows here after/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: /^Continue your review/ }));
    expect(screen.queryByText('Two concerns.')).not.toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(request.mock.calls.filter(([method]) => method === 'reviews.submit')).toHaveLength(1);
  });

  it('keeps a text of the agent and a rejection that arrived while the review went out', async () => {
    const view = reviewView({
      proposedReview: proposal('Two concerns.', 1),
      comments: [suggestion()],
    });
    let sent = false;
    const { user, client } = show(view, {
      'reviews.get': () => (sent ? new Promise<View>(() => {}) : view),
      'reviews.submit': () => {
        sent = true;
        client.setQueryData<View>(keys.review('s1'), {
          ...view,
          proposedReview: proposal('One more concern.', 2),
          comments: [suggestion({ state: 'rejected' })],
        });
        return { submitted: 0, reviewId: null };
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Submit review…' }));
    await user.click(screen.getByRole('menuitem', { name: /^Comment/ }));
    await user.click(await screen.findByRole('button', { name: /^Continue your review/ }));
    expect(await screen.findByText('One more concern.')).toBeVisible();
    expect(screen.getByText(/Ready to send: the overall comment/)).toBeVisible();
    expect(screen.queryByText('Two concerns.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeVisible();
  });

  it('deletes an accepted suggestion on an older daemon, which cannot reject it', async () => {
    const { overall: _none, ...older } = reviewView({
      comments: [suggestion({ state: 'draft' }), suggestion({ id: 3 })],
    });
    const { user, request } = show(older, { 'reviews.updateComment': () => null });
    expect(await screen.findAllByRole('button', { name: 'Reject' })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Delete' }));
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
    expect(await screen.findByText('Rejected')).toBeVisible();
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
    await user.click(within(screen.getByRole('article')).getByRole('button', { name: 'Edit' }));
    expect(submit).toHaveAttribute('aria-disabled', 'false');
    await user.type(screen.getByRole('textbox', { name: 'Comment text' }), ' Please.');
    await user.click(submit);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByText(/You have a text that is not saved/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(submit).toHaveAttribute('aria-disabled', 'false');
  });
});

describe('ReviewsView overall comment', () => {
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
    const submit = await screen.findByRole('button', { name: 'Submit review…' });
    if (button === 'Save') {
      await user.click(screen.getByRole('button', { name: 'Edit' }));
      await user.type(screen.getByRole('textbox', { name: 'Overall comment' }), ' More.');
    }
    await user.click(screen.getByRole('button', { name: button }));
    await waitFor(() => expect(saved).toBe(true));
    expect(submit).toHaveAttribute('aria-disabled', 'true');
    read();
    await waitFor(() => expect(submit).toHaveAttribute('aria-disabled', 'false'));
    expect(screen.getByText('New.')).toBeVisible();
  });

  it('holds the field, Cancel and Submit while an unchanged text is saved', async () => {
    let done!: () => void;
    const { user } = show(
      reviewView({ overall: { body: 'Mine.', event: null, by: 'you', at: 1, head, base } }),
      { 'reviews.setOverall': () => new Promise<null>((resolve) => (done = () => resolve(null))) },
    );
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
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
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
    const section = await screen.findByRole('region', { name: 'Overall comment' });
    const submit = screen.getByRole('button', { name: 'Submit review…' });
    await user.click(within(section).getByRole('button', { name: 'Edit' }));
    const field = within(section).getByRole('textbox');
    await user.clear(field);
    await user.type(field, 'New.');
    await user.click(within(section).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(submit).toHaveAttribute('aria-disabled', 'true'));
    const before = reads;
    await user.click(within(await card(/line 5/)).getByRole('button', { name: 'Accept' }));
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
    show(older);
    const section = await screen.findByRole('region', { name: 'Overall comment' });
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
    show(older);
    expect(
      await screen.findByText(/cannot discuss a comment\. Run sessionhub daemon stop/),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Discuss' })).toBeNull();
  });

  it('edits the text of the agent, and names the proposal that it started from', async () => {
    const { user, request, client } = show(
      reviewView({ proposedReview: proposal('Too slow.', 7) }),
      setOverall,
    );
    const section = await screen.findByRole('region', { name: 'Overall comment' });
    expect(section).toHaveTextContent(/Written by Claude/);
    await user.click(within(section).getByRole('button', { name: 'Edit' }));
    const field = within(section).getByRole('textbox', { name: 'Overall comment' });
    expect(field).toHaveValue('Too slow.');
    await user.type(field, ' Cache it.');
    // A newer proposal arrives while the owner writes.
    client.setQueryData(
      ['reviews', 's1'],
      reviewView({ head: 'newer', proposedReview: proposal('All good.', 8) }),
    );
    await user.click(within(section).getByRole('button', { name: 'Save' }));
    expect(request).toHaveBeenCalledWith('reviews.setOverall', {
      sessionId: 's1',
      body: 'Too slow. Cache it.',
      replaces: 'Too slow.',
      head,
      base,
      proposal: 7,
    });
    await waitFor(() => expect(section).toHaveFocus());
  });

  it('sends no waiting text of the agent in place of one that the owner removed', async () => {
    show(
      reviewView({
        overall: { body: '', event: null, by: 'you', at: 1, head, base },
        proposedReview: proposal('All good.', 8),
      }),
    );
    const section = await screen.findByRole('region', { name: 'Overall comment' });
    expect(section).toHaveTextContent('No overall comment yet.');
    const newer = within(section).getByRole('group', { name: 'Newer text by Claude' });
    expect(within(newer).getByRole('button', { name: 'Use this text' })).toBeVisible();
    expect(screen.getByText('Nothing to send yet.')).toBeVisible();
  });

  it('says that the pull request changed when only its base moved since the text', async () => {
    show(
      reviewView({
        overall: { body: 'Mine.', event: null, by: 'you', at: 1, head, base: 'older' },
      }),
    );
    const section = await screen.findByRole('region', { name: 'Overall comment' });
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
    const section = await screen.findByRole('region', { name: 'Overall comment' });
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
    const section = within(await screen.findByRole('region', { name: 'Overall comment' }));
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
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await user.type(screen.getByRole('textbox', { name: 'Overall comment' }), ' More.');
    act(() => {
      client.setQueryData(keys.review('s1'), reviewView());
    });
    expect(await screen.findByText(/The text was removed while you edited it/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(request).toHaveBeenCalledWith(
      'reviews.setOverall',
      expect.objectContaining({ body: 'All good. More.', replaces: '' }),
    );
  });

  it('says that the overall comment was removed during an edit, and names that in the save', async () => {
    const mine = { body: 'Mine.', event: null, by: 'you', at: 1, head, base } as const;
    const { user, request, client } = show(reviewView({ overall: mine }), setOverall);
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

  it('keeps a text that the owner writes apart from the use of a newer one', async () => {
    const { user, request } = show(
      reviewView({
        overall: { body: 'Mine.', event: null, by: 'you', at: 1, head, base },
        proposedReview: proposal('All good.', 8),
      }),
      { 'reviews.useProposedOverall': () => new Promise<null>(() => {}) },
    );
    const use = await screen.findByRole('button', { name: 'Use this text' });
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

describe('ReviewsView discussions', () => {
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
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    const article = await card(/line 5/);
    await user.click(within(article).getByRole('button', { name: /^Discuss/ }));
    return within(article);
  };

  it('sends a question about a comment to the agent, and offers no update before an answer', async () => {
    const { user, request } = show(reviewView({ comments: [suggestion()] }), {
      'threads.create': () => discussion([]),
    });
    const article = await open(user);
    expect(article.queryByRole('button', { name: 'Update the comment' })).toBeNull();
    await user.type(article.getByRole('textbox'), 'Is it worth it?{Enter}');
    expect(request).toHaveBeenCalledWith(
      'threads.create',
      expect.objectContaining({ body: 'Is it worth it?', about: { kind: 'comment', id: 2 } }),
    );
  });

  it('keeps a message that is not sent when the owner folds the discussion', async () => {
    const { user } = show(reviewView({ comments: [suggestion()] }));
    const article = await open(user);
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
    const article = within(await card(/line 5/));
    await user.click(article.getByRole('button', { name: 'Accept' }));
    expect(await article.findByText('Newer.')).toBeVisible();
    expect(article.getByText('The text changed since you read it.')).toBeVisible();
  });

  it('asks the agent to update the comment once it answered', async () => {
    const { user, request } = show(
      reviewView({ comments: [suggestion()], threads: [discussion(answered)] }),
      { 'threads.create': () => discussion(answered) },
    );
    const article = await open(user);
    expect(article.getByRole('button', { name: 'Discuss (2)' })).toBeVisible();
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
    const article = await open(user);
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
    const section = within(await screen.findByRole('region', { name: 'Overall comment' }));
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
    const { user } = show(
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
    const article = await open(user);
    expect(article.getByRole('button', { name: 'Update the comment' })).toBeVisible();
  });

  it('keeps an unsent message and the focus when the owner edits the comment', async () => {
    const { user } = show(
      reviewView({ comments: [suggestion()], threads: [discussion(answered)] }),
    );
    const article = await open(user);
    await user.type(article.getByRole('textbox'), 'Half a mess');
    await user.click(article.getByRole('button', { name: 'Edit' }));
    expect(article.getByRole('textbox', { name: 'Comment text' })).toHaveFocus();
    await user.click(article.getByRole('button', { name: 'Cancel' }));
    expect(article.getByRole('textbox')).toHaveValue('Half a mess');
    expect(article.getByRole('textbox')).not.toHaveFocus();
  });

  it('shows an update that arrives during an edit, and names it in the save', async () => {
    const comment = suggestion({ body: 'Old.' });
    const { user, request, client } = show(reviewView({ comments: [comment] }), {
      'reviews.updateComment': () => suggestion({ body: 'Old. Mine.', state: 'draft' }),
    });
    const article = within(await card(/line 5/));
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
    await user.click(article.getByRole('button', { name: 'Save and accept' }));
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
    expect(within(await card(/line 5/)).queryByRole('button', { name: 'Discuss' })).toBeNull();
  });
});

describe('ReviewsView suggestions', () => {
  it('asks the agent for the first suggestions', async () => {
    const { user, request } = show(reviewView(), { 'reviews.propose': () => true });
    expect(await screen.findByText('Let Claude review this pull request')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Suggest comments' }));
    expect(request).toHaveBeenCalledWith('reviews.propose', { sessionId: 's1' });
  });

  it('says so when the agent does not run', async () => {
    const { user } = show(reviewView(), { 'reviews.propose': () => false });
    await user.click(await screen.findByRole('button', { name: 'Suggest comments' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Claude is not running.');
  });

  it.each([
    [{ state: 'asked' as const, at: 1, found: 0 }, /Claude is reviewing this pull request/],
    [{ state: 'done' as const, at: 1, found: 0 }, /found nothing new/],
    [{ state: 'done' as const, at: 1, found: 2 }, /adds only what is not here yet/],
  ])('says what came of the request %o', async (suggestions, text) => {
    show(reviewView({ proposedOnce: true, suggestions }));
    expect(await screen.findByRole('region', { name: 'Suggestions' })).toHaveTextContent(text);
  });
});
