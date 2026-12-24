import { act, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { defaultConfig, type Config } from '@sessionhub/protocol';
import { builtInThemes, themeSettingsSchema } from '@sessionhub/protocol/themes';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { AppTheme } from './AppTheme.tsx';

const withTheme = (theme: Partial<Config['theme']>): Config => {
  const config = defaultConfig();
  return { ...config, theme: { ...config.theme, ...theme } };
};

const page = () => getComputedStyle(document.documentElement);
const accent = () => page().getPropertyValue('--accent').trim();
const midnightAccent = '#8fb4ff';
const phosphorAccent = builtInThemes.find(({ id }) => id === 'phosphor')!.base.accent;

describe('AppTheme', () => {
  it('starts in the theme of the configuration file, then follows the daemon', async () => {
    const answer = Promise.withResolvers<Config>();
    installBridge({ 'config.get': () => answer.promise });
    window.sessionhub!.startTheme = themeSettingsSchema.parse({ use: 'phosphor' });
    renderWithQueries(<AppTheme />);
    expect(accent()).toBe(phosphorAccent);
    answer.resolve(withTheme({ use: 'midnight' }));
    await waitFor(() => expect(accent()).toBe(midnightAccent));
  });

  it('starts in Midnight when the app does not know the theme of the file', () => {
    installBridge({ 'config.get': () => new Promise<never>(() => {}) });
    renderWithQueries(<AppTheme />);
    expect(accent()).toBe(midnightAccent);
  });
});

describe('a look to try', () => {
  const neon = builtInThemes.find(({ id }) => id === 'neon')!;

  it('shows at once and goes away when the owner does not keep it', async () => {
    const { tryTheme } = installBridge({ 'config.get': () => withTheme({}) });
    renderWithQueries(<AppTheme />);
    act(() => tryTheme(neon, false));
    expect(accent()).toBe(neon.base.accent);
    act(() => tryTheme(null, false));
    expect(accent()).toBe(midnightAccent);
  });

  it('stays without a flash of the old look when the owner keeps it', async () => {
    let answer = withTheme({});
    let release = () => {};
    let wait = Promise.resolve();
    const { tryTheme } = installBridge({ 'config.get': () => wait.then(() => answer) });
    window.sessionhub!.startTheme = themeSettingsSchema.parse({ use: 'phosphor' });
    renderWithQueries(<AppTheme />);
    await waitFor(() => expect(accent()).toBe(midnightAccent));
    act(() => tryTheme(neon, false));
    wait = new Promise((resolve) => (release = resolve));
    answer = withTheme({ use: 'kept', kept: { ...neon, base: { ...neon.base, corners: 0 } } });
    act(() => tryTheme(null, true));
    expect(accent()).toBe(neon.base.accent);
    expect(page().getPropertyValue('--radius')).not.toBe('0px');
    release();
    await waitFor(() => expect(page().getPropertyValue('--radius')).toBe('0px'));
    expect(accent()).toBe(neon.base.accent);
  });

  it('moves only when animations are on', async () => {
    const { tryTheme } = installBridge({
      'config.get': () => withTheme({ use: 'phosphor', animations: false }),
    });
    renderWithQueries(<AppTheme />);
    await waitFor(() => expect(accent()).toBe(phosphorAccent));
    act(() =>
      tryTheme(
        builtInThemes.find(({ id }) => id === 'christmas')!,
        false,
      ),
    );
    expect(document.head.innerHTML + document.body.innerHTML).not.toContain('background:url(');
  });
});
