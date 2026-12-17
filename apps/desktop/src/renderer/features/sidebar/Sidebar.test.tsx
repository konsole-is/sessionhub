import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ReviewCandidates, Session } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { groupSessions } from './grouping.ts';
import { Sidebar } from './Sidebar.tsx';

const review = session({
  id: 'r1',
  title: 'Review of the lease fix',
  state: 'working',
  review: { slug: 'acme/api', number: 7, title: 'Renew the lease', author: 'sam' },
});

const candidates: ReviewCandidates = {
  repositories: [{ slug: 'acme/api', name: 'api', path: '/work/api' }],
  pullRequests: [
    {
      slug: 'acme/api',
      number: 9,
      url: 'https://github.com/acme/api/pull/9',
      title: 'Fix the cache',
      author: 'sam',
      headRefName: 'fix/cache',
      baseRefName: 'main',
      draft: false,
      reviewRequested: true,
      repoPath: '/work/api',
    },
  ],
  error: null,
};

const show = (sessions: Session[], onSelect = vi.fn()) => {
  renderWithQueries(
    <Sidebar
      grouped={groupSessions(sessions)}
      selectedId={null}
      onSelect={onSelect}
      onOpenLauncher={vi.fn()}
      onOpenRestart={vi.fn()}
      onOpenSettings={vi.fn()}
      width={280}
    />,
  );
  return { onSelect };
};

describe('Sidebar reviews', () => {
  it('lists a review session under Reviews by its pull request, not among the sessions', async () => {
    installBridge();
    const { onSelect } = show([session({ id: 's1', title: 'Plain work' }), review]);
    const reviews = screen.getByRole('list', { name: 'Reviews' });
    const row = within(reviews).getByRole('button', { name: /#7 Renew the lease/ });
    expect(row).toHaveTextContent('acme/api');
    expect(within(reviews).queryByText('Plain work')).not.toBeInTheDocument();
    await userEvent.setup().click(row);
    expect(onSelect).toHaveBeenCalledWith('r1');
  });

  it('opens the picker from the + of Reviews and selects the started review session', async () => {
    const started = session({
      id: 'r2',
      review: { slug: 'acme/api', number: 9, title: 'Fix the cache', author: 'sam' },
    });
    const { request } = installBridge({
      'reviews.candidates': () => candidates,
      'reviews.start': () => started,
    });
    const { onSelect } = show([]);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Start a review' }));
    const dialog = screen.getByRole('dialog', { name: 'Start a review' });
    await user.click(await within(dialog).findByText('#9 Fix the cache'));
    await user.click(within(dialog).getByRole('button', { name: 'Start review' }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith('r2'));
    expect(request).toHaveBeenCalledWith('reviews.start', { repo: '/work/api', number: 9 });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
