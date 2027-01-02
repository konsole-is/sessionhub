import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  FEATURES,
  type ApprovalWait,
  type Feature,
  type ReviewView as View,
} from '@sessionhub/protocol';
import { invalidateTopic, keys } from '../../api/queries.ts';
import { when } from '../../components/format.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import {
  approval,
  concerns,
  hostThread,
  reminder,
  reviewComment,
  reviewPullRequest,
  reviewView,
  sentReview,
} from '../../test/reviews.ts';
import { ReviewsView } from './ReviewsView.tsx';
import { holdingSubmit, useUnsavedField } from './unsaved.ts';

type Handlers = Parameters<typeof installBridge>[0];

const host = { viewer: 'owner', comments: [], reviews: [], sentReviews: [sentReview()] };

const asksFeatures = vi.fn();

const show = (view: View, handlers: Handlers = {}, features: Feature[] = [...FEATURES]) => {
  const { request } = installBridge({
    'reviews.get': () => view,
    'reviews.setPermission': () => null,
    'reviews.setReminder': () => null,
    'reviews.submit': () => ({ submitted: 0, reviewId: 'PRR_9' }),
    ...handlers,
  });
  asksFeatures.mockReset();
  asksFeatures.mockResolvedValue({ app: '0.2.0', daemon: '0.1.0', features });
  window.sessionhub!.daemonInfo = asksFeatures;
  const onWrite = vi.fn();
  const { client } = renderWithQueries(
    <ReviewsView sessionId="s1" agent="Claude" onOpenFile={() => {}} onWrite={onWrite} />,
  );
  return { request, onWrite, client, user: userEvent.setup() };
};
const rowOf = async (label: string) =>
  within(await screen.findByRole('list', { name: 'The approval' })).getByRole('button', {
    name: new RegExp(`^${label}`),
  });

describe('the approval of a review', () => {
  it.each<[ApprovalWait | null, string]>([
    ['review', 'Waits for your first review'],
    ['draft', 'Waits until the pull request is no draft'],
    ['agent', 'Claude is checking'],
    ['stopped', 'Waits for Claude, which does not run'],
    ['author', 'Waits for sam'],
    ['decision', 'Waits for your decision'],
    ['review_again', 'Waits for you to review again'],
    ['unfinished', 'Waits for you to finish your review'],
    ['pending', 'Waits for your pending review on GitHub'],
    ['failed', 'GitHub refused it'],
    ['permission', 'Ready to approve'],
    ['verifying', 'Waiting to verify the pull request target'],
    ['discussion', 'Waiting for the latest discussion from GitHub'],
    ['confirming', 'Waiting for GitHub to confirm approval'],
    ['approved', 'Approved'],
    [null, 'Every concern is settled'],
  ])('that waits on %s says "%s"', async (waitsOn, text) => {
    show(
      reviewView({
        host,
        pullRequest: reviewPullRequest({ author: 'sam' }),
        approval: approval({ waitsOn }),
      }),
    );
    expect(await rowOf('Approval')).toHaveTextContent(text);
  });

  it.each([
    ['approved', 'confirming', 'Waiting for GitHub to confirm approval'],
    ['agent', 'decision', 'Waits for your decision'],
  ] as const)(
    'updates the approval row when %s changes to %s during the first read',
    async (before, after, text) => {
      const old = Promise.withResolvers<View>();
      const current = reviewView({ host, approval: approval({ waitsOn: after }) });
      const { client } = show(current, {
        'reviews.get': vi.fn().mockReturnValueOnce(old.promise).mockReturnValue(current),
      });
      act(() => invalidateTopic(client, 'reviews', current.sessionId));
      await act(async () =>
        old.resolve(reviewView({ host, approval: approval({ waitsOn: before }) })),
      );
      expect(await rowOf('Approval')).toHaveTextContent(text);
    },
  );

  it('says how many concerns are left', async () => {
    const thread = (id: string) => hostThread({ id, reviewId: 'PRR_1' });
    show(
      reviewView({
        host,
        ...concerns(
          [thread('T1'), 'needs_you'],
          [thread('T2'), 'waiting'],
          [thread('T3'), 'settled'],
        ),
        approval: approval({ waitsOn: 'concerns' }),
      }),
    );
    expect(await rowOf('Approval')).toHaveTextContent('Waits on 2 concerns');
  });

  it.each([
    ['merged', { pullRequest: reviewPullRequest({ state: 'merged' }), approval: approval() }],
    ['an older daemon reads', {}],
  ] as const)('is not there for a pull request that %s', async (_, patch) => {
    show(reviewView({ host, ...patch }));
    await screen.findByText('You raised no concern on this pull request.');
    expect(screen.queryByRole('list', { name: 'The approval' })).not.toBeInTheDocument();
  });

  it('shows When settled without approval options on a pull request that the owner wrote', async () => {
    const { request, user } = show(
      reviewView({
        host,
        pullRequest: reviewPullRequest({ isOwn: true }),
        approval: approval({ permission: 'ask', waitsOn: 'own' }),
        reminder: reminder(),
      }),
    );
    const list = await screen.findByRole('list', { name: 'The review' });
    expect(within(list).queryByRole('button', { name: /^Approval/ })).not.toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: /^Early request/ })).not.toBeInTheDocument();
    const row = within(list).getByRole('button', { name: /^When settled/ });
    expect(row).toHaveTextContent('You review it yourself');
    await user.click(row);
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(screen.getByRole('radio', { name: /^I review it myself/ })).toBeChecked();
    const runOption = screen.getByRole('radio', {
      name: /^Run the whole review.*notifies you when nothing is left.*\[Claude Autoreview\]/,
    });
    expect(runOption.closest('label')).not.toHaveTextContent(/approv/i);
    await user.click(runOption);
    expect(request).toHaveBeenCalledWith('reviews.setPermission', {
      sessionId: 's1',
      permission: 'autoreview',
    });
  });

  it('hides the choice on an own pull request when the daemon lacks autoreview-own', async () => {
    show(
      reviewView({
        host,
        pullRequest: reviewPullRequest({ isOwn: true }),
        approval: approval({ permission: 'ask', waitsOn: 'own' }),
      }),
      {},
      ['review-approval', 'autoreview'],
    );
    await screen.findByText('You raised no concern on this pull request.');
    await waitFor(() => expect(asksFeatures).toHaveBeenCalled());
    expect(screen.queryByRole('list', { name: 'The review' })).not.toBeInTheDocument();
  });

  it('has three levels, which the owner can change', async () => {
    const { request, user } = show(reviewView({ host, approval: approval() }));
    const row = await rowOf('When settled');
    expect(row).toHaveTextContent('Claude approves for you');
    await user.click(row);
    expect(screen.getByRole('radio', { name: /^After my review/ })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: /^Ask me first/ }));
    expect(request).toHaveBeenCalledWith('reviews.setPermission', {
      sessionId: 's1',
      permission: 'ask',
    });
  });

  it('has a fourth level on someone else’s pull request with autoreview alone', async () => {
    const { request, user } = show(reviewView({ host, approval: approval() }), {}, [
      'review-approval',
      'autoreview',
    ]);
    await user.click(await rowOf('When settled'));
    await user.click(
      await screen.findByRole('radio', {
        name: /^Run the whole review.*marked \[Claude Autoreview\]/,
      }),
    );
    expect(request).toHaveBeenCalledWith('reviews.setPermission', {
      sessionId: 's1',
      permission: 'autoreview',
    });
  });

  it('leaves the fourth level out when the daemon cannot run a review', async () => {
    const { user } = show(reviewView({ host, approval: approval() }), {}, ['review-approval']);
    await user.click(await rowOf('When settled'));
    await waitFor(() => expect(asksFeatures).toHaveBeenCalled());
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.queryByRole('radio', { name: /^Run the whole/ })).not.toBeInTheDocument();
  });

  it('says why a level did not change', async () => {
    const { user } = show(reviewView({ host, approval: approval() }), {
      'reviews.setPermission': () => {
        throw new Error('The session is gone.');
      },
    });
    await user.click(await rowOf('When settled'));
    await user.click(screen.getByRole('radio', { name: /^Ask me first/ }));
    expect(await screen.findByText('The session is gone.')).toBeVisible();
    expect(screen.getByRole('radio', { name: /^After my review/ })).toBeChecked();
  });
});

describe('the reminder', () => {
  const reminded = (patch: Partial<View> = {}) =>
    reviewView({
      host: {
        ...host,
        sentReviews: [
          sentReview(),
          sentReview({
            id: 'PRR_2',
            state: 'commented',
            body: 'These points are still open.',
            submittedAt: Date.now() - 2 * 60_000,
          }),
        ],
      },
      pullRequest: reviewPullRequest({ author: 'sam' }),
      approval: approval(),
      reminder: reminder({ sent: ['PRR_2'] }),
      ...patch,
    });

  it('says who hears of an early request, and the owner can change it', async () => {
    const { request, user } = show(
      reviewView({
        host,
        pullRequest: reviewPullRequest({ author: 'sam' }),
        approval: approval(),
        reminder: reminder(),
      }),
    );
    const row = await rowOf('Early request');
    expect(row).toHaveTextContent('sam gets a reminder');
    await user.click(row);
    const choice = screen.getByRole('checkbox', {
      name: /^Remind the author of open concerns/,
    });
    expect(choice).toBeChecked();
    await user.click(choice);
    expect(request).toHaveBeenCalledWith('reviews.setReminder', { sessionId: 's1', on: false });
  });

  it('says that the owner hears of it while it is off', async () => {
    show(reviewView({ host, approval: approval(), reminder: reminder({ on: false }) }));
    expect(await rowOf('Early request')).toHaveTextContent('You get a notification');
  });

  it('says why the choice did not change', async () => {
    const { user } = show(reviewView({ host, approval: approval(), reminder: reminder() }), {
      'reviews.setReminder': () => {
        throw new Error('The session is gone.');
      },
    });
    await user.click(await rowOf('Early request'));
    await user.click(screen.getByRole('checkbox'));
    expect(await screen.findByText('The session is gone.')).toBeVisible();
    expect(screen.getByRole('checkbox')).toBeChecked();
  });

  it('shows when it went out, until the owner sends a review', async () => {
    const view = reminded();
    show(view);
    expect(await rowOf('Early request')).toHaveTextContent(
      `Reminded sam, ${when(view.host!.sentReviews[1]!.submittedAt)}`,
    );
    cleanup();
    const newer = [...view.host!.sentReviews, sentReview({ id: 'PRR_3' })];
    show({ ...view, host: { ...view.host!, sentReviews: newer } });
    expect(await rowOf('Early request')).toHaveTextContent('sam gets a reminder');
  });

  it('is in the list of sent reviews with its text, and cannot become a concern', async () => {
    const { user } = show(reminded());
    await user.click(await screen.findByRole('tab', { name: /^Reviews you sent/ }));
    const [newest, first] = screen.getAllByRole('article');
    expect(newest).toHaveTextContent('Reminder');
    await user.click(within(newest!).getByRole('button'));
    expect(await within(newest!).findByText('These points are still open.')).toBeVisible();
    expect(within(newest!).queryByRole('button', { name: /concern/i })).toBeNull();
    expect(first).toHaveTextContent('Changes requested');
  });

  it('is not there with an older daemon', async () => {
    show(reviewView({ host, approval: approval() }));
    await rowOf('When settled');
    expect(screen.queryByRole('button', { name: /^Early request/ })).toBeNull();
  });
});

describe('the advice', () => {
  const advice = (outcome: NonNullable<View['advice']>['outcome']) => ({
    outcome,
    reason: 'All is settled.',
    at: 1,
  });

  it('uses a generic approval shortcut hint when the daemon cannot validate the branch', async () => {
    const pullRequest = reviewPullRequest({ baseRefName: 'release' });
    show(reviewView({ host, advice: advice('approve'), pullRequest }), {}, ['review-approval']);
    const approve = await screen.findByRole('button', { name: 'Approve' });
    expect(approve).toHaveAccessibleDescription('The pull request can merge.');
  });

  it('holds the approval shortcut while the latest GitHub discussion is pending', async () => {
    const view = reviewView({ host, advice: advice('approve') });
    const { request, user, client } = show({ ...view, host: { ...host, discussionPending: true } });
    const approve = await screen.findByRole('button', { name: 'Approve' });
    expect(approve).toHaveAttribute('aria-disabled', 'true');
    expect(approve).toHaveAccessibleDescription(/latest discussion from GitHub/i);
    await user.click(approve);
    expect(request).not.toHaveBeenCalledWith('reviews.submit', expect.anything());
    act(() => {
      client.setQueryData(keys.review(view.sessionId), view);
    });
    await waitFor(() => expect(approve).not.toHaveAttribute('aria-disabled', 'true'));
    expect(approve).toHaveAccessibleDescription(/Target branch/);
  });

  it('disables the approval shortcut while verifying the target', async () => {
    const view = reviewView({ host, advice: advice('approve'), verifyingTarget: true });
    const { request, user, client } = show(view);
    const approve = await screen.findByRole('button', { name: 'Approve' });
    expect(approve).toHaveAttribute('aria-disabled', 'true');
    expect(approve).toHaveAccessibleDescription(/verif.*target/i);
    await user.click(approve);
    expect(request).not.toHaveBeenCalledWith('reviews.submit', expect.anything());
    act(() => {
      client.setQueryData(keys.review(view.sessionId), { ...view, verifyingTarget: undefined });
    });
    await waitFor(() => expect(approve).not.toHaveAttribute('aria-disabled', 'true'));
  });

  it.each(['approve', 'ask_owner'] as const)(
    'with the outcome %s lets the owner approve, with nothing else in the review',
    async (outcome) => {
      const pullRequest = reviewPullRequest({ baseRefName: 'release' });
      const { request, user } = show(reviewView({ host, advice: advice(outcome), pullRequest }));
      const approve = await screen.findByRole('button', { name: 'Approve' });
      await waitFor(() => expect(approve).toHaveAccessibleDescription('Target branch release'));
      await user.click(approve);
      expect(request).toHaveBeenCalledWith('reviews.submit', {
        sessionId: 's1',
        event: 'approve',
        body: '',
        head: '0123456789abcdef',
        base: 'fedcba9876543210',
        baseRefName: 'release',
        overall: null,
        proposal: null,
        comments: [],
      });
    },
  );

  it.each([
    ['head', { head: 'new-head' }],
    ['merge base', { base: 'new-base' }],
    ['target branch', { pullRequest: reviewPullRequest({ baseRefName: 'release' }) }],
  ] as const)('requires fresh focus to approve after the %s changes', async (_, change) => {
    const view = reviewView({ host, advice: advice('ask_owner') });
    const { client, request, user } = show(view);
    const approve = await screen.findByRole('button', { name: 'Approve' });
    approve.focus();
    expect(approve).toHaveFocus();

    const next = { ...view, ...change };
    act(() => {
      client.setQueryData(keys.review(view.sessionId), next);
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve' })).not.toHaveFocus());
    await user.keyboard('{Enter}');
    expect(request).not.toHaveBeenCalledWith('reviews.submit', expect.anything());

    screen.getByRole('button', { name: 'Approve' }).focus();
    await user.keyboard('{Enter}');
    expect(request).toHaveBeenCalledWith(
      'reviews.submit',
      expect.objectContaining({
        event: 'approve',
        head: next.head,
        base: next.base,
        baseRefName: next.pullRequest.baseRefName,
      }),
    );
  });

  it('has no approval for the pull request of the owner, and says Review finished', async () => {
    const pullRequest = reviewPullRequest({ isOwn: true });
    show(reviewView({ host, pullRequest, advice: advice('ask_owner') }));
    const region = within(await screen.findByRole('region', { name: 'Your decision' }));
    expect(region.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    cleanup();
    show(reviewView({ host, pullRequest, advice: advice('approve') }));
    const finished = within(await screen.findByRole('region', { name: 'Review finished' }));
    expect(finished.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(finished.getByText('All is settled.')).toBeVisible();
  });

  it('leads to the review that is not sent, and does not approve around it', async () => {
    const { onWrite, user } = show(
      reviewView({
        host,
        comments: [reviewComment({ id: 1 })],
        advice: advice('ask_owner'),
      }),
    );
    const region = within(await screen.findByRole('region', { name: 'Your decision' }));
    expect(region.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    await user.click(region.getByRole('button', { name: 'Continue your review' }));
    expect(onWrite).toHaveBeenCalled();
  });

  it('leads to a comment that the owner still types, and does not approve around it', async () => {
    const Typing = () => {
      useUnsavedField('s1', true);
      return null;
    };
    const { onWrite, user } = show(reviewView({ host, advice: advice('approve') }));
    const region = within(await screen.findByRole('region', { name: 'Ready to approve' }));
    const typing = renderWithQueries(<Typing />);
    expect(region.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    await user.click(region.getByRole('button', { name: 'Continue your review' }));
    expect(onWrite).toHaveBeenCalled();
    typing.unmount();
    expect(region.getByRole('button', { name: 'Approve' })).toBeVisible();
  });

  it('approves only after every change of the review is saved', async () => {
    const { request, user } = show(reviewView({ host, advice: advice('approve') }));
    const button = await screen.findByRole('button', { name: 'Approve' });
    const sends = () => request.mock.calls.filter(([method]) => method === 'reviews.submit');
    let saved = () => {};
    let held: Promise<void>;
    act(() => {
      held = holdingSubmit('s1', () => new Promise<void>((resolve) => (saved = resolve)));
    });
    await user.click(button);
    expect(sends()).toHaveLength(0);
    await act(async () => {
      saved();
      await held;
    });
    await user.click(button);
    expect(sends()).toHaveLength(1);
  });

  it('does not approve what an old read shows', async () => {
    let fails = false;
    const view = reviewView({ host, advice: advice('approve') });
    const { client, request, user } = show(view, {
      'reviews.get': () => {
        if (fails) throw new Error('The daemon is gone.');
        return view;
      },
    });
    const button = await screen.findByRole('button', { name: 'Approve' });
    fails = true;
    await act(() => client.invalidateQueries({ queryKey: keys.review('s1') }));
    expect(await screen.findByText(/could not read the review again/)).toBeVisible();
    await user.click(button);
    expect(request).not.toHaveBeenCalledWith('reviews.submit', expect.anything());
    fails = false;
    await user.click(screen.getByRole('button', { name: 'Read it again' }));
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'false'));
  });

  it('asks the owner to finish their review', async () => {
    show(
      reviewView({ host, comments: [reviewComment({ id: 1 })], advice: advice('finish_review') }),
    );
    expect(await screen.findByRole('region', { name: 'Finish your review' })).toHaveTextContent(
      'All is settled.',
    );
  });

  it('has no button to review again, and none in a review that only waits on GitHub', async () => {
    show(reviewView({ host, pendingReview: true, advice: advice('finish_review') }));
    const region = await screen.findByRole('region', { name: 'Finish your review' });
    expect(within(region).queryByRole('button')).not.toBeInTheDocument();
  });

  it('says why the approval failed', async () => {
    const { user } = show(reviewView({ host, advice: advice('approve') }), {
      'reviews.submit': () => {
        throw new Error('GitHub does not answer.');
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('GitHub does not answer.')).toBeVisible();
  });
});

it('marks a review that sessionhub sent, with the reason that only the owner sees', async () => {
  const { user } = show(
    reviewView({
      host: {
        ...host,
        sentReviews: [sentReview(), sentReview({ id: 'PRR_2', state: 'approved', body: '' })],
      },
      approval: approval({
        waitsOn: 'approved',
        sent: [{ reviewId: 'PRR_2', reason: 'The limit is in.' }],
      }),
    }),
  );
  await user.click(await screen.findByRole('tab', { name: /^Reviews you sent/ }));
  const [newest] = screen.getAllByRole('article');
  expect(newest).toHaveTextContent('Approved for you');
  await user.click(within(newest!).getByRole('button'));
  await waitFor(() => expect(newest).toHaveTextContent('The limit is in.'));
  expect(newest).toHaveTextContent('Only you can see this.');
});
