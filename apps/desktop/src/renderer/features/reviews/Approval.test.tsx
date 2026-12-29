import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ApprovalWait, ReviewView as View } from '@sessionhub/protocol';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import {
  approval,
  concerns,
  hostThread,
  reviewComment,
  reviewPullRequest,
  reviewView,
  sentReview,
} from '../../test/reviews.ts';
import { ReviewsView } from './ReviewsView.tsx';
import { holdingSubmit, useUnsavedField } from './unsaved.ts';

type Handlers = Parameters<typeof installBridge>[0];

const host = { viewer: 'owner', comments: [], reviews: [], sentReviews: [sentReview()] };

const show = (view: View, handlers: Handlers = {}) => {
  const { request } = installBridge({
    'reviews.get': () => view,
    'reviews.setPermission': () => null,
    'reviews.submit': () => ({ submitted: 0, reviewId: 'PRR_9' }),
    ...handlers,
  });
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
    ['the owner wrote', { pullRequest: reviewPullRequest({ isOwn: true }), approval: approval() }],
    ['merged', { pullRequest: reviewPullRequest({ state: 'merged' }), approval: approval() }],
    ['an older daemon reads', {}],
  ] as const)('is not there for a pull request that %s', async (_, patch) => {
    show(reviewView({ host, ...patch }));
    await screen.findByText('You raised no concern on this pull request.');
    expect(screen.queryByRole('list', { name: 'The approval' })).not.toBeInTheDocument();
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

describe('the advice', () => {
  const advice = (outcome: NonNullable<View['advice']>['outcome']) => ({
    outcome,
    reason: 'All is settled.',
    at: 1,
  });

  it.each(['approve', 'ask_owner'] as const)(
    'with the outcome %s lets the owner approve, with nothing else in the review',
    async (outcome) => {
      const { request, user } = show(reviewView({ host, advice: advice(outcome) }));
      await user.click(await screen.findByRole('button', { name: 'Approve' }));
      expect(request).toHaveBeenCalledWith('reviews.submit', {
        sessionId: 's1',
        event: 'approve',
        body: '',
        head: '0123456789abcdef',
        base: 'fedcba9876543210',
        overall: null,
        proposal: null,
        comments: [],
      });
    },
  );

  it('has no approval for the pull request of the owner', async () => {
    const pullRequest = reviewPullRequest({ isOwn: true });
    show(reviewView({ host, pullRequest, advice: advice('ask_owner') }));
    const region = within(await screen.findByRole('region', { name: 'Your decision' }));
    expect(region.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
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
