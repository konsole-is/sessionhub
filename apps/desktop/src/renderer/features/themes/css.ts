import {
  resolveTheme,
  sectionIds,
  type Place,
  type Scene,
  type Theme,
} from '@sessionhub/protocol/themes';
import { builtInDrawings } from './drawings.ts';

/**
 * An SVG that is shown as an image runs no scripts and loads no files. The opacity wins over the
 * styles in the drawing, whose svg element has no style attribute.
 */
const image = (svg: string, opacity: number) =>
  `url("data:image/svg+xml,${encodeURIComponent(svg.replace('<svg', `<svg style="opacity:${opacity}!important"`))}")`;

/** The arrow of a select. An image takes no color from the page, so each place has its own. */
const arrow = (color: string) =>
  image(
    `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="${color}" stroke-width="1.6"><path d="M4 6l4 4 4-4"/></svg>`,
    1,
  );

function layer(
  { place, drawing, opacity, height = 100, offset = 0 }: Scene,
  drawings: Record<string, string>,
): string[] {
  const from = [builtInDrawings, drawings].find((some) => Object.hasOwn(some, drawing));
  if (!from) return [];
  const svg = from[drawing]!;
  const shown = image(svg, opacity);
  if (place === 'fill') return [`${shown} 0 0 repeat`];
  if (place === 'top') return [`${shown} 0 0 repeat-x`];
  return [`${shown} 0 calc(100% - ${offset}px)/100% ${height}px no-repeat`];
}

/** The drawings of a theme. Nothing shows for a person who asks the system for less motion. */
function sceneCss(theme: Theme, scope: string, drawings: Record<string, string>): string[] {
  const order = ['top', 'bottom', 'fill'];
  return sectionIds.flatMap((id) => {
    const layers = (theme.scenes ?? [])
      .filter((scene) => scene.sections.includes(id))
      .sort((a, b) => order.indexOf(a.place) - order.indexOf(b.place))
      .flatMap((scene) => layer(scene, drawings));
    if (!layers.length) return [];
    return [
      `@media (prefers-reduced-motion: no-preference){${scope} [data-section='${id}']{background:${[...layers, 'var(--ground)'].join(',')}}}`,
    ];
  });
}

/**
 * The style sheet of a theme. `scope` is the selector of the element that shows the theme, and
 * each `data-section` element in it takes the values of its section. `drawings` holds the SVG text of
 * the drawings that are not built in. A drawing without a text does not show.
 */
export function themeCss(
  theme: Theme,
  scope = ':root',
  drawings: Record<string, string> = {},
): string {
  const { values } = resolveTheme(theme);
  const block = (selector: string, place: Place) =>
    `${selector}{${Object.entries({
      ...values[place],
      'select-arrow': arrow(values[place]['text-muted']!),
    })
      .map(([name, value]) => `--${name}:${value}`)
      .join(';')}}`;
  return [
    block(scope, 'base'),
    ...sectionIds.map((id) => block(`${scope} [data-section='${id}']`, id)),
    // The open list of a select is a popup, so it takes the look of the dialogs in every section.
    block(`${scope} select::picker(select)`, 'dialogs'),
    ...sceneCss(theme, scope, drawings),
  ].join('\n');
}
