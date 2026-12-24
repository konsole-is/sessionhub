import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { defaultConfig, type Config } from '@sessionhub/protocol';
import { beforeEach, expect, it, vi } from 'vitest';
import { loadPage } from '../../load-page.ts';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { markTour } from './taken.ts';
import { TourOffer } from './TourOffer.tsx';

// jsdom cannot load a page.
vi.mock('../../load-page.ts', () => ({ loadPage: vi.fn() }));

beforeEach(() => {
  localStorage.clear();
  vi.mocked(loadPage).mockClear();
});

const codex = () => ({ ...defaultConfig(), defaultAgent: 'codex' });

function show(readConfig: () => Config | Promise<Config> = codex) {
  installBridge({ 'config.get': readConfig });
  const onDismiss = vi.fn();
  const view = renderWithQueries(<TourOffer tour="reviews" onDismiss={onDismiss} />);
  return { ...view, onDismiss, user: userEvent.setup() };
}
const offer = () => screen.queryByRole('button', { name: 'Take the reviews tour' });

it('starts the tour for the default agent, after the user agrees to lose text', async () => {
  let answer: (config: Config) => void = () => {};
  const { user } = show(() => new Promise((done) => (answer = done)));
  await user.click(offer()!);
  expect(loadPage).not.toHaveBeenCalled();
  const dialog = screen.getByRole('dialog', { name: 'Start the reviews tour?' });
  const start = within(dialog).getByRole('button', { name: 'Start' });
  await user.click(start);
  expect(loadPage).not.toHaveBeenCalled();
  answer(codex());
  await waitFor(() => expect(start).toHaveAttribute('aria-disabled', 'false'));
  await user.click(start);
  expect(loadPage).toHaveBeenCalledExactlyOnceWith({
    page: 'tour',
    tour: 'reviews',
    defaultAgent: 'codex',
  });
});

it('does not start while nobody can read the default agent', async () => {
  const { user } = show(() => {
    throw new Error('The daemon did not answer');
  });
  await user.click(offer()!);
  const dialog = within(screen.getByRole('dialog'));
  expect(await dialog.findByText('The daemon did not answer')).toBeVisible();
  await user.click(dialog.getByRole('button', { name: 'Start' }));
  expect(loadPage).not.toHaveBeenCalled();
});

it('stays after Cancel', async () => {
  const { user } = show();
  await user.click(offer()!);
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(offer()).toBeVisible();
});

it('does not come back after the user dismisses it', async () => {
  const { user, unmount, onDismiss } = show();
  await user.click(screen.getByRole('button', { name: 'Dismiss the reviews tour' }));
  expect(offer()).toBeNull();
  expect(onDismiss).toHaveBeenCalledOnce();
  unmount();
  show();
  expect(offer()).toBeNull();
});

it('does not show after the user took this tour, and shows after another one', () => {
  markTour('sessions', 'taken');
  const { unmount } = show();
  expect(offer()).toBeVisible();
  unmount();
  markTour('reviews', 'taken');
  show();
  expect(offer()).toBeNull();
});
