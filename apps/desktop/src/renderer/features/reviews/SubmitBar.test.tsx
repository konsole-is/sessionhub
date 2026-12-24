import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { RpcError, type ReviewView as View } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { reviewComment, reviewPullRequest, reviewView } from '../../test/reviews.ts';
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
) => {
  const { request } = installBridge(handlers);
  renderWithQueries(<SubmitBar view={view} />);
  return { request, user: userEvent.setup() };
};
const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: 'Submit review…' }));
  return screen.getByRole('menu', { name: 'Submit as' });
};

describe('SubmitBar', () => {
  it('says what goes out, and what Submit leaves out', () => {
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
      'Ready to send: the overall comment, 2 line comments and 1 reply. 1 suggestion to decide. Submit leaves it out.',
    );
  });

  it('opens a menu that has the look of the dialogs', async () => {
    const { user } = show(reviewView({ overall }));
    expect((await openMenu(user)).closest('[data-section]')).toHaveAttribute(
      'data-section',
      'dialogs',
    );
  });

  it('shows the overall comment before the choice, then sends it with the verdict', async () => {
    const draft = reviewComment({ id: 4, body: 'Rename it.' });
    const { request, user } = show(reviewView({ overall, comments: [draft] }));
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
      overall: 'Two concerns.',
      proposal: null,
      comments: [{ id: 4, body: 'Rename it.' }],
    });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('sends the text that the agent proposed when the owner wrote none', async () => {
    const { request, user } = show(
      reviewView({
        proposedReview: {
          body: 'Looks good.',
          event: 'approve',
          at: 1,
          head: '0123456789abcdef',
          base: 'fedcba9876543210',
        },
      }),
    );
    await user.click(
      within(await openMenu(user)).getByRole('menuitem', { name: /Approve.*Suggested/ }),
    );
    expect(request).toHaveBeenCalledWith(
      'reviews.submit',
      expect.objectContaining({ body: 'Looks good.', overall: null, proposal: 'Looks good.' }),
    );
  });

  it('takes only an approval while nothing is written', async () => {
    const { request, user } = show(reviewView());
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
    expect(await screen.findByText('Your review is on GitHub.')).toBeVisible();
  });

  it.each([{ head: 'older' }, { base: 'older' }])(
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
      'The review changed: new commits or a new text arrived. Look at it, then submit again.',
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
