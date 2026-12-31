import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { defaultConfig, FEATURES, type Config, type Feature } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { SettingsView, type SectionId } from './SettingsView.tsx';

/**
 * Opens Settings on the tab `section`, with the reviews settings `reviews` over the defaults, and
 * a daemon that names `features`, once they are there. `saved` gives the configuration of the last save.
 */
export async function openSettings(
  section: SectionId,
  reviews: Partial<Config['reviews']> = {},
  features: Feature[] | Promise<Feature[]> = [...FEATURES],
) {
  const current = defaultConfig();
  current.reviews = { ...current.reviews, ...reviews };
  const daemonInfo = vi.fn(async () => ({
    app: '0.0.0',
    daemon: '0.0.0',
    features: await features,
  }));
  const bridge = { ...installBridge({ 'config.get': () => current }), daemonInfo };
  window.sessionhub!.daemonInfo = daemonInfo;
  renderWithQueries(<SettingsView onClose={() => {}} initialSection={section} />);
  const user = userEvent.setup();
  await screen.findAllByRole('heading', { level: 3 });
  const saved = () => bridge.saveConfig.mock.calls.at(-1)![0] as Config;
  return { user, saved, bridge };
}

/** The row of the setting that `control` belongs to. */
export const rowOf = (control: HTMLElement) =>
  control.closest('[class*="rowControl"]')!.parentElement!;

const navigation = () => screen.getByRole('navigation', { name: 'Settings sections' });

/** The button of the tab `name` in the sidebar. */
export const tabButton = (name: string) => within(navigation()).getByRole('button', { name });

/** The button of the tab `name` in the sidebar, once the page shows it. */
export const findTab = async (name: string) =>
  within(await screen.findByRole('navigation', { name: 'Settings sections' })).findByRole(
    'button',
    { name },
  );
