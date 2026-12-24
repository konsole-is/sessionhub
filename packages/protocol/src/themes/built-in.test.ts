import { describe, expect, it } from 'vitest';
import { builtInThemes, lookOf, midnight, resolveTheme, sectionIds, type Fill } from './index.ts';

type Color = [red: number, green: number, blue: number, alpha: number];

function parse(value: string): Color {
  const parts = /^#/.test(value)
    ? [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16))
    : value.match(/[\d.]+/g)!.map(Number);
  return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
}

const over = ([r, g, b, a]: Color, under: Color): Color => [
  r * a + under[0] * (1 - a),
  g * a + under[1] * (1 - a),
  b * a + under[2] * (1 - a),
  1,
];

/** The WCAG 2.1 definition of relative luminance. */
function luminance([r, g, b]: Color): number {
  const [red, green, blue] = [r, g, b].map((part) => {
    const share = part / 255;
    return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

function ratio(one: Color, other: Color): number {
  const [a, b] = [luminance(one), luminance(other)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const stops = (fill: Fill) => (typeof fill === 'string' ? [fill] : fill.stops).map(parse);

const places = ['base', ...sectionIds] as const;
const themesAndPlaces = builtInThemes.flatMap((theme) =>
  places.map((place) => [theme.name, place, theme] as const),
);

describe('the built-in themes', () => {
  it.each(themesAndPlaces)('%s keeps text readable in %s', (_name, place, theme) => {
    const values = resolveTheme(theme).values[place];
    const look = lookOf(theme, place);
    const solid = [...stops(look.background), ...stops(look.panel)];
    const named = (...names: string[]) => names.map((name) => parse(values[name]!));
    const tinted = named(
      'accent-tint',
      'attention-tint',
      'done-tint',
      'danger-tint',
      'private-tint',
    ).flatMap((tint) => solid.map((under) => over(tint, under)));
    const plain = named('bg', 'surface', 'surface-raised', 'surface-hover', 'bg-sunken');
    const code = [...solid, ...named('bg-sunken')].flatMap((under) => [
      under,
      ...named('diff-add', 'diff-del', 'diff-selected').map((line) => over(line, under)),
    ]);
    const failures: string[] = [];
    const check = (names: string[], backgrounds: Color[]) => {
      for (const name of names) {
        const worst = Math.min(...backgrounds.map((back) => ratio(parse(values[name]!), back)));
        if (worst < 4.5) failures.push(`${name} ${values[name]} has ${worst.toFixed(2)}`);
      }
    };
    for (const back of [...solid, ...plain])
      if (ratio(parse(values.focus!), back) < 3) failures.push(`focus ${values.focus}`);
    for (const back of [...solid, ...plain, ...tinted])
      if (ratio(parse(values['test-lines']!), back) < 3)
        failures.push(`test-lines ${values['test-lines']}`);
    const isText = (name: string) => /^text(-(soft|muted|dim|faint))?$|-text$/.test(name);
    const names = Object.keys(values);
    check(
      [...names.filter((name) => isText(name) && name !== 'on-text'), 'accent-hover'],
      [...solid, ...plain, ...tinted, ...code],
    );
    check(
      names.filter((name) => name.startsWith('code-')),
      code,
    );
    check(['on-accent'], named('accent'));
    check(['on-attention'], named('attention'));
    check(['on-done'], named('done'));
    check(['on-text'], named('text'));
    expect(failures).toEqual([]);
  });

  it.each(builtInThemes.map((theme) => [theme.name, theme] as const))(
    '%s is a theme that sessionhub accepts',
    (_name, theme) => expect(resolveTheme(theme).clashes).toEqual([]),
  );

  it('have an id of their own', () => {
    expect(new Set(builtInThemes.map(({ id }) => id)).size).toBe(builtInThemes.length);
  });

  it('keep the look of sessionhub in Midnight, with two brighter grays', () => {
    const { base, sidebar } = resolveTheme(midnight).values;
    expect(base).toMatchObject({
      bg: '#0e0e10',
      'bg-sunken': '#09090a',
      surface: '#151518',
      'surface-raised': '#1a1a1d',
      'surface-hover': '#1f1f23',
      border: '#2a2a2f',
      'border-strong': '#34343b',
      text: '#ededf0',
      'text-soft': '#c4c4cb',
      'text-muted': '#a0a0a8',
      accent: '#8fb4ff',
      'accent-hover': '#b8cfff',
      'accent-tint': 'rgba(143, 180, 255, 0.1)',
      'accent-text': '#8fb4ff',
      'attention-text': '#f0b45a',
      'done-text': '#6fcf97',
      'danger-text': '#ff9b9b',
      radius: '6px',
      'state-working': '#8fb4ff',
      'state-idle': '#6fcf97',
    });
    expect(sidebar).toMatchObject({ bg: '#0e0e10', surface: '#151518' });
    const before = { 'text-dim': '#85858e', 'text-faint': '#6b6b73' };
    for (const [name, gray] of Object.entries(before))
      expect(luminance(parse(base[name]!))).toBeGreaterThan(luminance(parse(gray)));
  });
});
