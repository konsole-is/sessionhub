import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Overview as OverviewData } from '@sessionhub/protocol';
import { keys } from '../../api/queries.ts';
import { installBridge } from '../../test/bridge.ts';
import { session } from '../../test/fixtures.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { Overview } from './Overview.tsx';

const overview = (patch: Partial<OverviewData> = {}): OverviewData => ({
  session: session(),
  status: null,
  lastMessage: null,
  children: [],
  artifacts: [],
  activity: [],
  ...patch,
});

const show = () =>
  renderWithQueries(<Overview sessionId="s1" onShowSession={vi.fn()} onOpenThreads={vi.fn()} />);

describe('Overview', () => {
  it('shows why an answer to a permission prompt failed', async () => {
    installBridge({
      'overview.get': () =>
        overview({ session: session({ state: 'needs_you', attention: 'Wants to run make' }) }),
      'sessions.answer': () => {
        throw new Error('The session ended');
      },
    });
    show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Allow once' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The session ended');
  });

  it('offers Allow and Deny for a permission prompt, whatever its text', async () => {
    installBridge({
      'overview.get': () =>
        overview({
          session: session({
            state: 'needs_you',
            attention: 'Edit retry.go',
            attentionKind: 'permission',
          }),
        }),
    });
    show();
    expect(await screen.findByRole('button', { name: 'Allow once' })).toBeInTheDocument();
  });

  it('offers no Allow or Deny for a review request, even one that starts with "Wants to"', async () => {
    installBridge({
      'overview.get': () =>
        overview({
          session: session({
            state: 'needs_you',
            attention: 'Wants to merge: a reviewer approved',
            attentionKind: 'review',
          }),
        }),
    });
    show();
    expect(await screen.findByText('Wants to merge: a reviewer approved')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow once' })).not.toBeInTheDocument();
  });

  it('says so when the prompt is gone and the answer did nothing', async () => {
    installBridge({
      'overview.get': () =>
        overview({ session: session({ state: 'needs_you', attention: 'Wants to run make' }) }),
      'sessions.answer': () => false,
    });
    show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Deny' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The prompt is gone');
  });

  it('drops the error of an answer when a new prompt comes', async () => {
    installBridge({
      'overview.get': () =>
        overview({ session: session({ state: 'needs_you', attention: 'Wants to run make' }) }),
      'sessions.answer': () => false,
    });
    const { client } = show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Deny' }));
    await screen.findByRole('alert');
    act(() =>
      client.setQueryData(
        keys.overview('s1'),
        overview({ session: session({ state: 'needs_you', attention: 'Wants to run tests' }) }),
      ),
    );
    expect(await screen.findByText('Wants to run tests')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('drops the error of an answer when the same prompt comes again after the session went on', async () => {
    const asking = overview({
      session: session({ state: 'needs_you', attention: 'Wants to run make' }),
    });
    installBridge({ 'overview.get': () => asking, 'sessions.answer': () => false });
    const { client } = show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Deny' }));
    await screen.findByRole('alert');
    const working = session({ state: 'working', attention: 'Wants to run make' });
    act(() => client.setQueryData(keys.overview('s1'), overview({ session: working })));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Deny' })).not.toBeInTheDocument(),
    );
    act(() => client.setQueryData(keys.overview('s1'), asking));
    expect(await screen.findByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  describe('summary age', () => {
    afterEach(() => vi.useRealTimers());

    it('says "just now" for a fresh report, and counts up while it shows', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      installBridge({
        'overview.get': () =>
          overview({
            status: { summary: 'Added retries', phases: [], diagram: null, at: Date.now() },
          }),
      });
      show();
      expect(await screen.findByText('· reported just now')).toBeInTheDocument();
      await act(async () => vi.advanceTimersByTime(5 * 60_000));
      expect(screen.getByText('· reported 5m ago')).toBeInTheDocument();
    });
  });

  describe('side panel', () => {
    afterEach(() => localStorage.clear());

    const withLists = () =>
      overview({
        artifacts: [
          {
            id: 1,
            sessionId: 's1',
            kind: 'pr',
            title: 'Fix the restore',
            url: 'https://github.com/test/widgets-api/pull/7',
            path: null,
            pr: null,
            savedCopy: false,
            createdAt: 1000,
          },
        ],
        activity: [{ id: 1, sessionId: 's1', at: 1000, text: 'You asked: fix it', tone: 'info' }],
      });

    it('shows the artifacts first, with the size of each list on its tab', async () => {
      installBridge({ 'overview.get': () => withLists() });
      show();
      expect(await screen.findByText('Fix the restore')).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Artifacts 1' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(screen.queryByText('You asked: fix it')).not.toBeInTheDocument();
    });

    it('shows the activity on its tab, and opens on that tab the next time', async () => {
      installBridge({ 'overview.get': () => withLists() });
      const first = show();
      await userEvent.setup().click(await screen.findByRole('tab', { name: 'Activity 1' }));
      expect(screen.getByText('You asked: fix it')).toBeInTheDocument();
      expect(screen.queryByText('Fix the restore')).not.toBeInTheDocument();
      first.unmount();
      show();
      expect(await screen.findByText('You asked: fix it')).toBeInTheDocument();
    });

    it('shows the worktrees of the session on their tab, with their number', async () => {
      installBridge({
        'overview.get': () => withLists(),
        'worktrees.list': ({ sessionId }) => [
          {
            path: '/w/feat-a',
            name: 'feat-a',
            branch: 'feat/a',
            repo: 'widgets',
            sessionId,
            createdAt: 1,
            state: 'no_pr',
            reason: 'No pull request has this branch.',
            pullRequest: null,
            mainCheckout: '/w',
            rootOf: [],
          },
        ],
      });
      show();
      await userEvent.setup().click(await screen.findByRole('tab', { name: 'Worktrees 1' }));
      expect(screen.getByText('No pull request has this branch.')).toBeInTheDocument();
      expect(screen.queryByText('Fix the restore')).not.toBeInTheDocument();
    });
  });
});
