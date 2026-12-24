import { describe, expect, it } from 'vitest';
import { builtInThemes, midnight, readTheme, resolveTheme } from './index.ts';

describe('readTheme', () => {
  it.each([
    ['nothing', undefined],
    ['text', 'dark'],
    ['a list', []],
    ['wrong parts', { base: 4, sections: [], states: null, code: 'x', terminal: 1, scenes: {} }],
  ])('gives a complete theme for %s', (_name, value) => {
    const { theme, problems } = readTheme(value, midnight);
    expect(theme).toEqual(midnight);
    expect(problems).not.toEqual([]);
  });

  it.each(builtInThemes.map((theme) => [theme.name, theme] as const))(
    'reads %s back as it was written',
    (_name, { seasonal, ...theme }) => {
      const fallback = { ...midnight, sections: {} };
      expect(readTheme(JSON.parse(JSON.stringify(theme)), fallback)).toEqual({
        theme,
        problems: [],
      });
      expect(seasonal ?? true).toBe(true);
    },
  );

  it('changes only what the value names, and reads colors in any case', () => {
    const { theme, problems } = readTheme(
      { base: { accent: '#FFCC00' }, sections: { sidebar: { border: { width: 3 } } } },
      midnight,
    );
    expect(problems).toEqual([]);
    expect(theme.base).toEqual({ ...midnight.base, accent: '#ffcc00' });
    expect(theme.sections.sidebar).toEqual({
      ...midnight.sections.sidebar,
      border: { ...midnight.base.border, width: 3 },
    });
  });

  it('gives a border of a section the new color of the whole app', () => {
    const { theme } = readTheme(
      {
        base: { border: { color: '#445566' } },
        sections: { git: { border: { style: 'dashed' } } },
      },
      midnight,
    );
    expect(theme.sections.git?.border).toEqual({ color: '#445566', width: 1, style: 'dashed' });
  });

  it('says where a value is wrong and what it must be', () => {
    const { problems } = readTheme(
      { base: { accent: 'red', padding: 4 }, sections: { footer: {}, git: { corners: 9 } } },
      midnight,
    );
    expect(problems).toEqual([
      'base.accent must be a color such as "#8fb4ff"',
      'base.padding is not a value of a theme',
      'sections.footer is not a value of a theme',
      'sections.git.corners must be a number from 0 to 3',
    ]);
  });

  it('refuses a gradient for terminals and keeps their color', () => {
    const { theme, problems } = readTheme(
      { sections: { terminals: { background: { angle: 0, stops: ['#000000', '#111111'] } } } },
      builtInThemes[1]!,
    );
    expect(problems).toEqual(['sections.terminals.background must be one color, not a gradient']);
    expect(theme.sections.terminals).toEqual(builtInThemes[1]!.sections.terminals);
  });

  it('lets no value end the style that it is written into', () => {
    const attack = 'x;} body{display:none} /*';
    const everywhere = {
      name: attack,
      base: {
        background: attack,
        panel: { angle: attack, stops: [attack, attack] },
        border: { color: attack, width: attack, style: attack },
        shadow: { color: attack, strength: attack },
        accent: `#ffffff${attack}`,
        interfaceFont: `Inter', ${attack}`,
        codeFont: "a'b",
      },
      states: { working: attack },
      code: { comment: attack },
      terminal: { cursor: attack, selection: attack, palette: Array(16).fill(attack) },
      scenes: [{ sections: ['git'], place: 'fill', drawing: `../${attack}`, opacity: attack }],
    };
    const { theme } = readTheme(everywhere, midnight);
    expect(JSON.stringify(resolveTheme(theme).values)).toBe(
      JSON.stringify(resolveTheme(midnight).values),
    );
    expect(theme.scenes).toEqual([]);
  });

  it('writes font names in quotes where CSS needs them', () => {
    const { theme } = readTheme({ base: { codeFont: '"Fira Code",3270, monospace' } }, midnight);
    expect(theme.base.codeFont).toBe("'Fira Code', '3270', monospace");
    const words = readTheme({ base: { codeFont: 'Inherit, default, Inter, system-ui' } }, midnight);
    expect(words.theme.base.codeFont).toBe("'Inherit', 'default', Inter, system-ui");
  });

  it('keeps no more than 8 drawings, and none in terminals', () => {
    const drawing = { sections: ['git'], place: 'fill', drawing: 'snow', opacity: 1 };
    const read = (scenes: unknown) => readTheme({ scenes }, midnight);
    expect(read(Array(8).fill(drawing)).theme.scenes).toHaveLength(8);
    expect(read(Array(9).fill(drawing)).problems).toEqual([
      'scenes must be a list of at most 8 drawings',
    ]);
    expect(read([{ ...drawing, sections: ['terminals'] }]).theme.scenes).toEqual([]);
  });

  it('takes away the own look of a section that is null', () => {
    const fallback = {
      ...midnight,
      sections: { git: { accent: '#ff0000' }, sidebar: { accent: '#00ff00' } },
    };
    const { theme, problems } = readTheme({ sections: { git: null } }, fallback);
    expect(theme.sections).toEqual({ sidebar: { accent: '#00ff00' } });
    expect(fallback.sections).toHaveProperty('git');
    expect(problems).toEqual([]);
  });
});
