import {
  resolveTheme,
  sectionIds,
  type Place,
  type Scene,
  type Theme,
} from '@sessionhub/protocol/themes';
import { builtInDrawings } from './drawings.ts';

/** An SVG that is shown as an image runs no scripts and loads no files. */
const image = (svg: string, opacity: number) =>
  `url("data:image/svg+xml,${encodeURIComponent(svg.replace('<svg ', `<svg opacity="${opacity}" `))}")`;

function layer({ place, drawing, opacity, height = 100, offset = 0 }: Scene): string[] {
  if (!Object.hasOwn(builtInDrawings, drawing)) return [];
  const svg = builtInDrawings[drawing]!;
  const shown = image(svg, opacity);
  if (place === 'fill') return [`${shown} 0 0 repeat`];
  if (place === 'top') return [`${shown} 0 0 repeat-x`];
  return [`${shown} 0 calc(100% - ${offset}px)/100% ${height}px no-repeat`];
}

/** The drawings of a theme. Nothing shows for a person who asks the system for less motion. */
function sceneCss(theme: Theme, scope: string): string[] {
  const order = ['top', 'bottom', 'fill'];
  return sectionIds.flatMap((id) => {
    const layers = (theme.scenes ?? [])
      .filter((scene) => scene.sections.includes(id))
      .sort((a, b) => order.indexOf(a.place) - order.indexOf(b.place))
      .flatMap(layer);
    if (!layers.length) return [];
    return [
      `@media (prefers-reduced-motion: no-preference){${scope} [data-section='${id}']{background:${[...layers, 'var(--ground)'].join(',')}}}`,
    ];
  });
}

/**
 * The style sheet of a theme. `scope` is the selector of the element that shows the theme, and
 * each `data-section` element in it takes the values of its section.
 */
export function themeCss(theme: Theme, scope = ':root'): string {
  const { values } = resolveTheme(theme);
  const block = (selector: string, place: Place) =>
    `${selector}{${Object.entries(values[place])
      .map(([name, value]) => `--${name}:${value}`)
      .join(';')}}`;
  return [
    block(scope, 'base'),
    ...sectionIds.map((id) => block(`${scope} [data-section='${id}']`, id)),
    ...sceneCss(theme, scope),
  ].join('\n');
}
