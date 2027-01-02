import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { defaultConfig, type ArchivedWorktree } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { ArchivedWorktrees } from './ArchivedWorktrees.tsx';
import { openSettings, tabButton } from './settingsTestSetup.tsx';
import { SettingsView } from './SettingsView.tsx';

const row = (sessionId: string): ArchivedWorktree => ({
  sessionId,
  path: '/repo-' + sessionId,
  branch: 'feat/' + sessionId,
  head: 'a123',
  identity: sessionId,
  pullRequest: 'https://github.com/acme/widgets/pull/42',
  eligible: true,
  removed: false,
  reason: 'Merged pull request.',
});

it('hides the scan and its navigation link on an older daemon', async () => {
  await openSettings('repositories', {}, []);
  expect(screen.queryByText('Scan archived sessions')).toBeNull();
  expect(screen.queryAllByText('Archived worktrees')).toHaveLength(0);
});

it('offers the scan when the daemon supports cleanup', async () => {
  await openSettings('repositories');
  expect(await screen.findByRole('button', { name: 'Scan archived sessions' })).toBeVisible();
});

it.each(['scan', 'Scan archived sessions'])('finds the scan in Settings by “%s”', async (term) => {
  const { user } = await openSettings('general');
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), term);
  expect(screen.getByRole('button', { name: 'Scan archived sessions' })).toBeVisible();
});

it('scans on demand and confirms only the selected eligible folders', async () => {
  const user = userEvent.setup();
  const scan = vi.fn(() => [row('one'), row('two'), row('busy')]);
  const remove = vi.fn(({ selection }: { selection: ArchivedWorktree }) => ({
    ...selection,
    eligible: false,
    removed: true,
    reason: 'Removed',
  }));
  installBridge({
    'worktrees.archived': scan,
    'worktrees.checkArchived': ({ sessionId }) =>
      sessionId === 'busy'
        ? { ...row(sessionId), eligible: false, reason: 'A program uses this folder.' }
        : row(sessionId),
    'worktrees.removeArchived': remove,
  });
  renderWithQueries(<ArchivedWorktrees />);
  expect(scan).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Scan archived sessions' }));
  expect(await screen.findByText('A program uses this folder.')).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: '/repo-busy' })).toBeDisabled();
  await user.click(screen.getByRole('checkbox', { name: '/repo-one' }));
  await user.click(screen.getByRole('button', { name: 'Remove selected (1)' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText('/repo-one')).toBeInTheDocument();
  expect(dialog.queryByText('/repo-two')).not.toBeInTheDocument();
  expect(dialog.getByText(/generated files/)).toHaveTextContent(/branches/);
  await user.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(remove).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Remove selected (1)' }));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
  expect(await screen.findByText('Removed')).toBeInTheDocument();
  expect(remove).toHaveBeenCalledExactlyOnceWith({ selection: row('one') });
});

it('keeps the path visible when another window removes a worktree during the scan', async () => {
  const user = userEvent.setup();
  installBridge({
    'worktrees.archived': () => [row('gone')],
    'worktrees.checkArchived': () => ({
      ...row('gone'),
      path: '',
      eligible: false,
      reason: 'The worktree changed. Scan again.',
    }),
  });
  renderWithQueries(<ArchivedWorktrees />);
  await user.click(screen.getByRole('button', { name: 'Scan archived sessions' }));
  expect(await screen.findByText('The worktree changed. Scan again.')).toBeInTheDocument();
  expect(screen.getByText('/repo-gone')).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: '/repo-gone' })).toBeDisabled();
});

it('shows skipped and failed removals and continues through the selection', async () => {
  const user = userEvent.setup();
  installBridge({
    'worktrees.archived': () => [row('one'), row('two'), row('three')],
    'worktrees.checkArchived': ({ sessionId }) => row(sessionId),
    'worktrees.removeArchived': ({ selection }) => {
      if (selection.sessionId === 'one') throw new Error('Connection lost');
      return selection.sessionId === 'two'
        ? { ...selection, eligible: false, reason: 'Worktree changed.' }
        : { ...selection, removed: true, eligible: false, reason: 'Removed' };
    },
  });
  renderWithQueries(<ArchivedWorktrees />);
  await user.click(screen.getByRole('button', { name: 'Scan archived sessions' }));
  await user.click(await screen.findByRole('button', { name: 'Select all eligible' }));
  await user.click(screen.getByRole('button', { name: 'Remove selected (3)' }));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
  expect(await screen.findByText('Removed')).toBeInTheDocument();
  expect(screen.getByText(/Connection lost/)).toBeInTheDocument();
  expect(screen.getByText('Worktree changed.')).toBeInTheDocument();
});

it('stops after the current removal and keeps its result visible', async () => {
  const user = userEvent.setup();
  const pending = Promise.withResolvers<ArchivedWorktree>();
  const remove = vi.fn(() => pending.promise);
  installBridge({
    'worktrees.archived': () => [row('one'), row('two')],
    'worktrees.checkArchived': ({ sessionId }) => row(sessionId),
    'worktrees.removeArchived': remove,
  });
  renderWithQueries(<ArchivedWorktrees />);
  await user.click(screen.getByRole('button', { name: 'Scan archived sessions' }));
  await user.click(await screen.findByRole('button', { name: 'Select all eligible' }));
  await user.click(screen.getByRole('button', { name: 'Remove selected (2)' }));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
  expect(remove).toHaveBeenCalledWith({ selection: row('one') });
  await user.click(screen.getByRole('button', { name: 'Stop' }));
  pending.resolve({ ...row('one'), eligible: false, removed: true, reason: 'Removed' });
  expect(await screen.findByText('Cleanup stopped.')).toBeInTheDocument();
  expect(screen.getByText('Removed')).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: '/repo-two' })).toBeEnabled();
  expect(remove).toHaveBeenCalledTimes(1);
});

it('retains the confirmed batch and both results when switching Settings tabs', async () => {
  const user = userEvent.setup();
  const pending = Promise.withResolvers<ArchivedWorktree>();
  installBridge({
    'config.get': () => defaultConfig(),
    'repositories.list': () => [],
    'worktrees.archived': () => [row('one'), row('two')],
    'worktrees.checkArchived': ({ sessionId }) => row(sessionId),
    'worktrees.removeArchived': ({ selection }) =>
      selection.sessionId === 'one'
        ? pending.promise
        : { ...selection, eligible: false, reason: 'Folder busy.' },
  });
  renderWithQueries(<SettingsView initialSection="repositories" onClose={vi.fn()} />);
  await user.click(await screen.findByRole('button', { name: 'Scan archived sessions' }));
  await user.click(await screen.findByRole('button', { name: 'Select all eligible' }));
  await user.click(screen.getByRole('button', { name: 'Remove selected (2)' }));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
  await user.click(tabButton('General'));
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  pending.resolve({ ...row('one'), eligible: false, removed: true, reason: 'Removed' });
  await user.click(tabButton('Repositories'));
  expect(await screen.findByText('Folder busy.')).toBeVisible();
  expect(screen.getByText('Removed')).toBeVisible();
});
