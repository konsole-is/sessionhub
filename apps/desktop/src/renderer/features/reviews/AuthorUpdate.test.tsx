import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ReviewUpdate, ReviewView } from '@sessionhub/protocol';
import { when } from '../../components/format.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { concerns, hostComment, hostThread, reviewView, sentReview } from '../../test/reviews.ts';
import { ReviewsView } from './ReviewsView.tsx';

type Draft = NonNullable<ReviewUpdate['draft']>;
const owner = { login: 'owner', bot: false };
const thread = hostThread({
  id: 'T1',
  reviewId: 'PRR_1',
  comments: [hostComment({ id: 'c1', author: owner, body: 'Add a test.' })],
});
const draft = (patch: Partial<Draft> = {}): Draft => ({
  state: 'ready',
  at: 7,
  body: 'These points from my review are still open:\n\n- A test is missing.',
  decisions: null,
  outdated: false,
  ...patch,
});
const withUpdate = (patch: Partial<ReviewUpdate> = {}, view: Partial<ReviewView> = {}) =>
  reviewView({
    host: { viewer: 'owner', comments: [], reviews: [], sentReviews: [sentReview()] },
    ...concerns([thread, 'waiting']),
    update: { draft: null, suggested: false, sent: [], ...patch },
    ...view,
  });

const show = async (view: ReviewView, handlers: Parameters<typeof installBridge>[0] = {}) => {
  let now = view;
  const { request } = installBridge({
    'reviews.get': () => now,
    'reviews.markSeen': () => null,
    'reviews.setWriting': () => null,
    'reviews.askUpdate': () => true,
    'reviews.postUpdate': () => null,
    'reviews.discardUpdate': () => null,
    ...handlers,
  });
  const { client } = renderWithQueries(
    <ReviewsView sessionId="s1" agent="Claude" onOpenFile={vi.fn()} onWrite={() => {}} />,
  );
  await screen.findByRole('list', { name: 'Your concerns' });
  const change = async (next: ReviewView) => {
    now = next;
    await client.invalidateQueries();
  };
  return { request, change, user: userEvent.setup() };
};
const button = (name: string) => screen.getByRole('button', { name });
const noButton = (name: string) => expect(screen.queryByRole('button', { name })).toBeNull();

describe('an update for the author', () => {
  it('asks the agent for a draft while a concern is open', async () => {
    const { user, request, change } = await show(withUpdate());
    await user.click(button('Write an update'));
    expect(request).toHaveBeenCalledWith('reviews.askUpdate', { sessionId: 's1' });
    await change(withUpdate({ draft: draft({ state: 'asked', body: '' }) }));
    expect(await screen.findByText(/Claude writes an update/)).toBeVisible();
    noButton('Write an update');
  });

  it.each([
    ['every concern is settled', withUpdate({}, concerns([thread, 'settled']))],
    ['the daemon is older', withUpdate({}, { update: undefined as never })],
    [
      'the pull request is closed',
      withUpdate({}, { pullRequest: { ...reviewView().pullRequest, state: 'closed' } }),
    ],
  ])('has no button when %s', async (_name, view) => {
    await show(view);
    noButton('Write an update');
  });

  it('says that the agent does not run', async () => {
    const { user } = await show(withUpdate(), { 'reviews.askUpdate': () => false });
    await user.click(button('Write an update'));
    expect(await screen.findByText(/Claude is not running/)).toBeVisible();
  });

  it('says why an update helps now, and when the last one went out', async () => {
    const sentAt = Date.now() - 7_200_000;
    const { change } = await show(withUpdate({ suggested: true }));
    expect(screen.getByText(/handled some of your concerns/)).toBeVisible();
    const comments = [hostComment({ id: 'IC_1', author: owner, createdAt: sentAt })];
    const host = { ...withUpdate().host!, comments };
    await change(withUpdate({ sent: ['IC_1'] }, { host }));
    expect(await screen.findByText(`Last update: ${when(sentAt)}`)).toBeVisible();
    expect(screen.queryByText(/handled some of your concerns/)).toBeNull();
  });

  it('posts the draft as it is, with the line about the decisions of the owner', async () => {
    const decisions = 'I still have to decide about [`a.ts`, line 4](https://host/1).';
    const { user, request } = await show(withUpdate({ draft: draft({ decisions }) }));
    expect(screen.getByText('A test is missing.')).toBeVisible();
    expect(
      screen.getByRole('checkbox', { name: /I still have to decide about a\.ts/ }),
    ).toBeChecked();
    await user.click(button('Post on GitHub'));
    expect(request).toHaveBeenCalledWith('reviews.postUpdate', {
      sessionId: 's1',
      draft: 7,
      body: draft().body,
      decisions: true,
    });
  });

  it('posts what the owner made of the draft, without that line', async () => {
    const { user, request } = await show(withUpdate({ draft: draft({ decisions: 'Mine.' }) }));
    await user.click(screen.getByRole('checkbox'));
    await user.click(button('Edit first'));
    const field = screen.getByRole('textbox', { name: 'Update for dana' });
    expect(field).toHaveValue(draft().body);
    await user.clear(field);
    await user.type(field, 'Only the test.{Enter}Thanks!');
    expect(request).not.toHaveBeenCalledWith('reviews.postUpdate', expect.anything());
    await user.click(button('Post on GitHub'));
    expect(request).toHaveBeenCalledWith('reviews.postUpdate', {
      sessionId: 's1',
      draft: 7,
      body: 'Only the test.\nThanks!',
      decisions: false,
    });
  });

  it('posts only the line about the decisions when the owner clears the text', async () => {
    const { user, request } = await show(withUpdate({ draft: draft({ decisions: 'Mine.' }) }));
    await user.click(button('Edit first'));
    await user.clear(screen.getByRole('textbox', { name: 'Update for dana' }));
    await user.click(screen.getByRole('checkbox'));
    expect(button('Post on GitHub')).toHaveAttribute('aria-disabled', 'true');
    await user.click(screen.getByRole('checkbox'));
    await user.click(button('Post on GitHub'));
    expect(request).toHaveBeenCalledWith('reviews.postUpdate', {
      sessionId: 's1',
      draft: 7,
      body: '',
      decisions: true,
    });
  });

  it('keeps the text of the owner when it cannot go out', async () => {
    const { user } = await show(withUpdate({ draft: draft() }), {
      'reviews.postUpdate': () => {
        throw new Error('GitHub does not answer.');
      },
    });
    await user.click(button('Edit first'));
    await user.type(screen.getByRole('textbox', { name: 'Update for dana' }), ' Please.');
    await user.click(button('Post on GitHub'));
    expect(await screen.findByText(/GitHub does not answer/)).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Update for dana' })).toHaveValue(
      `${draft().body} Please.`,
    );
  });

  it('discards the draft', async () => {
    const { user, request } = await show(withUpdate({ draft: draft() }));
    await user.click(button('Discard'));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('reviews.discardUpdate', { sessionId: 's1' }),
    );
  });

  it('says that the draft can be out of date, and offers a new one', async () => {
    const { user, request } = await show(withUpdate({ draft: draft({ outdated: true }) }));
    expect(screen.getByText(/can be out of date/)).toBeVisible();
    await user.click(button('Write a new one'));
    expect(request).toHaveBeenCalledWith('reviews.askUpdate', { sessionId: 's1' });
  });

  it('keeps the focus in the tab when a request replaces its button', async () => {
    const { user, change } = await show(withUpdate());
    await user.click(button('Write an update'));
    await change(withUpdate({ draft: draft({ state: 'asked', body: '' }) }));
    await screen.findByText(/writes an update/);
    expect(document.body).not.toHaveFocus();
    await change(withUpdate({ draft: draft({ outdated: true }) }));
    await user.click(await screen.findByRole('button', { name: 'Write a new one' }));
    await change(withUpdate({ draft: draft({ state: 'asked' }) }));
    await screen.findByText(/writes an update/);
    expect(document.body).not.toHaveFocus();
  });

  it('can close a draft without a text that replaced the one in the field', async () => {
    const { user, change, request } = await show(withUpdate({ draft: draft() }));
    await user.click(button('Edit first'));
    await change(withUpdate({ draft: draft({ at: 8, body: '' }) }));
    expect(await screen.findByText('Nothing waits for dana.')).toBeVisible();
    await user.click(button('Close'));
    expect(request).toHaveBeenCalledWith('reviews.discardUpdate', { sessionId: 's1' });
  });

  it('keeps what the owner typed and chose when another draft replaces the one in the field', async () => {
    const first = draft({ decisions: 'Mine.' });
    const { user, change, request } = await show(withUpdate({ draft: first }));
    await user.click(screen.getByRole('checkbox'));
    await user.click(button('Edit first'));
    const field = () => screen.findByRole('textbox', { name: 'Update for dana' });
    await user.type(await field(), ' Please.');
    // Such as a request from another window.
    await change(withUpdate({ draft: { ...first, state: 'asked', at: 8 } }));
    expect(await screen.findByText(/Claude writes an update/)).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    await change(withUpdate({ draft: { ...first, at: 9, body: 'The queue has no test.' } }));
    expect(await field()).toHaveValue(`${first.body} Please.`);
    expect(screen.getByText('The queue has no test.')).toBeVisible();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    await user.click(button('Post on GitHub'));
    expect(request).toHaveBeenCalledWith('reviews.postUpdate', {
      sessionId: 's1',
      draft: 9,
      body: `${first.body} Please.`,
      decisions: false,
    });
  });

  it('keeps what the owner typed when the new draft has no text', async () => {
    const { user, change, request } = await show(withUpdate({ draft: draft() }));
    await user.click(button('Edit first'));
    const field = screen.getByRole('textbox', { name: 'Update for dana' });
    await user.type(field, ' Please.');
    await change(withUpdate({ draft: draft({ at: 8, body: '' }) }));
    expect(await screen.findByText(/The text was removed while you edited it/)).toBeVisible();
    await user.click(button('Post on GitHub'));
    expect(request).toHaveBeenCalledWith('reviews.postUpdate', {
      sessionId: 's1',
      draft: 8,
      body: `${draft().body} Please.`,
      decisions: false,
    });
  });

  it('says that nothing is left, and has nothing to post', async () => {
    const { user, request } = await show(withUpdate({ draft: draft({ body: '' }) }));
    expect(screen.getByText('Nothing waits for dana.')).toBeVisible();
    noButton('Post on GitHub');
    await user.click(button('Close'));
    expect(request).toHaveBeenCalledWith('reviews.discardUpdate', { sessionId: 's1' });
  });

  it('can tell the author that only the owner has something to do', async () => {
    const decisions = 'I still have to decide about [`a.ts`, line 4](https://host/1).';
    const { user, request } = await show(withUpdate({ draft: draft({ body: '', decisions }) }));
    expect(screen.getByText('I still have to decide about a.ts, line 4.')).toBeVisible();
    expect(screen.queryByRole('checkbox')).toBeNull();
    noButton('Edit first');
    await user.click(button('Post on GitHub'));
    expect(request).toHaveBeenCalledWith('reviews.postUpdate', {
      sessionId: 's1',
      draft: 7,
      body: '',
      decisions: true,
    });
  });

  it('says next to a draft when the newest update went out', async () => {
    const comments = [2, 3, 1].map((day) =>
      hostComment({ id: `IC_${day}`, author: owner, createdAt: Date.UTC(2026, 11, day) }),
    );
    const host = { ...withUpdate().host!, comments };
    await show(withUpdate({ draft: draft(), sent: ['IC_2', 'IC_3', 'IC_1'] }, { host }));
    expect(screen.getByText(`Last update: ${when(Date.UTC(2026, 11, 3))}`)).toBeVisible();
  });

  it('is no comment to make a concern of', async () => {
    const comments = [hostComment({ id: 'IC_1', author: owner, body: 'Still open: the test.' })];
    const host = { ...withUpdate().host!, comments };
    const { user } = await show(withUpdate({ sent: ['IC_1'] }, { host, points: [] }));
    await user.click(screen.getByRole('tab', { name: /Everyone else/ }));
    await user.click(await screen.findByRole('button', { name: /Still open: the test/ }));
    noButton('Mark as a concern');
  });
});
