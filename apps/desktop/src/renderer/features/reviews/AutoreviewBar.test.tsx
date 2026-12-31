import type { QueryClient } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { FEATURES, type Feature, type ReviewView as View } from '@sessionhub/protocol';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { approval, reviewPullRequest, reviewView } from '../../test/reviews.ts';
import { ReviewsView } from './ReviewsView.tsx';

type Handlers = Parameters<typeof installBridge>[0];

const runs = approval({ permission: 'autoreview', waitsOn: 'agent' });

const show = (view: View, handlers: Handlers = {}, features: Feature[] = [...FEATURES]) => {
  let now = view;
  const { request } = installBridge({
    'reviews.get': () => now,
    'reviews.setPermission': ({ permission }) => {
      now = { ...now, approval: { ...now.approval!, permission } };
      return null;
    },
    ...handlers,
  });
  window.sessionhub!.daemonInfo = async () => ({ app: '0.2.0', daemon: '0.1.0', features });
  const { client } = renderWithQueries(
    <ReviewsView sessionId="s1" agent="Claude" onOpenFile={() => {}} onWrite={() => {}} />,
  );
  return { request, client, user: userEvent.setup() };
};
/** What the app read about autoreview from the daemon, or undefined before the answer. */
const namesAutoreview = (client: QueryClient) =>
  client.getQueryData(['daemon-feature', 'autoreview']);
const takeOver = () => screen.queryByRole('button', { name: 'Take over' });

describe('the line that says who runs the review', () => {
  it('shows on each page, also before the first review went out', async () => {
    const { user } = show(reviewView({ approval: runs }));
    expect(await screen.findByText('Claude runs this review.')).toBeVisible();
    for (const page of ['Reviews you sent', 'Everyone else', 'Your concerns']) {
      await user.click(screen.getByRole('tab', { name: page }));
      expect(takeOver()).toBeVisible();
    }
  });

  it('gives the review back to the owner at once', async () => {
    const { client, request, user } = show(reviewView({ approval: runs }));
    await user.click(await screen.findByRole('button', { name: 'Take over' }));
    expect(request).toHaveBeenCalledWith('reviews.setPermission', {
      sessionId: 's1',
      permission: 'ask',
    });
    // The button goes away, and the keyboard must stay in the tab.
    expect(document.body).not.toHaveFocus();
    await client.invalidateQueries({ queryKey: keys.review('s1') });
    expect(await screen.findByText('You get a notification')).toBeVisible();
    expect(takeOver()).not.toBeInTheDocument();
  });

  it('says why the agent still runs the review', async () => {
    const { user } = show(reviewView({ approval: runs }), {
      'reviews.setPermission': () => {
        throw new Error('The session is gone.');
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Take over' }));
    expect(await screen.findByText('The session is gone.')).toBeVisible();
    expect(takeOver()).toBeVisible();
  });

  it.each([
    ['the owner runs', { approval: approval() }],
    ['an older daemon reads', {}],
    ['merged', { approval: runs, pullRequest: reviewPullRequest({ state: 'merged' }) }],
    ['closed', { approval: runs, pullRequest: reviewPullRequest({ state: 'closed' }) }],
    ['the owner wrote', { approval: runs, pullRequest: reviewPullRequest({ isOwn: true }) }],
  ] as const)('is not there for a review or a pull request that %s', async (_, patch) => {
    const { client } = show(reviewView(patch));
    await screen.findByRole('tab', { name: 'Your concerns' });
    await waitFor(() => expect(namesAutoreview(client)).toBe(true));
    expect(takeOver()).not.toBeInTheDocument();
  });

  it('is not there when the daemon does not name autoreview', async () => {
    const { client } = show(reviewView({ approval: runs }), {}, ['review-approval']);
    await screen.findByText('Claude runs the review');
    await waitFor(() => expect(namesAutoreview(client)).toBe(false));
    expect(takeOver()).not.toBeInTheDocument();
  });
});
