import { describe, expect, it } from 'vitest';
import { blend, contrast, rgb } from './color.ts';
import { midnight, resolveTheme, type Theme } from './index.ts';

const withBase = (base: Partial<Theme['base']>): Theme => ({
  ...midnight,
  sections: {},
  base: { ...midnight.base, ...base },
});

describe('resolveTheme', () => {
  it('names the section and the two colors when no text color is readable on both', () => {
    const theme = {
      ...midnight,
      sections: { git: { background: '#ffffff', panel: '#101010' } },
    };
    expect(resolveTheme(theme).clashes).toEqual([{ place: 'git', colors: ['#101010', '#ffffff'] }]);
  });

  it('counts the middle of a gradient, where two colors can meet in one that hides the text', () => {
    const { clashes } = resolveTheme(
      withBase({ background: { angle: 90, stops: ['#000000', '#e0e0e0'] }, panel: '#000000' }),
    );
    expect(clashes.map(({ place }) => place)).toContain('base');
  });

  it('gives dark text to a light section and light text to a dark one', () => {
    const { values } = resolveTheme({
      ...midnight,
      sections: { sidebar: { background: '#ffffff', panel: '#f4f4f6' } },
    });
    expect(parseInt(values.sidebar.text!.slice(1, 3), 16)).toBeLessThan(0x40);
    expect(values.base.text).toBe('#ededf0');
  });

  it('keeps a chosen color for dots, and reports the shade that text shows instead', () => {
    const { values, shifts } = resolveTheme(withBase({ accent: '#2b3a80' }));
    expect(values.base.accent).toBe('#2b3a80');
    expect(values.base['accent-text']).not.toBe('#2b3a80');
    expect(shifts).toContainEqual({
      place: 'base',
      name: 'Accent',
      from: '#2b3a80',
      to: values.base['accent-text'],
    });
  });

  it('shifts the focus outline less than text, because an outline needs less contrast', () => {
    const outline = (accent: string) => resolveTheme(withBase({ accent })).values.base.focus;
    expect(outline(midnight.base.accent)).toBe(midnight.base.accent);
    expect(outline('#5a6fd0')).toBe('#5a6fd0');
    expect(outline('#20264a')).not.toBe('#20264a');
  });

  it('gives a section the look of the whole app until it sets its own', () => {
    const { values } = resolveTheme({
      ...withBase({ accent: '#ffcc00' }),
      sections: { git: { danger: '#ff8888' } },
    });
    expect(values.git).toMatchObject({ accent: '#ffcc00', danger: '#ff8888' });
    expect(values.overview!.danger).toBe(midnight.base.danger);
  });

  it('keeps the mark of tests visible on a selection with a dark accent', () => {
    const { values } = resolveTheme(
      withBase({ background: '#ffffff', panel: '#d8d8d8', accent: '#000000' }),
    );
    const { bg, 'accent-tint': tint, 'test-lines': tests } = values.base;
    const amount = Number(/([\d.]+)\)$/.exec(tint!)![1]);
    for (const under of [bg!, '#d8d8d8'])
      expect(contrast(rgb(tests!), blend(rgb('#000000'), rgb(under), amount))).toBeGreaterThan(3);
  });

  it('keeps the grays of Midnight in a copy that changes only the accent', () => {
    const { values } = resolveTheme({
      ...midnight,
      id: 'mine',
      base: { ...midnight.base, accent: '#ffcc00' },
    });
    expect(values.base).toMatchObject({ text: '#ededf0', 'surface-hover': '#1f1f23' });
  });

  it('takes a border color of its own on the ground of Midnight', () => {
    const { values } = resolveTheme({
      ...midnight,
      sections: { dialogs: { border: { ...midnight.base.border, color: '#ff0000' } } },
    });
    expect(values.base['border-strong']).toBe('#34343b');
    expect(rgb(values.dialogs['border-strong']!)[0]).toBeGreaterThan(200);
  });

  it('keeps the gradient of the panels where the section has another background', () => {
    const { values } = resolveTheme({
      ...midnight,
      sections: {
        sidebar: { background: '#151518', panel: { angle: 90, stops: ['#101020', '#201010'] } },
      },
    });
    expect(values.sidebar['panel-fill']).toBe('linear-gradient(90deg, #101020, #201010)');
    expect(values.sidebar.ground).toBe('#151518');
  });

  it('paints terminals in one color when the app has a gradient', () => {
    const { values } = resolveTheme(
      withBase({ background: { angle: 0, stops: ['#101020', '#201010'] } }),
    );
    expect(values.terminals.ground).toMatch(/^#[0-9a-f]{6}$/);
    expect(values.overview.ground).toContain('linear-gradient');
  });

  // A gray between these is about as far from white as from black.
  it.each(['#707070', '#747474', '#757575', '#767676', '#7a7a7a', '#2b3a80', '#ffcc00'])(
    'keeps text readable on a button filled with %s, also under the pointer',
    (accent) => {
      const { values } = resolveTheme(withBase({ accent, attention: accent, success: accent }));
      const base = values.base;
      for (const name of ['accent', 'accent-hover', 'attention', 'done'])
        expect(contrast(rgb(base[`on-${name}`]!), rgb(base[name]!)), name).toBeGreaterThanOrEqual(
          4.5,
        );
    },
  );

  it('lets the terminal raise the contrast of its text on every ground but the one of Midnight', () => {
    const light = resolveTheme(withBase({ background: '#ffffff', panel: '#ffffff' }));
    expect(light.values.terminals['terminal-contrast']).toBe('4.5');
    expect(resolveTheme(midnight).values.terminals['terminal-contrast']).toBe('1');
  });

  it('finds the darkest point of a gradient, wherever it is', () => {
    // Black text has 4.55 on each quarter of this gradient, and 4.43 between two of them.
    const background = { angle: 90, stops: ['#82f253', '#e60b59'] };
    const theme = {
      ...withBase({ background, panel: '#ffffff' }),
      sections: {},
    };
    expect(resolveTheme(theme).clashes.map(({ place }) => place)).toContain('base');
  });

  it('refuses a theme whose buttons hide their text under the pointer', () => {
    const { clashes } = resolveTheme(
      withBase({ background: '#606060', panel: '#606060', accent: '#ffffff' }),
    );
    const { colors } = clashes.find(({ place }) => place === 'base')!;
    expect(colors[1]).toBe('#797979');
  });

  it('gives every popup the shadow of the dialogs, and none at strength 0', () => {
    const popup = (strength: number) =>
      resolveTheme({
        ...midnight,
        sections: { dialogs: { shadow: { color: '#102030', strength } } },
      }).values;
    expect(popup(0).dialogs['popup-shadow']).toBe('rgba(16, 32, 48, 0)');
    expect(popup(0.25).reviews['popup-shadow']).toBe('rgba(16, 32, 48, 0.5)');
    expect(resolveTheme(midnight).values.base['popup-shadow']).toBe('rgba(0, 0, 0, 1)');
  });

  it('paints the floating panel in its own background', () => {
    const { values } = resolveTheme({
      ...midnight,
      sections: { 'floating-panel': { background: '#203040' } },
    });
    expect(values['floating-panel']['surface-fill']).toBe('#203040');
    expect(resolveTheme(midnight).values['floating-panel']['surface-fill']).toBe('#151518');
  });
});
