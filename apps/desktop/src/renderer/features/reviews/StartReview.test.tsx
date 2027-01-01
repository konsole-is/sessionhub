import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { defaultConfig, FEATURES, type Feature, type ReviewCandidate } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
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
    state: 'open',
    reviewRequested: false,
    repoPath: '/work/api',
    ...patch,
  }) satisfies ReviewCandidate;

const lease = candidate({ number: 12, title: 'Renew the lease' });
const cache = candidate({ number: 14, title: 'Fix the cache', reviewRequested: true });
const parser = candidate({
  number: 3,
  slug: 'other/lib',
  title: 'Bump the parser',
  reviewRequested: true,
  repoPath: null,
});

type Handlers = Parameters<typeof installBridge>[0];

const show = (handlers: Handlers = {}, features: Feature[] = [...FEATURES]) => {
  const { request } = installBridge({
    'reviews.repositories': () => [
      { slug: 'acme/api', name: 'api', path: '/work/api' },
      { slug: 'acme/web', name: 'web', path: '/work/web' },
    ],
    'reviews.openPullRequests': () => [lease, cache],
    'reviews.requested': () => ({ pullRequests: [cache, parser], incomplete: null }),
    ...handlers,
  });
  window.sessionhub!.daemonInfo = async () => ({ app: '0.2.0', daemon: '0.1.0', features });
  const onStart = vi.fn();
  const onClose = vi.fn();
  return {
    ...renderWithQueries(<StartReview onClose={onClose} onStart={onStart} />),
    request,
    onStart,
    onClose,
    user: userEvent.setup(),
    calls: (name: string) => request.mock.calls.filter(([method]) => method === name),
  };
};

const field = () => screen.getByRole('combobox');
const options = () => screen.getAllByRole('option').map((row) => row.textContent);
const marked = () => screen.getByRole('option', { selected: true });

/** Goes to the pull requests of the repository api, with the keyboard. */
const openApi = async (user: ReturnType<typeof userEvent.setup>) => {
  await screen.findByRole('option', { name: /^api/ });
  await user.keyboard('api{Enter}');
  await screen.findByRole('option', { name: /#12/ });
};

describe('StartReview', () => {
  it('lists the requested reviews and the repositories, without a read of pull requests', async () => {
    const { calls } = show();
    await screen.findByRole('option', { name: /^api/ });
    expect(options()).toEqual([
      'Requested from youin any repository',
      'apiacme/api',
      'webacme/web',
    ]);
    expect(field()).toHaveFocus();
    expect(calls('reviews.openPullRequests')).toEqual([]);
    expect(calls('reviews.requested')).toEqual([]);
  });

  it('starts a review with the keyboard: a repository, a filter, a pull request', async () => {
    const { user, request, onStart } = show();
    await openApi(user);
    expect(request).toHaveBeenCalledWith('reviews.openPullRequests', { repo: '/work/api' });
    expect(field()).toHaveValue('');
    await user.keyboard('cache{Enter}{Enter}');
    expect(onStart).toHaveBeenCalledExactlyOnceWith({
      cwd: '/work/api',
      name: '#14 Fix the cache',
      review: { slug: 'acme/api', number: 14 },
    });
  });

  it('lets the agent approve when the owner says so, and keeps the focus in the field', async () => {
    const { user, onStart } = show({ 'config.get': defaultConfig });
    await openApi(user);
    const choice = await screen.findByRole('checkbox', {
      name: /^Let Claude approve if it finds nothing/,
    });
    expect(choice).not.toBeChecked();
    await user.click(choice);
    expect(choice).toBeChecked();
    expect(field()).toHaveFocus();
    await user.keyboard('cache{Enter}');
    expect(onStart).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        review: { slug: 'acme/api', number: 14, approveWithoutReview: true },
      }),
    );
  });

  it('starts that choice as the settings have it', async () => {
    const config = defaultConfig();
    config.reviews.follow.approveWithoutReview = true;
    const { user } = show({ 'config.get': () => config });
    await openApi(user);
    expect(await screen.findByRole('checkbox', { name: /^Let Claude approve/ })).toBeChecked();
  });

  it('lets the agent run the whole review, which includes the approval', async () => {
    const { user, onStart } = show({ 'config.get': defaultConfig });
    await openApi(user);
    const whole = await screen.findByRole('checkbox', { name: /^Let Claude run the whole review/ });
    const approves = screen.getByRole('checkbox', { name: /^Let Claude approve/ });
    expect(whole).not.toBeChecked();
    expect(whole).toHaveAccessibleName(
      /Claude comments, .* Each comment is marked \[Claude Autoreview\]\./,
    );
    expect(approves).toBeEnabled();
    await user.click(whole);
    expect(whole).toBeChecked();
    expect(approves).toBeChecked();
    expect(approves).toBeDisabled();
    expect(field()).toHaveFocus();
    await user.keyboard('cache{Enter}');
    expect(onStart).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ review: { slug: 'acme/api', number: 14, autoreview: true } }),
    );
  });

  it('gives the choice about the approval back when the agent does not run the review', async () => {
    const { user, onStart } = show({ 'config.get': defaultConfig });
    await openApi(user);
    const whole = await screen.findByRole('checkbox', { name: /^Let Claude run the whole review/ });
    await user.click(whole);
    await user.click(whole);
    const approves = screen.getByRole('checkbox', { name: /^Let Claude approve/ });
    expect(approves).not.toBeChecked();
    expect(approves).toBeEnabled();
    await user.keyboard('cache{Enter}');
    expect(onStart).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ review: { slug: 'acme/api', number: 14 } }),
    );
  });

  it('starts with the agent in charge when the settings say so', async () => {
    const config = defaultConfig();
    config.reviews.follow.autoreview = true;
    const { user } = show({ 'config.get': () => config });
    await openApi(user);
    expect(
      await screen.findByRole('checkbox', { name: /^Let Claude run the whole review/ }),
    ).toBeChecked();
  });

  it('uses non-approval wording and hides the approval option for an own pull request', async () => {
    const own = candidate({ number: 21, title: 'My change', author: 'owner', isOwn: true });
    const config = defaultConfig();
    config.reviews.follow.approveWithoutReview = true;
    const { user, onStart } = show({
      'config.get': () => config,
      'reviews.openPullRequests': () => [own, lease],
    });
    await screen.findByRole('option', { name: /^api/ });
    await user.keyboard('api{Enter}');
    await screen.findByRole('option', { name: /#21/ });
    expect(screen.queryByRole('checkbox', { name: /^Let Claude approve/ })).not.toBeInTheDocument();
    const whole = await screen.findByRole('checkbox', { name: /^Let Claude run the whole review/ });
    expect(whole).toHaveAccessibleName(
      /Claude comments, follows the fixes and notifies you when nothing is left\. Each comment is marked \[Claude Autoreview\]\./,
    );
    expect(whole).not.toHaveAccessibleName(/approves/);
    await user.click(whole);
    await user.keyboard('{Enter}');
    expect(onStart).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ review: { slug: 'acme/api', number: 21, autoreview: true } }),
    );
  });

  it('hides autoreview for an own pull request when the daemon lacks autoreview-own', async () => {
    const own = candidate({ number: 21, title: 'My change', author: 'owner', isOwn: true });
    const config = defaultConfig();
    config.reviews.follow.autoreview = true;
    config.reviews.follow.approveWithoutReview = true;
    const { user, onStart } = show(
      { 'config.get': () => config, 'reviews.openPullRequests': () => [own] },
      ['review-approval', 'autoreview'],
    );
    await screen.findByRole('option', { name: /^api/ });
    await user.keyboard('api{Enter}');
    await screen.findByRole('option', { name: /#21/ });
    await waitFor(() => expect(screen.queryByRole('checkbox')).not.toBeInTheDocument());
    await user.keyboard('{Enter}');
    expect(onStart).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ review: { slug: 'acme/api', number: 21 } }),
    );
  });

  it('offers only the approval when the daemon cannot run a review', async () => {
    const config = defaultConfig();
    config.reviews.follow.autoreview = true;
    const { user, onStart } = show({ 'config.get': () => config }, ['review-approval']);
    await openApi(user);
    const approves = await screen.findByRole('checkbox', { name: /^Let Claude approve/ });
    expect(screen.getAllByRole('checkbox')).toEqual([approves]);
    expect(approves).toBeEnabled();
    expect(approves).not.toBeChecked();
    await user.keyboard('cache{Enter}');
    expect(onStart).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ review: { slug: 'acme/api', number: 14 } }),
    );
  });

  it('does not offer that choice when the daemon cannot approve', async () => {
    const config = defaultConfig();
    config.reviews.follow.approveWithoutReview = true;
    const { user, onStart, request } = show({ 'config.get': () => config }, []);
    await openApi(user);
    await waitFor(() => expect(request).toHaveBeenCalledWith('config.get', {}));
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await user.keyboard('cache{Enter}');
    expect(onStart).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ review: { slug: 'acme/api', number: 14 } }),
    );
  });

  it('starts a review with clicks', async () => {
    const { user, onStart } = show();
    await user.click(await screen.findByRole('option', { name: /^api/ }));
    expect(field()).toHaveFocus();
    await user.click(await screen.findByRole('option', { name: /#12/ }));
    expect(onStart).toHaveBeenCalledExactlyOnceWith({
      cwd: '/work/api',
      name: '#12 Renew the lease',
      review: { slug: 'acme/api', number: 12 },
    });
  });

  it('moves the mark with the arrows and stops at the ends', async () => {
    const { user } = show();
    await openApi(user);
    expect(marked()).toHaveTextContent('#12');
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(marked()).toHaveTextContent('#14');
    expect(field()).toHaveAttribute('aria-activedescendant', marked().id);
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(marked()).toHaveTextContent('#12');
  });

  it('marks the row that the pointer moves over, but not one that shows under a resting pointer', async () => {
    const { user } = show();
    await openApi(user);
    const second = screen.getByRole('option', { name: /#14/ });
    fireEvent.mouseMove(second, { screenX: 5, screenY: 5 });
    fireEvent.mouseMove(second, { screenX: 5, screenY: 5 });
    expect(marked()).toHaveTextContent('#12');
    fireEvent.mouseMove(second, { screenX: 5, screenY: 6 });
    expect(marked()).toHaveTextContent('#14');
  });

  it('goes back to the repositories with Backspace only when the field is empty', async () => {
    const { user } = show();
    await openApi(user);
    await user.keyboard('x{Backspace}');
    expect(screen.getByRole('listbox')).toHaveAccessibleName('Pull requests');
    await user.keyboard('{Backspace}');
    expect(screen.getByRole('listbox')).toHaveAccessibleName('Repositories');
  });

  it('stays in the step while Backspace is held to empty the field', async () => {
    const { user } = show();
    await openApi(user);
    await user.keyboard('ab{Backspace>5/}');
    expect(field()).toHaveValue('');
    expect(screen.getByRole('listbox')).toHaveAccessibleName('Pull requests');
  });

  it('goes back with a click on the name of the choice, and keeps the focus in the field', async () => {
    const { user } = show();
    await openApi(user);
    await user.click(screen.getByRole('button', { name: 'api, back to the repositories' }));
    expect(screen.getByRole('listbox')).toHaveAccessibleName('Repositories');
    expect(field()).toHaveFocus();
  });

  it('does not start a pull request whose repository has no clone, and says why', async () => {
    const { user, onStart } = show();
    await screen.findByRole('option', { name: /^api/ });
    await user.keyboard('{Enter}');
    const row = await screen.findByRole('option', { name: /#3/ });
    expect(row).toHaveAttribute('aria-disabled', 'true');
    expect(row).toHaveTextContent('Clone other/lib on this machine to review it');
    await user.click(row);
    await user.keyboard('parser{Enter}');
    expect(onStart).not.toHaveBeenCalled();
  });

  it.each([
    ['at the first step', false],
    ['after a repository', true],
  ])('shows the pull request of a pasted link %s, and starts it', async (_step, inRepository) => {
    const url = 'https://github.com/acme/api/pull/9/files';
    const { user, request, onStart } = show({
      'reviews.resolveLink': () => candidate({ number: 9, title: 'Old export', state: 'merged' }),
    });
    await screen.findByRole('option', { name: /^api/ });
    if (inRepository) await openApi(user);
    await user.paste(` ${url}\n`);
    const row = await screen.findByRole('option', { name: /#9 Old export/ });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(within(row).getByText('Merged')).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith('reviews.resolveLink', { url });
    await user.keyboard('{Enter}');
    expect(onStart).toHaveBeenCalledExactlyOnceWith({
      cwd: '/work/api',
      name: '#9 Old export',
      review: { slug: 'acme/api', number: 9 },
    });
  });

  it('reads a link only after the typing stops, and drops the old result at once', async () => {
    const { user, calls, onStart } = show({
      'reviews.resolveLink': ({ url }) => candidate({ number: Number(url.split('/').at(-1)) }),
    });
    await user.click(field());
    await user.keyboard('https://github.com/acme/api/pull/12');
    expect(screen.getByRole('status')).toHaveTextContent('Looking for the pull request');
    await screen.findByRole('option', { name: /#12/ });
    expect(calls('reviews.resolveLink')).toHaveLength(1);
    await user.keyboard('3{Enter}');
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    await screen.findByRole('option', { name: /#123/ });
    expect(calls('reviews.resolveLink')).toHaveLength(2);
    expect(onStart).not.toHaveBeenCalled();
  });

  it('scrolls back to the first row with a new filter and a new step', async () => {
    const { user } = show();
    const list = screen.getByRole('listbox');
    await screen.findByRole('option', { name: /^api/ });
    list.scrollTop = 80;
    await user.keyboard('api');
    expect(list.scrollTop).toBe(0);
    list.scrollTop = 80;
    await user.keyboard('{Enter}');
    expect(list.scrollTop).toBe(0);
  });

  it('says so when a link finds no pull request, and shows the error of a link it cannot read', async () => {
    const { user } = show({
      'reviews.resolveLink': ({ url }) => {
        if (url.includes('issues')) throw new Error('This is not a link to a pull request.');
        return null;
      },
    });
    await user.click(field());
    await user.paste('https://github.com/acme/api/pull/999');
    expect(await screen.findByText(/does not exist, or you cannot see it/)).toBeInTheDocument();
    await user.clear(field());
    await user.paste('https://github.com/acme/api/issues/9');
    expect(await screen.findByRole('alert')).toHaveTextContent('not a link to a pull request');
  });

  it('says that the pull requests load', async () => {
    const { user } = show({ 'reviews.openPullRequests': () => new Promise(() => {}) });
    await screen.findByRole('option', { name: /^api/ });
    await user.keyboard('api{Enter}');
    expect(await screen.findByRole('status')).toHaveTextContent('Loading the open pull requests');
    expect(screen.queryByText(/No open pull requests/)).not.toBeInTheDocument();
  });

  it('says what is empty', async () => {
    const { user } = show({ 'reviews.openPullRequests': () => [] });
    await screen.findByRole('option', { name: /^api/ });
    await user.keyboard('zzz');
    expect(screen.getByText('No repository matches.')).toBeInTheDocument();
    await user.clear(field());
    await user.keyboard('api{Enter}');
    expect(await screen.findByText('No open pull requests in api.')).toBeInTheDocument();
    await user.keyboard('zzz');
    expect(screen.getByText('No open pull request matches.')).toBeInTheDocument();
  });

  it('shows why some requested reviews are missing, beside the ones that it has', async () => {
    const { user } = show({
      'reviews.requested': () => ({ pullRequests: [cache], incomplete: 'Sign in to acme.' }),
    });
    await user.click(screen.getByText('Requested from you'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Some pull requests are missing. Sign in to acme.',
    );
    expect(screen.getByRole('option', { name: /#14/ })).toBeInTheDocument();
  });

  it('shows a read of the pull requests that failed', async () => {
    const { user } = show({
      'reviews.openPullRequests': () => {
        throw new Error('gh is not logged in');
      },
    });
    await screen.findByRole('option', { name: /^api/ });
    await user.keyboard('api{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('gh is not logged in');
  });

  it('closes on Escape', async () => {
    const { user, onClose } = show();
    await screen.findByRole('option', { name: /^api/ });
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });
});
