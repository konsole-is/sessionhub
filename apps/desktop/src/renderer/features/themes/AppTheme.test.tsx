import { act, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultConfig, type Config } from '@sessionhub/protocol';
import { builtInThemes, midnight } from '@sessionhub/protocol/themes';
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

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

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
    renderWithQueries(<AppTheme />);
    await waitFor(() => expect(localStorage.getItem('sessionhub.theme')).not.toBeNull());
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
    const { tryTheme } = installBridge({ 'config.get': () => withTheme({ animations: false }) });
    renderWithQueries(<AppTheme />);
    await waitFor(() => expect(localStorage.getItem('sessionhub.theme')).toContain('false'));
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
    await waitFor(() => expect(css()).toContain('<svg opacity="0.5" xmlns='));
    expect(css()).toContain('<title>rain</title>');
    expect(drawing).toHaveBeenCalledExactlyOnceWith({ name: 'drawing-rain' });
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
    expect(css()).not.toContain('<svg opacity="0.5"');
  });
});
