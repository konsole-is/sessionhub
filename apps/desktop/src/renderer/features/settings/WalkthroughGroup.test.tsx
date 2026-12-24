import { screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { loadPage } from '../../load-page.ts';
import { openSettings } from './settingsTestSetup.tsx';

// jsdom cannot load a page.
vi.mock('../../load-page.ts', () => ({ loadPage: vi.fn() }));

beforeEach(() => vi.mocked(loadPage).mockClear());

const startButton = () => screen.findByRole('button', { name: 'Start the sessions tour' });

it('starts a tour only after the owner agrees to lose text that is not sent', async () => {
  const { user } = await openSettings('general');
  await user.click(await startButton());
  const dialog = screen.getByRole('dialog', { name: 'Start the sessions tour?' });
  expect(dialog).toHaveTextContent('Text that you did not send is lost');
  expect(loadPage).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole('button', { name: 'Start' }));
  expect(loadPage).toHaveBeenCalledExactlyOnceWith({ page: 'tour', tour: 'sessions' });
});

it('stays in Settings after Cancel', async () => {
  const { user } = await openSettings('general');
  await user.click(await startButton());
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(loadPage).not.toHaveBeenCalled();
});

it('shows for a search of the word tour', async () => {
  const { user } = await openSettings('git');
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'tour');
  expect(await startButton()).toBeVisible();
});
