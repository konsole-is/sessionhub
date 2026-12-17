import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ReviewCandidate, ReviewCandidates, Session } from '@sessionhub/protocol';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { StartReview } from './StartReview.tsx';

const candidate = (patch: Partial<ReviewCandidate> & Pick<ReviewCandidate, 'number'>) =>
  ({
    slug: 'acme/api',
    url: `https://github.com/acme/api/pull/${patch.number}`,
    title: 'A change',
    author: 'sam',
    headRefName: 'feat/change',
    baseRefName: 'main',
    draft: false,
    reviewRequested: false,
    repoPath: '/work/api',
    ...patch,
  }) satisfies ReviewCandidate;

const candidates = (patch: Partial<ReviewCandidates> = {}): ReviewCandidates => ({
  repositories: [
    { slug: 'acme/api', name: 'api', path: '/work/api' },
    { slug: 'acme/web', name: 'web', path: '/work/web' },
  ],
  pullRequests: [
    candidate({ number: 12, title: 'Renew the lease' }),
    candidate({ number: 14, title: 'Fix the cache', reviewRequested: true }),
    candidate({
      number: 3,
      slug: 'other/lib',
      title: 'Bump the parser',
      reviewRequested: true,
      repoPath: null,
    }),
    candidate({ number: 20, slug: 'acme/web', title: 'New header', repoPath: '/work/web' }),
  ],
  error: null,
  ...patch,
});

const started: Session = session({
  id: 'r1',
  title: 'Review #14',
  review: { slug: 'acme/api', number: 14, title: 'Fix the cache', author: 'sam' },
});

const show = (onStarted = vi.fn(), onClose = vi.fn()) => ({
  ...renderWithQueries(<StartReview onClose={onClose} onStarted={onStarted} />),
  onStarted,
  onClose,
});

const pullRequestList = () => screen.getByRole('list', { name: 'Pull requests' });
const rowTitles = () =>
  within(pullRequestList())
    .getAllByRole('button')
    .map((row) => row.querySelector('[data-title]')?.textContent);

describe('StartReview', () => {
  it('opens on the pull requests that ask for a review from the owner', async () => {
    installBridge({ 'reviews.candidates': () => candidates() });
    show();
    await screen.findByText('#14 Fix the cache');
    const sources = within(screen.getByRole('list', { name: 'Repositories' })).getAllByRole(
      'button',
    );
    expect(sources[0]).toHaveTextContent('Requested from you');
    expect(sources[0]).toHaveAttribute('aria-pressed', 'true');
    expect(rowTitles()).toEqual(['#14 Fix the cache', '#3 Bump the parser']);
    expect(within(pullRequestList()).getAllByText('Asked of you')).toHaveLength(2);
  });

  it('lists the pull requests of the repository that the owner picks', async () => {
    installBridge({ 'reviews.candidates': () => candidates() });
    show();
    await userEvent.setup().click(await screen.findByRole('button', { name: /^api/ }));
    expect(rowTitles()).toEqual(['#12 Renew the lease', '#14 Fix the cache']);
  });

  it('opens on the first repository when no pull request asks for a review', async () => {
    installBridge({
      'reviews.candidates': () =>
        candidates({ pullRequests: [candidate({ number: 12, title: 'Renew the lease' })] }),
    });
    show();
    await screen.findByText('#12 Renew the lease');
    expect(screen.getByRole('button', { name: /^api/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('turns off a pull request whose repository has no clone, and says why', async () => {
    installBridge({ 'reviews.candidates': () => candidates() });
    show();
    const row = (await screen.findByText('#3 Bump the parser')).closest('button')!;
    expect(row).toBeDisabled();
    expect(row).toHaveTextContent('Clone other/lib on this machine to review it');
  });

  it('starts the review of the picked pull request and reports its session', async () => {
    const { request } = installBridge({
      'reviews.candidates': () => candidates(),
      'reviews.start': () => started,
    });
    const { onStarted, client } = show();
    const other = session({ id: 's1' });
    client.setQueryData(keys.sessions, [other]);
    const user = userEvent.setup();
    await user.click(await screen.findByText('#14 Fix the cache'));
    await user.click(screen.getByRole('button', { name: 'Start review' }));
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(started));
    expect(request).toHaveBeenCalledWith('reviews.start', { repo: '/work/api', number: 14 });
    // The sidebar lists the session before the daemon's change notice comes.
    expect(client.getQueryData<Session[]>(keys.sessions)).toEqual([other, started]);
  });

  it('reads the sessions again after a start when it holds no list of them', async () => {
    installBridge({
      'reviews.candidates': () => candidates(),
      'reviews.start': () => started,
    });
    const { onStarted, client } = show();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const user = userEvent.setup();
    await user.click(await screen.findByText('#14 Fix the cache'));
    await user.click(screen.getByRole('button', { name: 'Start review' }));
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(started));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.sessions });
    // A list of the new session alone would hide every other session until the next read.
    expect(client.getQueryData(keys.sessions)).toBeUndefined();
  });

  it('starts one review when Start review is clicked twice', async () => {
    let finish: (session: Session) => void = () => {};
    const { request } = installBridge({
      'reviews.candidates': () => candidates(),
      'reviews.start': () => new Promise<Session>((resolve) => (finish = resolve)),
    });
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByText('#14 Fix the cache'));
    const start = screen.getByRole('button', { name: 'Start review' });
    await user.click(start);
    await user.click(start);
    finish(started);
    expect(request.mock.calls.filter(([method]) => method === 'reviews.start')).toHaveLength(1);
  });

  it('keeps Start review off until a pull request is picked', async () => {
    installBridge({ 'reviews.candidates': () => candidates() });
    show();
    await screen.findByText('#14 Fix the cache');
    expect(screen.getByRole('button', { name: 'Start review' })).toBeDisabled();
  });

  it('shows a failed start in the footer and stays open', async () => {
    installBridge({
      'reviews.candidates': () => candidates(),
      'reviews.start': () => {
        throw new Error('You have a pending review on this pull request on GitHub.');
      },
    });
    const { onStarted, onClose } = show();
    const user = userEvent.setup();
    await user.click(await screen.findByText('#14 Fix the cache'));
    await user.click(screen.getByRole('button', { name: 'Start review' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You have a pending review on this pull request on GitHub.',
    );
    expect(onStarted).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows a GitHub read that failed, with the pull requests it still has', async () => {
    installBridge({
      'reviews.candidates': () => candidates({ error: 'gh is not signed in' }),
    });
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('gh is not signed in');
    expect(screen.getByText('#14 Fix the cache')).toBeInTheDocument();
  });

  it('shows a request for the candidates that failed', async () => {
    installBridge({
      'reviews.candidates': () => {
        throw new Error('reviews are not built yet');
      },
    });
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('reviews are not built yet');
  });

  it('closes on Escape', async () => {
    installBridge({ 'reviews.candidates': () => candidates() });
    const { onClose } = show();
    await screen.findByText('#14 Fix the cache');
    await userEvent.setup().keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });
});
