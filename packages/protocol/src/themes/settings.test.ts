import { describe, expect, it } from 'vitest';
import { configSchema } from '../config.ts';
import {
  builtInThemes,
  deleteTheme,
  KEPT_THEME,
  keptTheme,
  midnight,
  resolveTheme,
  savedThemes,
  saveTheme,
  themeInUse,
  themeSettingsSchema,
} from './index.ts';

const neon = builtInThemes.find(({ id }) => id === 'neon')!;

const read = (theme?: unknown) => configSchema.parse(theme === undefined ? {} : { theme }).theme;

describe('the theme settings', () => {
  it('start with Midnight and with animations', () => {
    expect(read()).toEqual({ use: midnight.id, animations: true, kept: null, saved: [] });
  });

  it('never make the configuration invalid, and keep each value that can be read', () => {
    for (const broken of [null, 5, 'neon', []]) expect(read(broken)).toEqual(read());
    expect(read({ use: 7, animations: false })).toEqual({
      use: midnight.id,
      animations: false,
      kept: null,
      saved: [],
    });
    expect(read({ use: 'neon', animations: 'no' })).toEqual({
      use: 'neon',
      animations: true,
      kept: null,
      saved: [],
    });
  });

  it('keep the name of a theme from a newer version, which shows as Midnight here', () => {
    const settings = read({ use: 'aurora' });
    expect(settings.use).toBe('aurora');
    expect(themeInUse(settings)).toBe(midnight);
  });

  it('keep each saved theme that is an object, with an id that names only that theme', () => {
    const { saved } = read({
      saved: [
        { id: 'ocean', name: 'Ocean' },
        7,
        { id: 'ocean' },
        { id: 'neon' },
        {},
        { id: 'A b' },
      ],
    });
    expect(saved).toEqual([
      { id: 'ocean', name: 'Ocean' },
      { id: 'saved-1' },
      { id: 'saved-2' },
      { id: 'saved-3' },
      { id: 'saved-4' },
    ]);
    expect(read({ saved })).toEqual(read({ saved: [...saved] }));
    expect(read({ saved: 'all' }).saved).toEqual([]);
  });

  it('keep the id of a saved theme when one before it has none', () => {
    const settings = read({ use: 'saved-1', saved: [{}, { id: 'saved-1', name: 'Ocean' }] });
    expect(settings.saved).toEqual([{ id: 'saved-2' }, { id: 'saved-1', name: 'Ocean' }]);
    expect(themeInUse(settings).name).toBe('Ocean');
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
    expect(themeInUse(read({ use: KEPT_THEME, kept }))).toMatchObject(kept);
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
    const settings = read({ use: KEPT_THEME, kept });
    expect(themeInUse(settings).sections).toEqual({ sidebar: { background: '#102030' } });
    expect(keptTheme(settings)!.theme.sections.git!.background).toBe('#ffffff');
  });

  it('uses the base of Midnight when no text is readable in the whole app', () => {
    const base = { ...neon.base, background: '#ffffff', panel: '#000000' };
    const shown = themeInUse(read({ use: KEPT_THEME, kept: { ...neon, base } }));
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
      saved: [],
    });
    expect(resolveTheme(shown).clashes).toEqual([]);
    expect(shown.sections).toEqual({ git: sections.git });
  });
});

describe('the saved themes', () => {
  const own = (id: string, base = {}) => ({
    ...neon,
    id,
    name: id,
    base: { ...neon.base, ...base },
  });
  const ids = (settings: ReturnType<typeof read>) => settings.saved.map(({ id }) => id);
  const five = ['a', 'b', 'c', 'd', 'e'].map((id) => own(id));

  it('show when they are in use, and Midnight shows when the theme is gone', () => {
    const settings = read({ use: 'ocean', saved: [own('ocean', { corners: 3 })] });
    expect(themeInUse(settings)).toMatchObject({ id: 'ocean', base: { corners: 3 } });
    expect(themeInUse({ ...settings, saved: [] })).toBe(midnight);
  });

  it('keep the values of the owner beside what the app shows for them', () => {
    const [saved] = savedThemes(
      read({ saved: [own('clash', { background: '#ffffff', panel: '#000000' })] }),
    );
    expect(saved!.theme.base.background).toBe('#ffffff');
    expect(saved!.shown.base).toEqual(midnight.base);
    const [bare] = savedThemes(read({ saved: [{ base: { corners: 0 } }] }));
    expect(bare!.theme).toMatchObject({ name: 'My theme', description: '', base: { corners: 0 } });
    const [good] = savedThemes(read({ saved: [own('good')] }));
    expect(good!.shown).toBe(good!.theme);
  });

  it('get a new theme with and without a change of the app', () => {
    const saved = saveTheme(read(), own('ocean'), { apply: false });
    expect(saved).toMatchObject({ use: 'midnight', saved: [{ id: 'ocean' }] });
    expect(saveTheme(read(), own('ocean'), { apply: true }).use).toBe('ocean');
  });

  it('take a changed theme in its place', () => {
    const settings = saveTheme(read({ saved: five }), own('c', { corners: 0 }), { apply: false });
    expect(ids(settings)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(savedThemes(settings)[2]!.theme.base.corners).toBe(0);
  });

  it('take a sixth theme only in the place of another', () => {
    const settings = read({ use: 'b', saved: five });
    expect(() => saveTheme(settings, own('f'), { apply: false })).toThrow(
      'You have 5 saved themes',
    );
    const replaced = saveTheme(settings, own('f'), { apply: false, replace: 'b' });
    expect(ids(replaced)).toEqual(['a', 'f', 'c', 'd', 'e']);
    expect(replaced.use).toBe('f');
  });

  it('lose a deleted theme, and the app goes back to Midnight when it was in use', () => {
    const settings = read({ use: 'b', saved: five, kept: neon });
    expect(deleteTheme(settings, 'a')).toMatchObject({ use: 'b', kept: { name: 'Neon' } });
    expect(ids(deleteTheme(settings, 'a'))).toEqual(['b', 'c', 'd', 'e']);
    expect(deleteTheme(settings, 'b').use).toBe('midnight');
    expect(deleteTheme({ ...settings, use: KEPT_THEME }, KEPT_THEME)).toMatchObject({
      use: 'midnight',
      kept: null,
    });
  });
});
