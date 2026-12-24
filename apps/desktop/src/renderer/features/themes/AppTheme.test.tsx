import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { defaultConfig, type Config } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { SettingsView } from '../settings/SettingsView.tsx';
import { AppTheme } from './AppTheme.tsx';

const withTheme = (theme: Partial<Config['theme']>): Config => {
  const config = defaultConfig();
  return { ...config, theme: { ...config.theme, ...theme } };
};

const page = () => getComputedStyle(document.documentElement);
const accent = () => page().getPropertyValue('--accent').trim();
const midnightAccent = '#8fb4ff';

beforeEach(() => localStorage.clear());

describe('AppTheme', () => {
  it('starts in the theme of the last time while the daemon does not answer', async () => {
    installBridge({ 'config.get': () => withTheme({ use: 'phosphor' }) });
    const answered = renderWithQueries(<AppTheme />);
    await waitFor(() => expect(accent()).not.toBe(midnightAccent));
    const phosphor = accent();
    answered.unmount();

    installBridge({ 'config.get': () => new Promise<never>(() => {}) });
    renderWithQueries(<AppTheme />);
    expect(accent()).toBe(phosphor);
  });

  it('shows Midnight when what it kept is broken', () => {
    localStorage.setItem('sessionhub.theme', '{"use":');
    installBridge({ 'config.get': () => new Promise<never>(() => {}) });
    renderWithQueries(<AppTheme />);
    expect(accent()).toBe(midnightAccent);
  });
});

describe('the Themes page', () => {
  const setup = (config: Config) => {
    const bridge = installBridge({ 'config.get': () => config });
    renderWithQueries(
      <>
        <AppTheme />
        <SettingsView onClose={() => {}} initialSection="themes" />
      </>,
    );
    return { ...bridge, user: userEvent.setup() };
  };

  it('changes the app at once, marks the theme in use and keeps the focus', async () => {
    const { user, saveConfig } = setup(withTheme({ animations: false }));
    const apply = await screen.findByRole('button', { name: 'Apply Neon' });
    expect(screen.getByRole('button', { name: 'Midnight is in use' })).toBeVisible();
    await user.click(apply);
    await waitFor(() => expect(accent()).not.toBe(midnightAccent));
    expect(saveConfig.mock.lastCall![0].theme).toEqual({ use: 'neon', animations: false });
    expect(screen.getByRole('button', { name: 'Neon is in use' })).toHaveFocus();
  });

  it('turns the animations off and keeps the theme', async () => {
    const { user, saveConfig } = setup(withTheme({ use: 'christmas' }));
    await user.click(await screen.findByRole('switch', { name: 'Animate themes' }));
    expect(saveConfig.mock.lastCall![0].theme).toEqual({ use: 'christmas', animations: false });
  });

  it('says what to do when the daemon is older than the app', async () => {
    const older = withTheme({});
    Reflect.deleteProperty(older, 'theme');
    setup(older);
    expect(await screen.findByText('Restart the sessionhub daemon to use themes.')).toBeVisible();
  });
});
