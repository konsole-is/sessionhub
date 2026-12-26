import { act, render } from '@testing-library/react';
import {
  builtInThemes,
  midnight,
  resolveTheme,
  sectionIds,
  themeInUse,
  themeSettingsSchema,
  type SectionId,
  type Theme,
} from '@sessionhub/protocol/themes';
import { describe, expect, it } from 'vitest';
import { token } from '../../styles/tokens.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { themeCss } from './css.ts';
import { builtInDrawings } from './drawings.ts';
import { ThemeSample } from './ThemeSample.tsx';
import { onThemeChange, ThemeStyles } from './ThemeStyles.tsx';

const neon = builtInThemes.find(({ id }) => id === 'neon')!;
const daylight = builtInThemes.find(({ id }) => id === 'daylight')!;
const christmas = builtInThemes.find(({ id }) => id === 'christmas')!;

describe('ThemeStyles', () => {
  it('gives the page and each section the values of the theme', () => {
    const page = (theme: Theme) => (
      <>
        <ThemeStyles theme={theme} />
        <div data-section="sidebar" data-testid="sidebar" />
      </>
    );
    const { getByTestId } = render(page(midnight));
    expect(token('--accent')).toBe('#8fb4ff');
    expect(token('--surface', getByTestId('sidebar'))).toBe('#151518');
    expect(token('--bg', getByTestId('sidebar'))).toBe('#0e0e10');
  });

  it('tells a part that draws outside CSS once the page has the new values', () => {
    const seen: string[] = [];
    const stop = onThemeChange(() => seen.push(token('--accent')));
    const { rerender } = render(<ThemeStyles theme={midnight} />);
    seen.length = 0;
    rerender(<ThemeStyles theme={neon} />);
    expect(seen).toEqual([neon.base.accent]);
    stop();
    act(() => rerender(<ThemeStyles theme={midnight} />));
    expect(seen).toHaveLength(1);
  });
});

describe('themeCss', () => {
  it.each(
    builtInThemes.flatMap(({ name, scenes = [] }) =>
      scenes.map(({ drawing }) => [drawing, name] as const),
    ),
  )('comes with the drawing %s of %s', (drawing) => {
    expect(Object.keys(builtInDrawings)).toContain(drawing);
  });

  it.each(builtInThemes.filter(({ scenes }) => scenes?.length))(
    '$name shows drawings only when the system allows motion',
    (theme) => {
      const drawings = themeCss(theme)
        .split('\n')
        .filter((line) => line.includes('background:url("data:image/svg+xml'));
      expect(drawings.length).toBeGreaterThan(0);
      for (const line of drawings)
        expect(line).toMatch(/^@media \(prefers-reduced-motion: no-preference\)/);
    },
  );

  it('keeps the Matrix messages in the sidebar and the artwork off terminals and diffs', () => {
    const theme = themeInUse(themeSettingsSchema.parse({ use: 'in-the-matrix' }));
    const drawingsIn = (section: SectionId) =>
      (theme.scenes ?? []).flatMap(({ sections, drawing }) =>
        sections.includes(section) ? [drawing] : [],
      );
    expect(drawingsIn('sidebar')).toContain('matrix-rain');
    expect(drawingsIn('sidebar')).toContain('matrix-messages');
    expect(drawingsIn('session')).toContain('matrix-rain');
    expect(drawingsIn('title-bar')).toContain('matrix-pills');
    expect(drawingsIn('terminals')).toEqual([]);
    expect(drawingsIn('changes')).toEqual([]);
    expect(drawingsIn('projects')).toEqual([]);
    const css = themeCss(theme);
    expect(css).toContain(encodeURIComponent('wake up'));
    expect(css).not.toContain('--list-backdrop');
  });

  it('holds a drawing one time for all sections that show the same drawings', () => {
    const drawn = (title: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg"><title>${title}</title></svg>`;
    const scene = (drawing: string, sections: SectionId[]) => ({
      sections,
      place: 'fill' as const,
      drawing,
      opacity: 0.5,
    });
    const scenes = [scene('rain', [...sectionIds]), scene('fog', ['git', 'sidebar'])];
    const rules = themeCss({ ...midnight, scenes }, '#a', {
      rain: drawn('rain'),
      fog: drawn('fog'),
    })
      .split('\n')
      .filter((line) => line.startsWith('@media'))
      .map((line) => ({
        sections: [...line.matchAll(/#a \[data-section='([^']+)'\]/g)].map(([, id]) => id),
        titles: [...decodeURIComponent(line).matchAll(/<title>(\w+)/g)].map(([, title]) => title),
      }));
    expect(rules).toEqual([
      { sections: sectionIds.filter((id) => !['git', 'sidebar'].includes(id)), titles: ['rain'] },
      { sections: ['sidebar', 'git'], titles: ['rain', 'fog'] },
    ]);
  });

  it('gives the session list a backdrop that covers the drawing at the bottom of the sidebar', () => {
    const rule = themeCss(christmas)
      .split('\n')
      .find((line) => line.includes('--list-backdrop'));
    const { height, offset } = christmas.scenes!.find(({ place }) => place === 'bottom')!;
    expect(Number(rule!.match(/100% (\d+)px/)![1])).toBeGreaterThan(height! + offset!);
    expect(themeCss(midnight)).not.toContain('--list-backdrop');
  });

  it('draws the arrow of a select in a text color of each place', () => {
    const { values } = resolveTheme(daylight);
    const css = themeCss(daylight);
    for (const { 'text-muted': color } of [values.base, values.dialogs])
      expect(css).toContain(`stroke%3D%22${encodeURIComponent(color!)}%22`);
  });

  it('gives the open list of a select the look of the dialogs in every section', () => {
    const line = themeCss(christmas)
      .split('\n')
      .find((rule) => rule.startsWith(':root select::picker(select){'));
    const { values } = resolveTheme(christmas);
    expect(line).toContain(`--surface-raised:${values.dialogs['surface-raised']};`);
    expect(values.dialogs['surface-raised']).not.toBe(values.settings['surface-raised']);
  });

  it.each(['gone', 'constructor'])('leaves out a drawing called %s', (drawing) => {
    const theme: Theme = {
      ...midnight,
      scenes: [{ sections: ['git'], place: 'fill', drawing, opacity: 1 }],
    };
    expect(themeCss(theme)).toBe(themeCss(midnight));
  });

  it('keeps the colors of the page out of a picture of another theme', () => {
    renderWithQueries(
      <>
        <ThemeStyles theme={neon} />
        <ThemeSample theme={midnight} />
      </>,
    );
    const sample = document.querySelector('[data-theme-scope] [data-section="terminals"]')!;
    expect(token('--terminal-1')).toBe(neon.terminal.palette![1]);
    expect(token('--terminal-1', sample)).toBe('');
    expect(token('--accent', sample)).toBe(midnight.base.accent);
  });

  it('shows each of the 16 terminal colors in a picture of a theme', () => {
    const { container } = renderWithQueries(<ThemeSample theme={neon} />);
    const terminal = container.querySelector('[data-section="terminals"]')!;
    const grounds = [...terminal.querySelectorAll<HTMLElement>('[style*="background"]')].map(
      (part) => /--terminal-\d+/.exec(part.style.background)![0] as `--${string}`,
    );
    expect(grounds.map((name) => token(name, terminal))).toEqual(neon.terminal.palette);
  });
});
