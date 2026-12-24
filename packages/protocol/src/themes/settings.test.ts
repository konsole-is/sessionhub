import { describe, expect, it } from 'vitest';
import { configSchema } from '../config.ts';
import {
  builtInThemes,
  KEPT_THEME,
  midnight,
  resolveTheme,
  themeInUse,
  themeSettingsSchema,
} from './index.ts';

const neon = builtInThemes.find(({ id }) => id === 'neon')!;

const read = (theme?: unknown) => configSchema.parse(theme === undefined ? {} : { theme }).theme;

describe('the theme settings', () => {
  it('start with Midnight and with animations', () => {
    expect(read()).toEqual({ use: midnight.id, animations: true, kept: null });
  });

  it('never make the configuration invalid, and keep each value that can be read', () => {
    for (const broken of [null, 5, 'neon', []]) expect(read(broken)).toEqual(read());
    expect(read({ use: 7, animations: false })).toEqual({
      use: midnight.id,
      animations: false,
      kept: null,
    });
    expect(read({ use: 'neon', animations: 'no' })).toEqual({
      use: 'neon',
      animations: true,
      kept: null,
    });
  });

  it('keep the name of a theme from a newer version, which shows as Midnight here', () => {
    const settings = read({ use: 'aurora' });
    expect(settings.use).toBe('aurora');
    expect(themeInUse(settings)).toBe(midnight);
  });

  it('do not share values between two configurations', () => {
    expect(read()).not.toBe(read());
  });
});

describe('themeInUse', () => {
  it('leaves the drawings out when animations are off', () => {
    const settings = themeSettingsSchema.parse({ use: 'christmas' });
    expect(themeInUse(settings).scenes).not.toHaveLength(0);
    expect(themeInUse({ ...settings, animations: false })).toMatchObject({
      id: 'christmas',
      scenes: [],
    });
  });

  it('is Midnight for a daemon that has no theme settings', () => {
    expect(themeInUse(undefined)).toBe(midnight);
  });

  it('shows the kept look, and Midnight when the file lost it', () => {
    const kept = { ...neon, id: KEPT_THEME, name: 'Deep water' };
    expect(themeInUse({ use: KEPT_THEME, animations: true, kept })).toMatchObject(kept);
    expect(themeInUse(read({ use: KEPT_THEME, kept: 'gone' }))).toBe(midnight);
  });

  it('uses the look of the whole app in a section that no text is readable in', () => {
    const kept = {
      ...neon,
      sections: {
        git: { background: '#ffffff', panel: '#000000' },
        sidebar: { background: '#102030' },
      },
    };
    const settings = { use: KEPT_THEME, animations: true, kept };
    expect(themeInUse(settings).sections).toEqual({ sidebar: { background: '#102030' } });
    expect(settings.kept.sections.git.background).toBe('#ffffff');
  });

  it('uses the base of Midnight when no text is readable in the whole app', () => {
    const base = { ...neon.base, background: '#ffffff', panel: '#000000' };
    const shown = themeInUse({ use: KEPT_THEME, animations: true, kept: { ...neon, base } });
    expect(shown.base).toEqual(midnight.base);
    expect(resolveTheme(shown).clashes).toEqual([]);
  });

  it('uses the base of Midnight when a section without its own look needs it', () => {
    // Text is readable on this base, but not in a sidebar, which has its own shade under the pointer.
    const base = { ...neon.base, background: '#787878', panel: '#848484' };
    const sidebar = { background: '#ffffff', panel: '#000000' };
    const sections = { sidebar, git: { background: '#102030', panel: '#102030' } };
    expect(resolveTheme({ ...neon, base }).clashes).not.toContainEqual(
      expect.objectContaining({ place: 'base' }),
    );
    const shown = themeInUse({
      use: KEPT_THEME,
      animations: true,
      kept: { ...neon, base, sections },
    });
    expect(resolveTheme(shown).clashes).toEqual([]);
    expect(shown.sections).toEqual({ git: sections.git });
  });
});
