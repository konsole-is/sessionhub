import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RpcError, type ReviewView as View } from '@sessionhub/protocol';
import type { Move } from '../../keys/focus-map.ts';
import { claimMove } from '../../keys/FocusZones.tsx';
import { installBridge } from '../../test/bridge.ts';
import { diffFile, fileContent, thread, workspace } from '../../test/changes.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { hostThread, reviewComment, reviewPullRequest, reviewView } from '../../test/reviews.ts';
import { ReviewView } from './ReviewView.tsx';

type Handlers = Parameters<typeof installBridge>[0];

/** Answers reviews.get with `view` and reviews.readFile with retry.go, plus `more`. */
const bridge = (view: View, more: Handlers = {}) =>
  installBridge({
    'reviews.get': () => view,
    'reviews.readFile': () => ({ content: fileContent }),
    ...more,
  });

const show = () => renderWithQueries(<ReviewView sessionId="s1" />);

describe('ReviewView header', () => {
  it('names the pull request, its author, the short head and the size of the change', async () => {
    bridge(reviewView());
    show();
    const header = await screen.findByRole('region', { name: 'Review' });
    expect(header).toHaveTextContent('Review #171 Retry restores that fail');
    expect(header).toHaveTextContent('dana');
    expect(header).toHaveTextContent('0123456');
    expect(header).toHaveTextContent('1 change · 1 file');
  });

  it('counts the drafts that are not outdated on the Submit button', async () => {
    bridge(
      reviewView({
        comments: [
          reviewComment({ id: 1 }),
          reviewComment({ id: 2, outdated: true }),
          reviewComment({ id: 3, state: 'proposed', origin: 'agent' }),
          reviewComment({ id: 4, toLine: 5 }),
        ],
      }),
    );
    show();
    expect(
      await screen.findByRole('button', { name: 'Submit review · 2 comments' }),
    ).toBeInTheDocument();
  });

  it('sends the chosen verdict, the review text and the head that the owner reviewed', async () => {
    const { request } = bridge(reviewView(), { 'reviews.submit': () => ({ submitted: 0 }) });
    show();
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Verdict' }), 'approve');
    await user.type(screen.getByRole('textbox', { name: 'Review text' }), 'Looks good');
    await user.click(screen.getByRole('button', { name: /^Submit review/ }));
    expect(request).toHaveBeenCalledWith('reviews.submit', {
      sessionId: 's1',
      event: 'approve',
      body: 'Looks good',
      head: '0123456789abcdef',
      base: 'fedcba9876543210',
    });
  });

  it('says that new commits arrived and reads the review again when Submit is outdated', async () => {
    let gets = 0;
    installBridge({
      'reviews.get': () => {
        gets += 1;
        return reviewView();
      },
      'reviews.readFile': () => ({ content: fileContent }),
      'reviews.submit': () => {
        throw new RpcError('The pull request has a new head.', 'outdated');
      },
    });
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Submit review/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'New commits arrived on the pull request. Look at them, then submit again.',
    );
    await waitFor(() => expect(gets).toBe(2));
  });

  it('shows the message of a pending review on GitHub', async () => {
    const message =
      'You have a pending review on this pull request on GitHub. Submit or discard it there first.';
    bridge(reviewView(), {
      'reviews.submit': () => {
        throw new RpcError(message, 'pending_review');
      },
    });
    show();
    await userEvent.setup().click(await screen.findByRole('button', { name: /^Submit review/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
  });

  it('offers only Comment for the owner’s own pull request', async () => {
    bridge(reviewView({ pullRequest: reviewPullRequest({ isOwn: true }) }));
    show();
    const verdict = await screen.findByRole('combobox', { name: 'Verdict' });
    expect(
      within(verdict)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Comment']);
  });

  it('turns Submit off for a merged pull request and says why', async () => {
    bridge(reviewView({ pullRequest: reviewPullRequest({ state: 'merged' }) }));
    show();
    expect(await screen.findByRole('button', { name: /^Submit review/ })).toBeDisabled();
    expect(
      screen.getByText('This pull request is merged. You cannot submit a review.'),
    ).toBeVisible();
  });

  it('asks the review session to propose comments, and to propose again after the first time', async () => {
    const { request } = bridge(reviewView(), { 'reviews.propose': () => true });
    const { client } = show();
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'Propose comments for the whole PR' }),
    );
    expect(request).toHaveBeenCalledWith('reviews.propose', { sessionId: 's1' });
    bridge(reviewView({ proposedOnce: true }));
    await client.invalidateQueries();
    expect(await screen.findByRole('button', { name: 'Propose again' })).toBeInTheDocument();
  });

  const proposal = (body: string, at: number) => ({
    proposedReview: {
      body,
      event: 'request_changes' as const,
      at,
      head: '0123456789abcdef',
      base: 'fedcba9876543210',
    },
  });

  it('fills the review text and the verdict from the proposal of the review session, and sends them', async () => {
    const { request } = bridge(reviewView(proposal('Two concerns.', 1)), {
      'reviews.submit': () => ({ submitted: 0 }),
    });
    show();
    expect(await screen.findByRole('textbox', { name: 'Review text' })).toHaveValue(
      'Two concerns.',
    );
    expect(screen.getByRole('combobox', { name: 'Verdict' })).toHaveValue('request_changes');
    expect(
      screen.getByText(
        'The review session proposed this text and verdict. Edit them before you submit.',
      ),
    ).toBeVisible();
    await userEvent.setup().click(screen.getByRole('button', { name: /^Submit review/ }));
    expect(request).toHaveBeenCalledWith('reviews.submit', {
      sessionId: 's1',
      event: 'request_changes',
      body: 'Two concerns.',
      head: '0123456789abcdef',
      base: 'fedcba9876543210',
    });
  });

  it('fills the box with a proposal that arrived while a Submit went out', async () => {
    let finish!: (value: { submitted: number }) => void;
    bridge(reviewView(proposal('Two concerns.', 1)), {
      'reviews.submit': () => new Promise((resolve) => (finish = resolve)),
    });
    const { client } = show();
    const text = await screen.findByRole('textbox', { name: 'Review text' });
    await waitFor(() => expect(text).toHaveValue('Two concerns.'));
    await userEvent.setup().click(screen.getByRole('button', { name: /^Submit review/ }));
    bridge(reviewView(proposal('One concern left.', 2)), {
      'reviews.submit': () => ({ submitted: 0 }),
    });
    await client.invalidateQueries();
    await waitFor(() => expect(text).toHaveValue('One concern left.'));
    finish({ submitted: 0 });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Verdict' })).toBeEnabled());
    expect(text).toHaveValue('One concern left.');
    expect(screen.getByRole('combobox', { name: 'Verdict' })).toHaveValue('request_changes');
  });

  it('empties the box after a Submit of the proposal that it holds', async () => {
    bridge(reviewView(proposal('Two concerns.', 1)), {
      'reviews.submit': () => ({ submitted: 0 }),
    });
    show();
    const text = await screen.findByRole('textbox', { name: 'Review text' });
    await waitFor(() => expect(text).toHaveValue('Two concerns.'));
    await userEvent.setup().click(screen.getByRole('button', { name: /^Submit review/ }));
    await waitFor(() => expect(text).toHaveValue(''));
    expect(screen.getByRole('combobox', { name: 'Verdict' })).toHaveValue('comment');
  });

  it('replaces an untouched proposal with a newer one', async () => {
    bridge(reviewView(proposal('Two concerns.', 1)));
    const { client } = show();
    const text = await screen.findByRole('textbox', { name: 'Review text' });
    bridge(reviewView(proposal('One concern left.', 2)));
    await client.invalidateQueries();
    await waitFor(() => expect(text).toHaveValue('One concern left.'));
  });

  it('keeps the text that the owner wrote when a proposal arrives', async () => {
    bridge(reviewView());
    const { client } = show();
    const user = userEvent.setup();
    const text = await screen.findByRole('textbox', { name: 'Review text' });
    await user.type(text, 'My own words');
    bridge(reviewView(proposal('Two concerns.', 1)));
    await client.invalidateQueries();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(text).toHaveValue('My own words');
    expect(screen.getByRole('combobox', { name: 'Verdict' })).toHaveValue('comment');
  });

  it('empties an untouched proposal once new commits retract it', async () => {
    bridge(reviewView(proposal('Approve.', 1)));
    const { client } = show();
    const text = await screen.findByRole('textbox', { name: 'Review text' });
    await waitFor(() => expect(text).toHaveValue('Approve.'));
    bridge(reviewView({ proposedReview: null }));
    await client.invalidateQueries();
    await waitFor(() => expect(text).toHaveValue(''));
    expect(screen.getByRole('combobox', { name: 'Verdict' })).toHaveValue('comment');
  });

  it('locks the verdict and the text while a Submit goes out', async () => {
    let finish!: (value: { submitted: number }) => void;
    bridge(reviewView(), {
      'reviews.submit': () => new Promise((resolve) => (finish = resolve)),
    });
    show();
    const user = userEvent.setup();
    const text = await screen.findByRole('textbox', { name: 'Review text' });
    await user.type(text, 'Looks good.');
    await user.click(screen.getByRole('button', { name: /^Submit review/ }));
    expect(screen.getByRole('combobox', { name: 'Verdict' })).toBeDisabled();
    expect(text).toHaveAttribute('readonly');
    finish({ submitted: 0 });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Verdict' })).toBeEnabled());
    expect(text).not.toHaveAttribute('readonly');
  });

  it('keeps a verdict that the owner chose without text when a proposal arrives', async () => {
    bridge(reviewView());
    const { client } = show();
    const verdict = await screen.findByRole('combobox', { name: 'Verdict' });
    await userEvent.setup().selectOptions(verdict, 'approve');
    bridge(reviewView(proposal('Two concerns.', 1)));
    await client.invalidateQueries();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(verdict).toHaveValue('approve');
    expect(screen.getByRole('textbox', { name: 'Review text' })).toHaveValue('');
  });

  it('keeps a proposal that the owner cleared when a newer one arrives', async () => {
    bridge(reviewView(proposal('Two concerns.', 1)));
    const { client } = show();
    const text = await screen.findByRole('textbox', { name: 'Review text' });
    await waitFor(() => expect(text).toHaveValue('Two concerns.'));
    await userEvent.setup().clear(text);
    bridge(reviewView(proposal('One concern left.', 2)));
    await client.invalidateQueries();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(text).toHaveValue('');
  });
});

describe('ReviewView files', () => {
  it('reads files at the pinned commits with reviews.readFile', async () => {
    const { request } = bridge(reviewView());
    show();
    expect(await screen.findByRole('button', { name: 'Select line 5' })).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith('reviews.readFile', {
      sessionId: 's1',
      path: 'retry.go',
      side: 'head',
      at: '0123456789abcdef',
    });
    expect(request).not.toHaveBeenCalledWith('files.read', expect.anything());
  });

  it('counts suggestions, comments of the owner and open conversations apart', async () => {
    bridge(
      reviewView({
        comments: [
          reviewComment({ id: 1, state: 'proposed', origin: 'agent' }),
          reviewComment({ id: 2, state: 'proposed', origin: 'agent', toLine: 5 }),
          reviewComment({ id: 3 }),
          reviewComment({ id: 4, replyTo: 'PRRT_1' }),
          reviewComment({ id: 5, toLine: 6 }),
        ],
        threads: [
          thread({ id: 1 }),
          thread({ id: 2, resolved: true }),
          // A question about the whole pull request is about no file.
          thread({ id: 3, fromLine: null, toLine: null }),
        ],
      }),
    );
    show();
    const nav = await screen.findByRole('navigation', { name: 'Changed files' });
    expect(
      within(nav).getByRole('button', {
        name: /1 open conversation with the agent.*2 suggestions to decide.*3 comments in your review/,
      }),
    ).toBeVisible();
  });

  it('keeps the width of the file list for the next time', async () => {
    bridge(reviewView());
    const { unmount } = show();
    const user = userEvent.setup();
    const handle = await screen.findByRole('separator', { name: 'File list width' });
    const before = Number(handle.getAttribute('aria-valuenow'));
    handle.focus();
    await user.keyboard('{ArrowRight}');
    expect(handle).toHaveAttribute('aria-valuenow', String(before + 16));
    unmount();
    show();
    expect(await screen.findByRole('separator', { name: 'File list width' })).toHaveAttribute(
      'aria-valuenow',
      String(before + 16),
    );
  });

  it('marks every line of a comment with its kind, a suggestion before the rest', async () => {
    bridge(
      reviewView({
        comments: [
          reviewComment({ id: 1, fromLine: 5, toLine: 6 }),
          reviewComment({ id: 2, toLine: 6, state: 'proposed', origin: 'agent' }),
          reviewComment({ id: 3, toLine: 20, outdated: true }),
        ],
        hostThreads: [
          hostThread({ line: 21 }),
          hostThread({ id: 'PRRT_2', line: 4, resolved: true }),
        ],
      }),
    );
    show();
    const kind = (line: number) =>
      screen
        .getByRole('button', { name: `Select line ${line}` })
        .closest('tr')!
        .getAttribute('data-comment-kind');
    await screen.findByRole('button', { name: 'Select line 5' });
    expect([4, 5, 6, 20, 21].map(kind)).toEqual([null, 'review', 'suggestion', null, 'host']);
  });

  it('marks the lines of a thread with a draft reply as a comment in the review', async () => {
    bridge(
      reviewView({
        hostThreads: [hostThread({ line: 5, resolved: true }), hostThread({ id: 'T2', line: 6 })],
        comments: [reviewComment({ replyTo: 'PRRT_1', toLine: null })],
      }),
    );
    show();
    const row = async (line: number) =>
      (await screen.findByRole('button', { name: `Select line ${line}` })).closest('tr');
    expect(await row(5)).toHaveAttribute('data-comment-kind', 'review');
    expect(await row(6)).toHaveAttribute('data-comment-kind', 'host');
  });

  it('says that a resolved thread is outdated too', async () => {
    bridge(reviewView({ hostThreads: [hostThread({ resolved: true, outdated: true })] }));
    show();
    const toggle = await screen.findByRole('button', { name: /resolved.*outdated/ });
    await userEvent.setup().click(toggle);
    expect(toggle).toHaveTextContent('outdated');
  });

  it('folds a resolved thread on GitHub to one line that opens', async () => {
    bridge(
      reviewView({
        hostThreads: [hostThread({ resolved: true })],
      }),
    );
    show();
    const thread = await screen.findByRole('group', { name: 'Thread on GitHub' });
    expect(within(thread).queryByRole('button', { name: 'Reply' })).not.toBeInTheDocument();
    const line = within(thread).getByRole('button', { name: /lee.*Why twenty retries.*1 comment/ });
    await userEvent.setup().click(line);
    expect(within(thread).getByRole('button', { name: 'Reply' })).toBeVisible();
  });

  it('shows the text of a comment as Markdown', async () => {
    bridge(
      reviewView({
        comments: [reviewComment({ body: 'Use `maxRetries` here.\nIt has a limit.' })],
        threads: [
          thread({
            messages: [
              {
                id: 1,
                threadId: 1,
                author: 'agent',
                authorName: 'agent',
                body: 'See `backoff`.',
                at: 1,
                fromTranscript: false,
                postedToHost: false,
              },
            ],
          }),
        ],
      }),
    );
    show();
    const code = await screen.findByText('maxRetries', { selector: 'code' });
    expect(code).toBeVisible();
    // GitHub shows a single line break of a comment too.
    expect(code.closest('p')!.querySelector('br')).toBeInTheDocument();
    expect(screen.getByText('backoff', { selector: 'code' })).toBeVisible();
  });

  it('filters the file list to the files that changed since the owner’s review', async () => {
    const base = reviewView();
    const files = ['retry.go', 'clock.go'].map((path) => ({
      ...base.workspace.changes[0]!.files[0]!,
      path,
    }));
    bridge(
      reviewView({
        reviewedHead: 'aaaa',
        changedSinceReview: ['clock.go'],
        workspace: {
          ...base.workspace,
          changes: [{ ...base.workspace.changes[0]!, files }],
        },
      }),
    );
    show();
    const nav = await screen.findByRole('navigation');
    expect(within(nav).getByText('retry.go')).toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Changed since your review (1)' }));
    expect(within(nav).queryByText('retry.go')).not.toBeInTheDocument();
    expect(within(nav).getByText('clock.go')).toBeInTheDocument();
  });
});

describe('ReviewView open file', () => {
  it('opens the first shown file when the filter hides the open one', async () => {
    const base = reviewView();
    const files = ['retry.go', 'clock.go'].map((path) => ({
      ...base.workspace.changes[0]!.files[0]!,
      path,
    }));
    bridge(
      reviewView({
        reviewedHead: 'aaaa',
        changedSinceReview: ['clock.go'],
        workspace: {
          ...base.workspace,
          diff: [diffFile(), diffFile({ path: 'clock.go' })],
          changes: [{ ...base.workspace.changes[0]!, files }],
        },
      }),
    );
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByTitle('retry.go'));
    expect(await screen.findByText('retry.go', { selector: 'code' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Changed since your review (1)' }));
    expect(await screen.findByText('clock.go', { selector: 'code' })).toBeInTheDocument();
    expect(screen.queryByText('retry.go', { selector: 'code' })).not.toBeInTheDocument();
  });
});

describe('ReviewView comments', () => {
  it('accepts a proposal as a draft', async () => {
    const { request } = bridge(
      reviewView({ comments: [reviewComment({ id: 7, state: 'proposed', origin: 'agent' })] }),
      { 'reviews.updateComment': () => reviewComment({ id: 7 }) },
    );
    show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Accept' }));
    expect(request).toHaveBeenCalledWith('reviews.updateComment', {
      sessionId: 's1',
      id: 7,
      action: 'accept',
    });
  });

  it('hides a proposal once the daemon rejects it', async () => {
    const { request } = bridge(
      reviewView({
        comments: [
          reviewComment({ id: 7, state: 'proposed', origin: 'agent', body: 'Use a constant.' }),
        ],
      }),
      { 'reviews.updateComment': () => reviewComment({ id: 7, state: 'rejected' }) },
    );
    show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(screen.queryByText('Use a constant.')).not.toBeInTheDocument());
    expect(request).toHaveBeenCalledWith('reviews.updateComment', {
      sessionId: 's1',
      id: 7,
      action: 'reject',
    });
  });

  it('keeps a proposal and shows why when the reject fails', async () => {
    bridge(
      reviewView({
        comments: [
          reviewComment({ id: 7, state: 'proposed', origin: 'agent', body: 'Use a constant.' }),
        ],
      }),
      {
        'reviews.updateComment': () => {
          throw new Error('The daemon stopped');
        },
      },
    );
    show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Reject' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The daemon stopped');
    expect(screen.getByText('Use a constant.')).toBeInTheDocument();
  });

  it('saves an edited proposal with one edit, which the daemon makes a draft', async () => {
    const { request } = bridge(
      reviewView({
        comments: [reviewComment({ id: 7, state: 'proposed', origin: 'agent', body: 'Old' })],
      }),
      { 'reviews.updateComment': () => reviewComment({ id: 7 }) },
    );
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const field = screen.getByRole('textbox', { name: 'Comment text' });
    await user.clear(field);
    await user.type(field, 'New');
    await user.click(screen.getByRole('button', { name: 'Save and accept' }));
    const updates = request.mock.calls.filter(([method]) => method === 'reviews.updateComment');
    expect(updates).toEqual([
      ['reviews.updateComment', { sessionId: 's1', id: 7, action: 'edit', body: 'New' }],
    ]);
  });

  it('deletes a draft', async () => {
    const { request } = bridge(reviewView({ comments: [reviewComment({ id: 3 })] }), {
      'reviews.updateComment': () => null,
    });
    show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Delete' }));
    expect(request).toHaveBeenCalledWith('reviews.updateComment', {
      sessionId: 's1',
      id: 3,
      action: 'delete',
    });
  });

  it('marks an outdated draft', async () => {
    bridge(reviewView({ comments: [reviewComment({ outdated: true })] }));
    show();
    expect(await screen.findByText('Outdated: the code changed')).toBeInTheDocument();
  });

  it('names the one line of a draft that has no first line', async () => {
    bridge(reviewView({ comments: [reviewComment({ fromLine: null, toLine: 20 })] }));
    show();
    expect(await screen.findByText('· Line 20')).toBeInTheDocument();
  });

  it('adds a draft comment on the selected lines at the pinned head', async () => {
    const { request } = bridge(reviewView(), {
      'reviews.addDraft': () => reviewComment({ toLine: 5 }),
    });
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
    await user.type(screen.getByRole('textbox', { name: 'Comment on line 5' }), 'Too short');
    await user.click(screen.getByRole('button', { name: 'Add draft comment' }));
    expect(request).toHaveBeenCalledWith('reviews.addDraft', {
      sessionId: 's1',
      path: 'retry.go',
      fromLine: null,
      toLine: 5,
      head: '0123456789abcdef',
      body: 'Too short',
      origin: 'you',
    });
  });

  it('offers a draft comment on context lines of a hunk, and no note', async () => {
    bridge(reviewView());
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Select line 4' }));
    await user.type(screen.getByRole('textbox', { name: 'Comment on line 4' }), 'Context');
    expect(screen.getByRole('button', { name: 'Add draft comment' })).toBeEnabled();
    expect(
      screen.queryByText('GitHub takes review comments only on lines of the diff.'),
    ).not.toBeInTheDocument();
  });

  it('turns the draft comment off for lines outside the diff, and still asks the review session', async () => {
    const { request } = bridge(reviewView(), { 'threads.create': () => thread() });
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Whole file' }));
    await user.click(await screen.findByRole('button', { name: 'Select line 10' }));
    await user.type(screen.getByRole('textbox', { name: 'Comment on line 10' }), 'Why?');
    expect(screen.getByRole('button', { name: 'Add draft comment' })).toBeDisabled();
    expect(
      screen.getByText('GitHub takes review comments only on lines of the diff.'),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Ask the review session' }));
    expect(request).toHaveBeenCalledWith(
      'threads.create',
      expect.objectContaining({ path: 'retry.go', fromLine: 10, toLine: 10 }),
    );
    expect(request).not.toHaveBeenCalledWith('reviews.addDraft', expect.anything());
  });

  it('asks the review session about the selected lines in a private thread', async () => {
    const { request } = bridge(reviewView(), { 'threads.create': () => thread() });
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
    await user.type(screen.getByRole('textbox', { name: 'Comment on line 5' }), 'Why?');
    await user.click(screen.getByRole('button', { name: 'Ask the review session' }));
    expect(request).toHaveBeenCalledWith('threads.create', {
      sessionId: 's1',
      root: '/work/widgets-api',
      path: 'retry.go',
      fromLine: 5,
      toLine: 5,
      body: 'Why?',
      head: '0123456789abcdef',
    });
  });

  it('marks a file reviewed at the pinned head', async () => {
    const { request } = bridge(reviewView(), { 'files.setReviewed': () => null });
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('checkbox', { name: 'Reviewed' }));
    expect(request).toHaveBeenCalledWith('files.setReviewed', {
      sessionId: 's1',
      root: '/work/widgets-api',
      path: 'retry.go',
      reviewed: true,
      head: '0123456789abcdef',
      base: 'fedcba9876543210',
    });
  });

  it('unticks Reviewed when the review read after the mark still says not reviewed', async () => {
    bridge(reviewView(), { 'files.setReviewed': () => null });
    show();
    const box = await screen.findByRole('checkbox', { name: 'Reviewed' });
    await userEvent.setup().click(box);
    await waitFor(() => expect(box).not.toBeChecked());
  });

  it('reads the review again when a Reviewed click comes after a new head', async () => {
    let gets = 0;
    installBridge({
      'reviews.get': () => {
        gets += 1;
        return reviewView();
      },
      'reviews.readFile': () => ({ content: fileContent }),
      'files.setReviewed': () => {
        throw new RpcError('The pinned head moved.', 'outdated');
      },
    });
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('checkbox', { name: 'Reviewed' }));
    await waitFor(() => expect(gets).toBe(2));
  });

  it('reads the review again when a question about lines comes after a new head', async () => {
    let gets = 0;
    installBridge({
      'reviews.get': () => {
        gets += 1;
        return reviewView();
      },
      'reviews.readFile': () => ({ content: fileContent }),
      'threads.create': () => {
        throw new RpcError('The pinned head moved.', 'outdated');
      },
    });
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
    await user.type(screen.getByRole('textbox', { name: 'Comment on line 5' }), 'Why?');
    await user.click(screen.getByRole('button', { name: 'Ask the review session' }));
    expect(
      await screen.findByText('New commits arrived on the pull request. Pick the lines again.'),
    ).toBeVisible();
    await waitFor(() => expect(gets).toBe(2));
  });

  it('labels a private thread and turns its answer into a draft', async () => {
    const answer = thread({
      id: 4,
      fromLine: 20,
      toLine: 20,
      messages: [
        {
          id: 1,
          threadId: 4,
          author: 'you',
          authorName: 'you',
          body: 'Is this safe?',
          at: 0,
          postedToHost: false,
          fromTranscript: false,
        },
        {
          id: 2,
          threadId: 4,
          author: 'agent',
          authorName: 'agent',
          body: 'It retries without a limit.',
          at: 1,
          postedToHost: false,
          fromTranscript: false,
        },
      ],
    });
    const draft = reviewComment({ id: 9, body: 'It retries without a limit.', origin: 'answer' });
    const { request } = bridge(reviewView({ threads: [answer] }), {
      'reviews.addDraft': () => draft,
    });
    const { client } = show();
    expect(await screen.findByText('Private to you')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Turn into a comment' }));
    expect(request).toHaveBeenCalledWith('reviews.addDraft', {
      sessionId: 's1',
      path: 'retry.go',
      fromLine: null,
      toLine: 20,
      head: '0123456789abcdef',
      body: 'It retries without a limit.',
      origin: 'answer',
    });
    // The daemon reports the new draft, which opens for editing.
    bridge(reviewView({ threads: [answer], comments: [draft] }));
    await client.invalidateQueries();
    expect(await screen.findByRole('textbox', { name: 'Comment text' })).toHaveValue(
      'It retries without a limit.',
    );
  });

  it('marks a private thread whose code changed as outdated, and offers no comment from it', async () => {
    const outdated = thread({
      id: 4,
      fromLine: 20,
      toLine: 20,
      outdated: true,
      messages: [
        {
          id: 2,
          threadId: 4,
          author: 'agent',
          authorName: 'agent',
          body: 'It retries without a limit.',
          at: 1,
          postedToHost: false,
          fromTranscript: false,
        },
      ],
    });
    bridge(reviewView({ threads: [outdated] }));
    show();
    expect(await screen.findByText('Outdated: the code changed')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Turn into a comment' })).not.toBeInTheDocument();
  });

  it('shows a host thread under its line and replies to it with a draft', async () => {
    const { request } = bridge(reviewView({ hostThreads: [hostThread()] }), {
      'reviews.addDraft': () => reviewComment({ replyTo: 'PRRT_1' }),
    });
    show();
    expect(await screen.findByText('Why twenty retries?')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Reply' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Reply to lee' }),
      'It is the default.{Enter}',
    );
    expect(request).toHaveBeenCalledWith('reviews.addDraft', {
      sessionId: 's1',
      replyTo: 'PRRT_1',
      body: 'It is the default.',
      origin: 'you',
    });
  });

  it('shows a draft reply inside its host thread', async () => {
    bridge(
      reviewView({
        hostThreads: [hostThread()],
        comments: [reviewComment({ replyTo: 'PRRT_1', body: 'It is the default.' })],
      }),
    );
    show();
    const reply = await screen.findByText('It is the default.');
    expect(reply.closest('[data-host-thread]')).not.toBeNull();
  });

  it('asks about the whole pull request on the first file, without lines', async () => {
    const { request } = bridge(reviewView(), { 'threads.create': () => thread() });
    show();
    const field = await screen.findByRole('textbox', {
      name: 'Ask the review session about the whole pull request',
    });
    await userEvent.setup().type(field, 'What is the risk?{Enter}');
    expect(request).toHaveBeenCalledWith('threads.create', {
      sessionId: 's1',
      root: '/work/widgets-api',
      path: 'retry.go',
      fromLine: null,
      toLine: null,
      body: 'What is the risk?',
    });
  });
});

describe('ReviewView after a new head', () => {
  it('reads the files again at the new head, also when only the review refetched', async () => {
    let view = reviewView();
    const reads: string[] = [];
    installBridge({
      'reviews.get': () => view,
      'reviews.readFile': () => {
        reads.push(view.head);
        return { content: fileContent };
      },
    });
    const { client } = show();
    await screen.findByRole('button', { name: 'Select line 5' });
    view = reviewView({ head: 'bbbb' });
    await client.invalidateQueries({ queryKey: ['reviews', 's1'] });
    await waitFor(() => expect(reads).toEqual(['0123456789abcdef', 'bbbb']));
  });

  it('reads the review again when the daemon pinned another commit than the view read', async () => {
    let gets = 0;
    installBridge({
      'reviews.get': () => {
        gets += 1;
        return reviewView();
      },
      'reviews.readFile': () => {
        throw new RpcError('The review has a new head.', 'outdated');
      },
    });
    show();
    await waitFor(() => expect(gets).toBeGreaterThanOrEqual(2));
  });

  it('drops the selected lines and the form text when a new head arrives', async () => {
    let view = reviewView();
    bridge(view, { 'reviews.get': () => view });
    const { client } = show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Select line 5' }));
    await user.type(screen.getByRole('textbox', { name: 'Comment on line 5' }), 'Too short');
    view = reviewView({ head: 'bbbb' });
    await client.invalidateQueries({ queryKey: ['reviews', 's1'] });
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: 'Comment on line 5' })).not.toBeInTheDocument(),
    );
  });
});

describe('ReviewView questions about the whole pull request', () => {
  it('shows the questions also when the diff is empty, without a field for a new one', async () => {
    bridge(
      reviewView({
        workspace: workspace({ diff: [], changes: [] }),
        threads: [
          thread({
            id: 9,
            path: 'gone.go',
            fromLine: null,
            toLine: null,
            messages: [
              {
                id: 1,
                threadId: 9,
                author: 'you',
                authorName: 'you',
                body: 'Where did it go?',
                at: 0,
                postedToHost: false,
                fromTranscript: false,
              },
            ],
          }),
        ],
      }),
    );
    show();
    const bottom = await screen.findByRole('region', { name: 'Questions about the pull request' });
    expect(within(bottom).getByText('Where did it go?')).toBeInTheDocument();
    expect(
      screen.queryByRole('textbox', {
        name: 'Ask the review session about the whole pull request',
      }),
    ).not.toBeInTheDocument();
  });

  const twoFiles = () => {
    const base = reviewView();
    const files = ['b.go', 'a.go'].map((path) => ({
      ...base.workspace.changes[0]!.files[0]!,
      path,
    }));
    return {
      ...base.workspace,
      diff: [diffFile({ path: 'b.go' }), diffFile({ path: 'a.go' })],
      changes: [{ ...base.workspace.changes[0]!, files }],
    };
  };

  it('asks on the first path of the diff in path order, whatever the grouping', async () => {
    const { request } = bridge(reviewView({ workspace: twoFiles() }), {
      'threads.create': () => thread(),
    });
    show();
    const field = await screen.findByRole('textbox', {
      name: 'Ask the review session about the whole pull request',
    });
    await userEvent.setup().type(field, 'What is the risk?{Enter}');
    expect(request).toHaveBeenCalledWith(
      'threads.create',
      expect.objectContaining({ path: 'a.go', fromLine: null, toLine: null }),
    );
  });

  it('shows the private threads of a file that became binary, with its path', async () => {
    bridge(
      reviewView({
        workspace: workspace({ diff: [diffFile({ binary: true, hunks: [] })] }),
        threads: [
          thread({
            id: 3,
            fromLine: 20,
            toLine: 20,
            messages: [
              {
                id: 1,
                threadId: 3,
                author: 'you',
                authorName: 'you',
                body: 'Why the loop?',
                at: 0,
                postedToHost: false,
                fromTranscript: false,
              },
            ],
          }),
        ],
      }),
    );
    show();
    const bottom = await screen.findByRole('region', { name: 'Questions about the pull request' });
    expect(within(bottom).getByText('Why the loop?')).toBeInTheDocument();
    expect(within(bottom).getByText(/now a binary file/)).toBeInTheDocument();
  });

  it('shows no path for a question about the whole pull request when the first file is binary', async () => {
    bridge(
      reviewView({
        workspace: workspace({ diff: [diffFile({ binary: true, hunks: [] })] }),
        threads: [thread({ id: 3, fromLine: null, toLine: null })],
      }),
    );
    show();
    const bottom = await screen.findByRole('region', { name: 'Questions about the pull request' });
    expect(bottom.querySelector('#thread-3')).not.toBeNull();
    expect(within(bottom).queryByText(/now a binary file/)).not.toBeInTheDocument();
  });

  it('shows the questions without lines on that path, and the threads of files that left the diff', async () => {
    const asked = (id: number, path: string, line: number | null, body: string) =>
      thread({
        id,
        path,
        fromLine: line,
        toLine: line,
        messages: [
          {
            id,
            threadId: id,
            author: 'you',
            authorName: 'you',
            body,
            at: 0,
            postedToHost: false,
            fromTranscript: false,
          },
        ],
      });
    bridge(
      reviewView({
        workspace: twoFiles(),
        threads: [
          asked(1, 'a.go', null, 'Is this safe to merge?'),
          asked(2, 'gone.go', 3, 'Why was this file removed?'),
          asked(3, 'b.go', null, 'What does this file do?'),
        ],
      }),
    );
    show();
    const bottom = await screen.findByRole('region', { name: 'Questions about the pull request' });
    expect(within(bottom).getByText('Is this safe to merge?')).toBeInTheDocument();
    expect(within(bottom).getByText('Why was this file removed?')).toBeInTheDocument();
    expect(within(bottom).queryByText('What does this file do?')).not.toBeInTheDocument();
    // b.go is the open file: its whole-file question shows above its code.
    expect(screen.getByText('What does this file do?')).toBeInTheDocument();
  });
});

describe('ReviewView comments on code that changed', () => {
  const region = () => screen.findByRole('region', { name: 'Comments on code that changed' });

  it('lists a draft whose file left the diff, with its actions', async () => {
    const { request } = bridge(
      reviewView({ comments: [reviewComment({ id: 5, path: 'gone.go', body: 'Keep this?' })] }),
      { 'reviews.updateComment': () => null },
    );
    show();
    const list = await region();
    expect(within(list).getByText('Keep this?')).toBeInTheDocument();
    expect(within(list).getByText('gone.go')).toBeInTheDocument();
    await userEvent.setup().click(within(list).getByRole('button', { name: 'Delete' }));
    expect(request).toHaveBeenCalledWith('reviews.updateComment', {
      sessionId: 's1',
      id: 5,
      action: 'delete',
    });
  });

  it('lists a proposal on a line past the end of the open file', async () => {
    bridge(
      reviewView({
        comments: [
          reviewComment({ id: 6, toLine: 99, state: 'proposed', origin: 'agent', body: 'Far' }),
        ],
      }),
    );
    show();
    const list = await region();
    expect(within(list).getByText('Far')).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'Accept' })).toBeInTheDocument();
  });

  it('lists a draft reply whose thread on GitHub is gone', async () => {
    bridge(reviewView({ comments: [reviewComment({ replyTo: 'PRRT_gone', body: 'Agreed.' })] }));
    show();
    expect(within(await region()).getByText('Agreed.')).toBeInTheDocument();
  });

  it('shows a thread on GitHub whose file left the diff, with its draft reply and Reply', async () => {
    const { request } = bridge(
      reviewView({
        hostThreads: [hostThread({ id: 'PRRT_2', path: 'gone.go' })],
        comments: [reviewComment({ replyTo: 'PRRT_2', path: 'gone.go', body: 'Still true.' })],
      }),
      { 'reviews.addDraft': () => reviewComment({ replyTo: 'PRRT_2' }) },
    );
    show();
    const list = await region();
    const block = within(list).getByText('Why twenty retries?').closest('[data-host-thread]')!;
    expect(block).not.toBeNull();
    expect(within(list).getByText(/no longer in the pull request/)).toBeInTheDocument();
    expect(within(block as HTMLElement).getByText('Still true.')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(within(block as HTMLElement).getByRole('button', { name: 'Reply' }));
    await user.type(screen.getByRole('textbox', { name: 'Reply to lee' }), 'More.{Enter}');
    expect(request).toHaveBeenCalledWith('reviews.addDraft', {
      sessionId: 's1',
      replyTo: 'PRRT_2',
      body: 'More.',
      origin: 'you',
    });
  });

  it('shows a thread on GitHub on a file that became binary', async () => {
    bridge(
      reviewView({
        workspace: workspace({ diff: [diffFile({ binary: true, hunks: [] })] }),
        hostThreads: [hostThread({ line: null })],
      }),
    );
    show();
    const list = await region();
    expect(within(list).getByText('Why twenty retries?')).toBeInTheDocument();
    expect(screen.getAllByText('Why twenty retries?')).toHaveLength(1);
    expect(within(list).getByText(/now a binary file/)).toBeInTheDocument();
  });

  it('lists a proposal on a file that became binary', async () => {
    bridge(
      reviewView({
        workspace: workspace({ diff: [diffFile({ binary: true, hunks: [] })] }),
        comments: [reviewComment({ state: 'proposed', origin: 'agent', body: 'On binary' })],
      }),
    );
    show();
    const list = await region();
    expect(within(list).getByText('On binary')).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'Reject' })).toBeInTheDocument();
  });

  it('has no such list when every comment has its line', async () => {
    bridge(reviewView({ comments: [reviewComment()] }));
    show();
    await screen.findByText('Name the constant.');
    expect(
      screen.queryByRole('region', { name: 'Comments on code that changed' }),
    ).not.toBeInTheDocument();
  });
});

describe('ReviewView tests of a file', () => {
  const filtered = (testChanged: boolean) => {
    const base = reviewView();
    const plain = base.workspace.changes[0]!.files[0]!;
    const link = {
      testPath: 'retry_test.go',
      notes: [],
      check: 'confirmed' as const,
      checkedAt: null,
    };
    const files = [
      { ...plain, path: 'retry.go', tests: [link] },
      { ...plain, path: 'clock.go' },
      ...(testChanged ? [{ ...plain, path: 'retry_test.go', role: 'test' as const }] : []),
    ];
    return reviewView({
      reviewedHead: 'aaaa',
      changedSinceReview: testChanged ? ['retry.go'] : ['clock.go'],
      workspace: {
        ...base.workspace,
        diff: files.map((file) => diffFile({ path: file.path })),
        changes: [{ ...base.workspace.changes[0]!, files }],
      },
    });
  };

  it('closes an open unchanged test when its code file leaves the view', async () => {
    bridge(filtered(false));
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Open the test code' }));
    expect(await screen.findByText('retry_test.go', { selector: 'code' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Changed since your review (1)' }));
    expect(await screen.findByText('clock.go', { selector: 'code' })).toBeInTheDocument();
    expect(screen.queryByText('retry_test.go', { selector: 'code' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Back to/ })).not.toBeInTheDocument();
  });

  it('turns the filter off to open a changed test that the filter hides', async () => {
    bridge(filtered(true));
    show();
    const user = userEvent.setup();
    const filter = await screen.findByRole('button', { name: 'Changed since your review (1)' });
    await user.click(filter);
    await user.click(await screen.findByRole('button', { name: 'Open the test code' }));
    expect(await screen.findByText('retry_test.go', { selector: 'code' })).toBeInTheDocument();
    expect(filter).toHaveAttribute('aria-pressed', 'false');
  });

  const withTest = () => {
    const base = reviewView();
    const code = {
      ...base.workspace.changes[0]!.files[0]!,
      tests: [
        {
          testPath: 'retry_test.go',
          notes: [],
          check: 'confirmed' as const,
          checkedAt: null,
        },
      ],
    };
    return { ...base.workspace, changes: [{ ...base.workspace.changes[0]!, files: [code] }] };
  };

  it('asks about lines of a linked test at the pinned head, and reads the review again after a new head', async () => {
    let gets = 0;
    const { request } = installBridge({
      'reviews.get': () => {
        gets += 1;
        return reviewView({ workspace: withTest() });
      },
      'reviews.readFile': () => ({ content: fileContent }),
      'threads.create': () => {
        throw new RpcError('The pinned head moved.', 'outdated');
      },
    });
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Open the test code' }));
    await user.click(await screen.findByRole('button', { name: 'Select line 2' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Comment to the session on line 2' }),
      'Is three enough?{Enter}',
    );
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('threads.create', {
        sessionId: 's1',
        root: '/work/widgets-api',
        path: 'retry_test.go',
        fromLine: 2,
        toLine: 2,
        body: 'Is three enough?',
        head: '0123456789abcdef',
      }),
    );
    await waitFor(() => expect(gets).toBe(2));
  });

  it('shows a question on an unchanged linked test in the test, not at the bottom', async () => {
    const question = thread({
      id: 8,
      path: 'retry_test.go',
      fromLine: 2,
      toLine: 2,
      messages: [
        {
          id: 1,
          threadId: 8,
          author: 'you',
          authorName: 'you',
          body: 'Is three enough?',
          at: 0,
          postedToHost: false,
          fromTranscript: false,
        },
      ],
    });
    bridge(reviewView({ workspace: withTest(), threads: [question] }));
    show();
    const bottom = await screen.findByRole('region', { name: 'Questions about the pull request' });
    expect(within(bottom).queryByText('Is three enough?')).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Open the test code' }));
    expect(await screen.findByText('Is three enough?')).toBeInTheDocument();
    expect(document.querySelector('tr[data-comment-kind="private"]')).toBeInTheDocument();
  });

  it('opens an unchanged linked test at the pinned head, and goes back to the code file', async () => {
    const base = reviewView();
    const code = {
      ...base.workspace.changes[0]!.files[0]!,
      tests: [
        {
          testPath: 'retry_test.go',
          notes: [{ line: 2, text: 'Retries three times.' }],
          check: 'confirmed' as const,
          checkedAt: null,
        },
      ],
    };
    const { request } = bridge(
      reviewView({
        workspace: {
          ...base.workspace,
          changes: [{ ...base.workspace.changes[0]!, files: [code] }],
        },
      }),
    );
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Open the test code' }));
    expect(await screen.findByText('retry_test.go', { selector: 'code' })).toBeInTheDocument();
    expect(await screen.findByText('Retries three times.')).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith('reviews.readFile', {
      sessionId: 's1',
      path: 'retry_test.go',
      side: 'head',
      at: '0123456789abcdef',
    });
    await user.click(screen.getByRole('button', { name: 'Back to retry.go' }));
    expect(await screen.findByRole('button', { name: 'Open the test code' })).toBeInTheDocument();
  });
});

describe('ReviewView focus', () => {
  const scrollIntoView = vi.fn();
  beforeEach(() => {
    Element.prototype.scrollIntoView = scrollIntoView;
  });
  afterEach(() => scrollIntoView.mockReset());

  const twoFiles = () => {
    const base = reviewView();
    const files = ['retry.go', 'clock.go'].map((path) => ({
      ...base.workspace.changes[0]!.files[0]!,
      path,
    }));
    return reviewView({
      workspace: {
        ...base.workspace,
        diff: [diffFile(), diffFile({ path: 'clock.go' })],
        changes: [{ ...base.workspace.changes[0]!, files }],
      },
    });
  };

  it('opens the file of a link at its line, then says that it handled the request', async () => {
    bridge(twoFiles());
    const onFocusHandled = vi.fn();
    renderWithQueries(
      <ReviewView
        sessionId="s1"
        focus={{ path: '/work/widgets-api/clock.go', line: 20, nonce: 1 }}
        onFocusHandled={onFocusHandled}
      />,
    );
    expect(await screen.findByText('clock.go', { selector: 'code' })).toBeInTheDocument();
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    expect(scrollIntoView.mock.contexts[0]).toHaveAttribute('data-line', '20');
    expect(onFocusHandled).toHaveBeenCalled();
  });

  it('waits for a refetch of the review before it handles a request', async () => {
    let answer: () => View | Promise<View> = () => reviewView();
    installBridge({
      'reviews.get': () => answer(),
      'reviews.readFile': () => ({ content: fileContent }),
    });
    const onFocusHandled = vi.fn();
    const { client, rerender } = renderWithQueries(
      <ReviewView sessionId="s1" focus={null} onFocusHandled={onFocusHandled} />,
    );
    await screen.findByText('retry.go', { selector: 'code' });
    let finish: (view: View) => void = () => {};
    answer = () => new Promise<View>((resolve) => (finish = resolve));
    void client.invalidateQueries({ queryKey: ['reviews', 's1'] });
    rerender(
      <ReviewView
        sessionId="s1"
        focus={{ path: 'clock.go', nonce: 1 }}
        onFocusHandled={onFocusHandled}
      />,
    );
    expect(onFocusHandled).not.toHaveBeenCalled();
    finish(twoFiles());
    expect(await screen.findByText('clock.go', { selector: 'code' })).toBeInTheDocument();
    await waitFor(() => expect(onFocusHandled).toHaveBeenCalled());
  });

  it('waits for a slow file before it looks for the line of a link', async () => {
    installBridge({
      'reviews.get': () => twoFiles(),
      'reviews.readFile': () =>
        new Promise((resolve) => setTimeout(() => resolve({ content: fileContent }), 2500)),
    });
    const onFocusHandled = vi.fn();
    renderWithQueries(
      <ReviewView
        sessionId="s1"
        focus={{ path: 'retry.go', line: 12, nonce: 1 }}
        onFocusHandled={onFocusHandled}
      />,
    );
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled(), { timeout: 4000 });
    expect(scrollIntoView.mock.contexts[0]).toHaveAttribute('data-line', '12');
  }, 8000);

  it('opens a resolved private thread that it shows, with its answer', async () => {
    const view = twoFiles();
    const resolved = thread({
      id: 7,
      path: 'clock.go',
      fromLine: 5,
      toLine: 5,
      resolved: true,
      messages: [
        {
          id: 1,
          threadId: 7,
          author: 'you',
          authorName: 'you',
          body: 'Why five?',
          at: 0,
          postedToHost: false,
          fromTranscript: false,
        },
        {
          id: 2,
          threadId: 7,
          author: 'agent',
          authorName: 'agent',
          body: 'Five is the default of the client.',
          at: 1,
          postedToHost: false,
          fromTranscript: false,
        },
      ],
    });
    bridge({ ...view, threads: [resolved] });
    renderWithQueries(<ReviewView sessionId="s1" focus={{ threadId: 7, nonce: 1 }} />);
    expect(await screen.findByText('Five is the default of the client.')).toBeInTheDocument();
  });

  it('opens a resolved question about the whole pull request that it shows', async () => {
    const resolved = thread({
      id: 9,
      path: 'retry.go',
      fromLine: null,
      toLine: null,
      resolved: true,
      messages: [
        {
          id: 1,
          threadId: 9,
          author: 'you',
          authorName: 'you',
          body: 'Is it safe?',
          at: 0,
          postedToHost: false,
          fromTranscript: false,
        },
        {
          id: 2,
          threadId: 9,
          author: 'agent',
          authorName: 'agent',
          body: 'Yes, behind a flag.',
          at: 1,
          postedToHost: false,
          fromTranscript: false,
        },
      ],
    });
    bridge(reviewView({ threads: [resolved] }));
    renderWithQueries(<ReviewView sessionId="s1" focus={{ threadId: 9, nonce: 1 }} />);
    expect(await screen.findByText('Yes, behind a flag.')).toBeInTheDocument();
  });

  it('opens the file of a private thread and scrolls to it', async () => {
    const view = twoFiles();
    bridge({ ...view, threads: [thread({ id: 7, path: 'clock.go', fromLine: 5, toLine: 5 })] });
    const onFocusHandled = vi.fn();
    renderWithQueries(
      <ReviewView
        sessionId="s1"
        focus={{ threadId: 7, nonce: 1 }}
        onFocusHandled={onFocusHandled}
      />,
    );
    expect(await screen.findByText('clock.go', { selector: 'code' })).toBeInTheDocument();
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    expect(scrollIntoView.mock.contexts[0]).toHaveAttribute('id', 'thread-7');
    expect(onFocusHandled).toHaveBeenCalled();
  });
});

describe('ReviewView with the keyboard', () => {
  const move = (step: Move) => {
    let claimed = false;
    act(() => {
      claimed = claimMove(document.activeElement!, step);
    });
    return claimed;
  };

  it('walks the drafts and the proposals with Shift Down and Shift Up', async () => {
    bridge(
      reviewView({
        comments: [
          reviewComment({ id: 1, toLine: 20 }),
          reviewComment({ id: 2, toLine: 20, state: 'proposed', origin: 'agent' }),
        ],
      }),
    );
    show();
    const draft = await screen.findByRole('group', { name: /^Draft comment/ });
    const proposal = screen.getByRole('group', { name: /^Proposed comment/ });
    act(() => draft.focus());
    expect(move('down')).toBe(true);
    expect(proposal).toHaveFocus();
    expect(move('up')).toBe(true);
    expect(draft).toHaveFocus();
  });

  it('reaches the question about the whole pull request with Shift Down, not its text box', async () => {
    bridge(reviewView({ comments: [reviewComment({ id: 1, toLine: 20 })] }));
    show();
    const draft = await screen.findByRole('group', { name: /^Draft comment/ });
    act(() => draft.focus());
    expect(move('down')).toBe(true);
    expect(screen.getByRole('group', { name: 'Ask about the whole pull request' })).toHaveFocus();
  });
});
