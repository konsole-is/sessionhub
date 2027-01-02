import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { RpcError, type Feature, type ReviewView as View } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import {
  approval,
  reminder,
  reviewComment,
  reviewPullRequest,
  reviewView,
} from '../../test/reviews.ts';
import { SubmitBar } from './SubmitBar.tsx';

const overall = {
  body: 'Two concerns.',
  event: 'request_changes' as const,
  by: 'you' as const,
  at: 1,
  head: '0123456789abcdef',
  base: 'fedcba9876543210',
};
const proposed = { id: 9, state: 'proposed' as const, origin: 'agent' as const };

type Handlers = Parameters<typeof installBridge>[0];
const show = (
  view: View,
  handlers: Handlers = { 'reviews.submit': () => ({ submitted: 0, reviewId: 'PRR_1' }) },
  writing = true,
  features?: Feature[],
) => {
  const { request } = installBridge(handlers);
  if (features)
    window.sessionhub!.daemonInfo = async () => ({ app: '0.2.0', daemon: '0.1.0', features });
  const on = { onWrite: vi.fn(), onNext: vi.fn(), onSent: vi.fn(), onOpenConcerns: vi.fn() };
  const bar = (shown: View) => <SubmitBar view={shown} agent="Claude" writing={writing} {...on} />;
  const { client, rerender } = renderWithQueries(bar(view));
  /** Shows the next read of the review. */
  const read = (next: View) => rerender(bar(next));
  return { client, request, on, read, user: userEvent.setup() };
};
const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: 'Submit review…' }));
  return screen.getByRole('menu', { name: 'Submit as' });
};

describe('SubmitBar', () => {
  it('says what goes out, and what waits for a decision', () => {
    show(
      reviewView({
        overall,
        comments: [
          reviewComment({ id: 1 }),
          reviewComment({ id: 2, outdated: true }),
          reviewComment({ id: 3, replyTo: 'PRRT_1' }),
          reviewComment({ id: 4 }),
          reviewComment(proposed),
          reviewComment({ ...proposed, id: 10, outdated: true }),
        ],
      }),
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Will be sent: your overall comment, 2 line comments and 1 reply. 1 suggestion to decide.',
    );
  });

  it('holds only Approve while the latest GitHub discussion is pending', async () => {
    const view = reviewView({ overall });
    const { user, request, read } = show(view);
    const menu = within(await openMenu(user));
    const approve = menu.getByRole('menuitem', { name: /^Approve/ });
    read({ ...view, host: { ...view.host!, discussionPending: true } });
    expect(approve).toHaveAttribute('aria-disabled', 'true');
    expect(approve).toHaveAccessibleDescription(/latest discussion from GitHub/i);
    await user.click(approve);
    expect(request).not.toHaveBeenCalledWith('reviews.submit', expect.anything());
    for (const name of [/^Comment/, /^Request changes/]) {
      expect(menu.getByRole('menuitem', { name })).not.toHaveAttribute('aria-disabled', 'true');
    }
    read(view);
    expect(approve).not.toHaveAttribute('aria-disabled', 'true');
    expect(approve).not.toHaveAccessibleDescription(/latest discussion/i);
    await user.click(approve);
    expect(request).toHaveBeenCalledWith(
      'reviews.submit',
      expect.objectContaining({ event: 'approve' }),
    );
  });

  it('allows only replies while verifying the target with the menu open', async () => {
    const reply = reviewComment({ replyTo: 'PRRT_1' });
    const view = reviewView({ comments: [reply] });
    const { user, request, read } = show(view);
    const menu = within(await openMenu(user));
    read({ ...view, verifyingTarget: true });
    for (const name of [/^Approve/, /^Request changes/]) {
      const option = menu.getByRole('menuitem', { name });
      expect(option).toHaveAttribute('aria-disabled', 'true');
      expect(option).toHaveAccessibleDescription(/verif.*target/i);
      await user.click(option);
    }
    expect(request).not.toHaveBeenCalledWith('reviews.submit', expect.anything());
    await user.click(menu.getByRole('menuitem', { name: /^Comment/ }));
    expect(request).toHaveBeenCalledWith(
      'reviews.submit',
      expect.objectContaining({
        event: 'comment',
        comments: [{ id: reply.id, body: reply.body }],
      }),
    );
  });

  it.each(['overall', 'line'])(
    'blocks a reply mixed with a new %s comment while verifying a self-review target',
    async (kind) => {
      const reply = reviewComment({ replyTo: 'PRRT_1' });
      const view = reviewView({
        pullRequest: reviewPullRequest({ isOwn: true }),
        verifyingTarget: true,
        overall: kind === 'overall' ? overall : null,
        comments: kind === 'line' ? [reply, reviewComment({ id: 2 })] : [reply],
      });
      const { request, user, read } = show(view);
      const option = within(await openMenu(user)).getByRole('menuitem', { name: /^Comment/ });
      expect(option).toHaveAttribute('aria-disabled', 'true');
      expect(option).toHaveAccessibleDescription(/verif.*target/i);
      await user.click(option);
      expect(request).not.toHaveBeenCalledWith('reviews.submit', expect.anything());
      read({ ...view, verifyingTarget: undefined });
      expect(option).not.toHaveAttribute('aria-disabled', 'true');
    },
  );

  it('opens a menu that has the look of the dialogs', async () => {
    const { user } = show(reviewView({ overall }));
    expect((await openMenu(user)).closest('[data-section]')).toHaveAttribute(
      'data-section',
      'dialogs',
    );
  });

  it('shows the overall comment before the choice, then sends it with the verdict', async () => {
    const draft = reviewComment({ id: 4, body: 'Rename it.' });
    const pullRequest = reviewPullRequest({ baseRefName: 'release' });
    const { request, user } = show(reviewView({ overall, comments: [draft], pullRequest }));
    const menu = await openMenu(user);
    expect(screen.getByRole('region', { name: 'Overall comment to send' })).toHaveTextContent(
      'Two concerns.',
    );
    expect(within(menu).getByRole('menuitem', { name: /Request changes/ })).toHaveTextContent(
      'Suggested',
    );
    await user.click(within(menu).getByRole('menuitem', { name: /Approve/ }));
    expect(request).toHaveBeenCalledWith('reviews.submit', {
      sessionId: 's1',
      event: 'approve',
      body: 'Two concerns.',
      head: '0123456789abcdef',
      base: 'fedcba9876543210',
      baseRefName: 'release',
      overall: 'Two concerns.',
      proposal: null,
      comments: [{ id: 4, body: 'Rename it.' }],
      undecided: [],
    });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('uses a generic approval hint when the daemon cannot validate the branch', async () => {
    const pullRequest = reviewPullRequest({ baseRefName: 'release' });
    const { user } = show(reviewView({ pullRequest }), undefined, true, ['review-approval']);
    const menu = await openMenu(user);
    expect(within(menu).getByRole('menuitem', { name: /^Approve/ })).toHaveAccessibleName(
      /^Approve\s*The pull request can merge\.$/,
    );
  });

  it('returns focus to Submit review when only the target branch changes', async () => {
    const { request, user, read } = show(reviewView());
    const menu = await openMenu(user);
    await user.keyboard('{ArrowDown}');
    expect(within(menu).getByRole('menuitem', { name: /Approve/ })).toHaveFocus();
    read(reviewView({ pullRequest: reviewPullRequest({ baseRefName: 'release' }) }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit review…' })).toHaveFocus();
    await user.click(
      within(await openMenu(user)).getByRole('menuitem', { name: /Approve.*release/ }),
    );
    expect(request).toHaveBeenCalledWith(
      'reviews.submit',
      expect.objectContaining({ event: 'approve', baseRefName: 'release' }),
    );
  });

  it('closes the menu on a new merge base without taking focus from outside', async () => {
    const { user, read } = show(reviewView());
    const menu = await openMenu(user);
    within(menu)
      .getByRole('menuitem', { name: /^Comment/ })
      .blur();
    expect(document.body).toHaveFocus();
    read(reviewView({ base: 'a-different-base' }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(document.body).toHaveFocus();
  });

  describe('the choice to approve later', () => {
    const choice = () =>
      screen.getByRole('checkbox', { name: /^Let Claude approve when my concerns are settled/ });
    const sent = (request: ReturnType<typeof show>['request']) =>
      request.mock.calls.find(([method]) => method === 'reviews.submit')![1];

    it.each([true, false])('starts as the daemon says, here %s, and goes out', async (onSubmit) => {
      const { request, user } = show(reviewView({ overall, approval: approval({ onSubmit }) }));
      const menu = await openMenu(user);
      expect(choice()).toHaveProperty('checked', onSubmit);
      await user.click(within(menu).getByRole('menuitem', { name: /Request changes/ }));
      expect(sent(request)).toMatchObject({ approveWhenSettled: onSubmit });
    });

    it('goes out as the owner changed it', async () => {
      const { request, user } = show(reviewView({ overall, approval: approval() }));
      const menu = await openMenu(user);
      await user.click(choice());
      await user.click(within(menu).getByRole('menuitem', { name: /Request changes/ }));
      expect(sent(request)).toMatchObject({ approveWhenSettled: false });
    });

    it.each([
      [
        'the owner submitted',
        async (user: ReturnType<typeof userEvent.setup>) => {
          await user.click(screen.getByRole('menuitem', { name: /Request changes/ }));
        },
        'ask',
      ],
      ['the owner chose another permission', async () => {}, 'without_review'],
    ] as const)('starts as the daemon says again after %s', async (_, act, permission) => {
      const shown = (patch: Parameters<typeof approval>[0]) =>
        reviewView({ overall, approval: approval(patch) });
      const { read, user } = show(shown({ permission: 'ask', onSubmit: false }));
      await openMenu(user);
      await user.click(choice());
      expect(choice()).toBeChecked();
      await act(user);
      read(shown({ permission, onSubmit: false }));
      if (!screen.queryByRole('menu')) await openMenu(user);
      expect(choice()).not.toBeChecked();
    });

    it.each([
      ['for the pull request of the owner', { approval: approval(), isOwn: true }],
      ['with an older daemon', { isOwn: false }],
    ])('is not there %s', async (_, { isOwn, ...patch }) => {
      const pullRequest = reviewPullRequest({ isOwn });
      const { request, user } = show(reviewView({ overall, pullRequest, ...patch }));
      const menu = await openMenu(user);
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      await user.click(within(menu).getByRole('menuitem', { name: /^Comment/ }));
      expect(sent(request)).not.toHaveProperty('approveWhenSettled');
    });
  });

  describe('the choice to remind the author', () => {
    const name = /^Remind mona of open concerns/;
    const pullRequest = reviewPullRequest({ author: 'mona' });

    it.each([true, false])('starts as the daemon says, here %s, and goes out', async (onSubmit) => {
      const { request, user } = show(
        reviewView({ overall, pullRequest, reminder: reminder({ onSubmit }) }),
      );
      const menu = await openMenu(user);
      const choice = screen.getByRole('checkbox', { name });
      expect(choice).toHaveProperty('checked', onSubmit);
      await user.click(choice);
      await user.click(within(menu).getByRole('menuitem', { name: /Request changes/ }));
      expect(request).toHaveBeenCalledWith(
        'reviews.submit',
        expect.objectContaining({ remindEarly: !onSubmit }),
      );
    });

    it('starts as the daemon says again after the owner turned reminders off', async () => {
      const shown = (on: boolean) =>
        reviewView({ overall, pullRequest, reminder: reminder({ on, onSubmit: false }) });
      const { read, user } = show(shown(true));
      await openMenu(user);
      await user.click(screen.getByRole('checkbox', { name }));
      expect(screen.getByRole('checkbox', { name })).toBeChecked();
      read(shown(false));
      expect(screen.getByRole('checkbox', { name })).not.toBeChecked();
    });

    it('is not there for the pull request of the owner', async () => {
      const { request, user } = show(
        reviewView({
          overall,
          pullRequest: reviewPullRequest({ isOwn: true }),
          reminder: reminder(),
        }),
      );
      const menu = await openMenu(user);
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      await user.click(within(menu).getByRole('menuitem', { name: /^Comment/ }));
      expect(request).toHaveBeenCalledWith(
        'reviews.submit',
        expect.not.objectContaining({ remindEarly: expect.anything() }),
      );
    });
  });

  it('drops the suggestions without a decision, also the overall one, and says how many', async () => {
    const at = { head: '0123456789abcdef', base: 'fedcba9876543210' };
    const { request, user } = show(
      reviewView({
        proposedReview: { body: 'Looks good.', event: 'approve', at: 1, ...at },
        comments: [
          reviewComment(proposed),
          reviewComment({ ...proposed, id: 10, outdated: true }),
          reviewComment({ id: 4 }),
        ],
      }),
    );
    const menu = await openMenu(user);
    expect(
      screen.getByText('Submit drops 3 suggestions that you did not decide on.'),
    ).toBeVisible();
    await user.click(within(menu).getByRole('menuitem', { name: /Approve.*Suggested/ }));
    expect(request).toHaveBeenCalledWith(
      'reviews.submit',
      expect.objectContaining({
        body: '',
        overall: null,
        proposal: 'Looks good.',
        undecided: [9, 10],
      }),
    );
  });

  it('counts a newer overall text of the agent beside the one that goes out', async () => {
    const at = { head: '0123456789abcdef', base: 'fedcba9876543210' };
    const overall = { body: 'Mine.', event: null, by: 'you' as const, at: 1, ...at };
    const { user } = show(
      reviewView({
        overall,
        proposedReview: { body: 'Looks good.', event: 'approve', at: 2, ...at },
        comments: [],
      }),
    );
    await openMenu(user);
    expect(screen.getByText('Submit drops 1 suggestion that you did not decide on.')).toBeVisible();
  });

  it('drops no suggestion on a daemon that keeps them', async () => {
    const { discards: _none, ...older } = reviewView({
      comments: [reviewComment(proposed), reviewComment({ id: 4 })],
    });
    const { client, user } = show(older);
    client.setQueryData(['reviews', 's1'], older);
    const menu = await openMenu(user);
    expect(
      screen.getByText('Submit leaves out 1 suggestion that you did not decide on.'),
    ).toBeVisible();
    await user.click(within(menu).getByRole('menuitem', { name: /^Approve/ }));
    await waitFor(() =>
      expect(client.getQueryData<View>(['reviews', 's1'])!.comments).toMatchObject([{ id: 9 }]),
    );
  });

  it('sends the text of the agent on an older daemon, which cannot take a decision on it', async () => {
    const { overall: _none, ...older } = reviewView({
      proposedReview: {
        body: 'Looks good.',
        event: 'approve',
        at: 1,
        head: '0123456789abcdef',
        base: 'fedcba9876543210',
      },
    });
    const { request, user } = show(older);
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: /^Approve/ }));
    expect(request).toHaveBeenCalledWith(
      'reviews.submit',
      expect.objectContaining({ body: 'Looks good.' }),
    );
  });

  it('leads to the next suggestion only while one waits', async () => {
    const { user, on } = show(reviewView({ comments: [reviewComment(proposed)] }));
    await user.click(screen.getByRole('button', { name: 'Next to decide' }));
    expect(on.onNext).toHaveBeenCalled();
    cleanup();
    show(reviewView({ comments: [reviewComment()] }));
    expect(screen.queryByRole('button', { name: 'Next to decide' })).toBeNull();
  });

  it.each([
    ['nothing is written', {}, 'You have no review in progress.', 'Write a review'],
    [
      'a comment waits',
      { comments: [reviewComment()] },
      'Your new review, not sent: 1 line comment.',
      'Continue your review',
    ],
  ])('offers the review instead of Submit while the owner follows and %s', async (...row) => {
    const [, patch, words, name] = row;
    const { user, on } = show(reviewView(patch), {}, false);
    expect(screen.getByRole('status')).toHaveTextContent(words);
    expect(screen.queryByRole('button', { name: 'Submit review…' })).toBeNull();
    await user.click(screen.getByRole('button', { name }));
    expect(on.onWrite).toHaveBeenCalled();
  });

  it('takes only an approval while nothing is written', async () => {
    const { request, user, on } = show(reviewView());
    const menu = await openMenu(user);
    const comment = within(menu).getByRole('menuitem', { name: /^Comment/ });
    expect(comment).toHaveAttribute('aria-disabled', 'true');
    expect(comment).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(request).not.toHaveBeenCalled();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(request).toHaveBeenCalledWith(
      'reviews.submit',
      expect.objectContaining({ event: 'approve', body: '' }),
    );
    await waitFor(() => expect(on.onSent).toHaveBeenCalled());
  });

  it.each([{ head: 'older' }, { base: 'older' }, { baseRefName: 'older' }])(
    'does not suggest a verdict on another diff, %o',
    async (older) => {
      const { user } = show(reviewView({ overall: { ...overall, ...older } }));
      expect(await openMenu(user)).not.toHaveTextContent('Suggested');
    },
  );

  it('stays open after a click on the overall comment', async () => {
    const { user } = show(reviewView({ overall }));
    await openMenu(user);
    await user.click(screen.getByText('Two concerns.'));
    expect(screen.getByRole('menu')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('closes the menu on Escape and gives the focus back', async () => {
    const { user } = show(reviewView({ overall }));
    await openMenu(user);
    await user.keyboard('{ArrowDown}{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit review…' })).toHaveFocus();
  });

  it('finishes a clean manual self-review on the displayed diff without posting a review', async () => {
    const view = reviewView({
      pullRequest: reviewPullRequest({ isOwn: true }),
      canFinishSelfReview: true,
      selfReviewFeedback: 'feedback-before',
    });
    const { user, request, on } = show(view, { 'reviews.finishSelfReview': () => null });
    const finish = screen.getByRole('button', { name: 'Finish self-review' });
    expect(screen.getByRole('status')).toHaveTextContent('Nothing will be posted to GitHub.');
    await user.click(finish);
    await waitFor(() => expect(on.onSent).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledWith('reviews.finishSelfReview', {
      sessionId: view.sessionId,
      head: view.head,
      base: view.base,
      baseRefName: view.pullRequest.baseRefName,
      feedback: view.selfReviewFeedback,
    });
    expect(request).not.toHaveBeenCalledWith('reviews.submit', expect.anything());
    expect(screen.queryByText(/Your review is on GitHub/)).toBeNull();
  });

  it.each(['same', 'retargeted'])(
    'records the finished self-review before refetch only on the same diff (%s)',
    async (target) => {
      const view = reviewView({
        pullRequest: reviewPullRequest({ isOwn: true }),
        canFinishSelfReview: true,
      });
      const { user, client, on } = show(view, { 'reviews.finishSelfReview': () => null });
      const cached =
        target === 'same'
          ? view
          : {
              ...view,
              pullRequest: { ...view.pullRequest, baseRefName: 'release' },
            };
      const key = ['reviews', view.sessionId];
      client.setQueryData(key, cached);
      const read = Promise.withResolvers<void>();
      const reload = vi.spyOn(client, 'invalidateQueries').mockReturnValue(read.promise);
      try {
        await user.click(screen.getByRole('button', { name: 'Finish self-review' }));
        await waitFor(() => expect(reload).toHaveBeenCalled());
        const current = client.getQueryData<View>(key)!;
        if (target === 'same') {
          expect(current.reviewedHead).toBe(view.head);
          expect(current.changedSinceReview).toEqual([]);
          expect(current.canFinishSelfReview).toBeFalsy();
          expect(on.onSent).toHaveBeenCalledOnce();
        } else {
          expect(current).toEqual(cached);
          expect(on.onSent).not.toHaveBeenCalled();
        }
      } finally {
        read.resolve();
      }
    },
  );

  it('offers only Comment on the pull request of the owner', async () => {
    const { user } = show(reviewView({ overall, pullRequest: reviewPullRequest({ isOwn: true }) }));
    expect(within(await openMenu(user)).getAllByRole('menuitem')).toHaveLength(1);
  });

  it('is off for a merged pull request and says why', () => {
    show(reviewView({ pullRequest: reviewPullRequest({ state: 'merged' }) }));
    expect(screen.getByRole('button', { name: 'Submit review…' })).toBeDisabled();
    expect(
      screen.getByText('This pull request is merged. You cannot submit a review.'),
    ).toBeVisible();
  });

  it.each([
    [
      new RpcError('The head moved.', 'outdated'),
      'The review changed. Check the target branch, commits and comments before submitting again.',
    ],
    [new RpcError('GitHub is down.', 'unavailable'), 'GitHub is down.'],
  ])('shows why a Submit failed: %s', async (failure, message) => {
    const { user } = show(reviewView({ overall }), {
      'reviews.submit': () => {
        throw failure;
      },
    });
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: /^Comment/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
  });
});
