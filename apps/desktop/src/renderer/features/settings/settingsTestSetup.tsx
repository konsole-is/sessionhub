import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { defaultConfig, type Config } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { SettingsView, type SectionId } from './SettingsView.tsx';

/**
 * Opens Settings on the tab `section`, with the reviews settings `reviews` over the defaults.
 * `saved` gives the configuration of the last save.
 */
export async function openSettings(section: SectionId, reviews: Partial<Config['reviews']> = {}) {
  const current = defaultConfig();
  current.reviews = { ...current.reviews, ...reviews };
  const bridge = installBridge({ 'config.get': () => current });
  renderWithQueries(<SettingsView onClose={() => {}} initialSection={section} />);
  const user = userEvent.setup();
  await screen.findAllByRole('heading', { level: 3 });
  const saved = () => bridge.saveConfig.mock.calls.at(-1)![0] as Config;
  return { user, saved, bridge };
}

/** The row of the setting that `control` belongs to. */
export const rowOf = (control: HTMLElement) =>
  control.closest('[class*="rowControl"]')!.parentElement!;
