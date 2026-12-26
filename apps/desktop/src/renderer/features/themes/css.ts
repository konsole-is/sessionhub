import {
  lookOf,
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

function layer({ place, height = 100, offset = 0 }: Scene, picture: string): string {
  if (place === 'fill') return `${picture} 0 0 repeat`;
  if (place === 'top') return `${picture} 0 0 repeat-x`;
  return `${picture} 0 calc(100% - ${offset}px)/100% ${height}px no-repeat`;
}

const FADE = 60;

/**
 * The backdrop of the session list. It covers the drawing at the bottom of the sidebar, because the
 * text of a long list is hard to read on a bright one. It is fixed to the window, whose bottom edge
 * is the one of the sidebar, so it stays over the drawing while the list scrolls.
 */
function listBackdropCss(theme: Theme, scope: string, scenes: Scene[]): string[] {
  const tops = scenes
    .filter(({ sections, place }) => place === 'bottom' && sections.includes('sidebar'))
    .map(({ height = 100, offset = 0 }) => height + offset);
  if (!tops.length) return [];
  const { background } = lookOf(theme, 'sidebar');
  const color = typeof background === 'string' ? background : background.stops.at(-1)!;
  const fill = `linear-gradient(to top,${color} calc(100% - ${FADE}px),transparent)`;
  const place = `0 100%/100% ${Math.max(...tops) + FADE}px no-repeat fixed`;
  return [
    `@media (prefers-reduced-motion: no-preference){${scope} [data-section='sidebar']{--list-backdrop:${fill} ${place}}}`,
  ];
}

/** The drawings of a theme. Nothing shows for a person who asks the system for less motion. */
function sceneCss(theme: Theme, scope: string, drawings: Record<string, string>): string[] {
  const known = { ...drawings, ...builtInDrawings };
  const order = ['top', 'bottom', 'fill'];
  const scenes = (theme.scenes ?? [])
    .filter(({ drawing }) => Object.hasOwn(known, drawing))
    .sort((a, b) => order.indexOf(a.place) - order.indexOf(b.place));
  const layers = scenes.map((scene) => layer(scene, image(known[scene.drawing]!, scene.opacity)));
  // A drawing can be large, so sections with the same drawings share one rule. A custom property
  // for each drawing makes every style update of the page slow.
  const alike = Map.groupBy(sectionIds, (id) =>
    scenes.flatMap(({ sections }, index) => (sections.includes(id) ? [index] : [])).join(),
  );
  alike.delete('');
  const rules = [...alike].map(([shown, ids]) => {
    const selector = ids.map((id) => `${scope} [data-section='${id}']`).join(',');
    const background = [...shown.split(',').map((index) => layers[Number(index)]), 'var(--ground)'];
    return `@media (prefers-reduced-motion: no-preference){${selector}{background:${background.join(',')}}}`;
  });
  return [...rules, ...listBackdropCss(theme, scope, scenes)];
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
