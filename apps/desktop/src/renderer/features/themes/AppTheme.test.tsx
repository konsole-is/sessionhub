import { act, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { defaultConfig, type Config } from '@sessionhub/protocol';
import { builtInThemes, midnight, themeSettingsSchema } from '@sessionhub/protocol/themes';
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

describe('a drawing that an agent made', () => {
  const rain = '<svg xmlns="http://www.w3.org/2000/svg"><title>rain</title></svg>';
  const drawn = (drawing: string) => ({
    ...midnight,
    scenes: [{ sections: ['git' as const], place: 'fill' as const, drawing, opacity: 0.5 }],
  });
  const css = () => decodeURIComponent(document.querySelector('style')!.textContent);

  it('shows in a look to try, with the opacity of the theme', async () => {
    const drawing = vi.fn((_: { name: string }) => ({ svg: rain }));
    const { tryTheme } = installBridge({
      'config.get': () => withTheme({}),
      'theme.drawing': drawing,
    });
    renderWithQueries(<AppTheme />);
    act(() => tryTheme(drawn('drawing-rain'), false));
    await waitFor(() => expect(css()).toContain('<svg style="opacity:0.5!important" xmlns='));
    expect(css()).toContain('<title>rain</title>');
    expect(drawing).toHaveBeenCalledExactlyOnceWith({ name: 'drawing-rain' });
  });

  it.each([
    [true, 'shows again', true],
    [false, 'is gone again', false],
  ])('comes back in a look that has it, and after Keep = %s it %s', async (kept, _, shows) => {
    let svg: string | null = null;
    const drawing = vi.fn(() => ({ svg }));
    const { tryTheme } = installBridge({
      'config.get': () => withTheme({ use: 'kept', kept: { ...drawn('drawing-rain') } }),
      'theme.drawing': drawing,
    });
    renderWithQueries(<AppTheme />);
    await waitFor(() => expect(drawing).toHaveBeenCalled());
    svg = rain;
    act(() => tryTheme(drawn('drawing-rain'), false));
    await waitFor(() => expect(css()).toContain('<title>rain</title>'));
    if (!kept) svg = null;
    await act(async () => tryTheme(null, kept));
    await waitFor(() => expect(css().includes('<title>rain</title>')).toBe(shows));
  });

  it('leaves the rest of the theme in place when the drawing is gone', async () => {
    const drawing = vi.fn(() => ({ svg: null }));
    installBridge({
      'config.get': () => withTheme({ use: 'kept', kept: { ...drawn('drawing-gone') } }),
      'theme.drawing': drawing,
    });
    renderWithQueries(<AppTheme />);
    await waitFor(() => expect(drawing).toHaveBeenCalled());
    expect(accent()).toBe(midnightAccent);
    expect(css()).not.toContain('<title>rain</title>');
  });
});
