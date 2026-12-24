import {
  BLACK,
  TEXT_CONTRAST,
  WHITE,
  blend,
  contrast,
  hex,
  luminance,
  readable,
  rgb,
  rgba,
  worstContrast,
  type Rgb,
} from './color.ts';
import { midnight } from './built-in.ts';
import {
  sectionIds,
  stateIds,
  type CodeId,
  type Fill,
  type Look,
  type SectionId,
  type StateId,
  type Theme,
} from './theme.ts';

/** The place that a color or a fault belongs to: a section, or the whole app. */
export type Place = SectionId | 'base';

/** A chosen color that text shows in another shade, because the chosen one is hard to read. */
export interface Shift {
  place: Place;
  name: string;
  from: string;
  to: string;
}

/** Two backgrounds of one place that no single text color is readable on. */
export interface Clash {
  place: Place;
  colors: [string, string];
}

export interface ResolvedTheme {
  /** The custom properties of each place, by their name without the dashes. */
  values: Record<Place, Record<string, string>>;
  shifts: Shift[];
  /** Empty for a theme that sessionhub accepts. */
  clashes: Clash[];
}

/** The color that a section paints itself with, among the shared ones that its styles use. */
const groundOf: Partial<Record<Place, 'surface' | 'sunken'>> = {
  sidebar: 'surface',
  dialogs: 'surface',
  'floating-panel': 'surface',
  'title-bar': 'sunken',
};

/** The shades of Midnight that no rule gives. They keep the look that sessionhub always had. */
const midnightShades = {
  raised: '#1a1a1d',
  hover: '#1f1f23',
  sunken: '#09090a',
  borderStrong: '#34343b',
  text: '#ededf0',
  'text-soft': '#c4c4cb',
  'text-muted': '#a0a0a8',
  'text-dim': '#85858e',
  'text-faint': '#6b6b73',
};

const sameFill = (one: Fill, other: Fill) => fillCss(one) === fillCss(other);

function hasMidnightGround(look: Look, place: Place): boolean {
  const own = lookOf(midnight, place);
  return sameFill(look.background, own.background) && sameFill(look.panel, own.panel);
}

const stopsOf = (fill: Fill): Rgb[] =>
  typeof fill === 'string' ? [rgb(fill)] : fill.stops.map(rgb);

/** The darkest color on the way between two. A browser mixes the parts of a color one by one. */
function darkestBetween(one: Rgb, other: Rgb): Rgb {
  const at = (part: number) =>
    luminance(one.map((value, index) => value + (other[index]! - value) * part) as Rgb);
  let low = 0;
  let high = 1;
  for (let step = 0; step < 12; step++) {
    const third = (high - low) / 3;
    if (at(low + third) < at(high - third)) high -= third;
    else low += third;
  }
  return blend(other, one, (low + high) / 2);
}

/**
 * The lightest and the darkest colors along a fill. Between two stops the luminance has one lowest
 * point and no highest one, so no color of the fill is harder to read on than all of these.
 */
const extremes = (stops: Rgb[]): Rgb[] =>
  stops.flatMap((stop, index) => {
    const next = stops[index + 1];
    return next ? [stop, darkestBetween(stop, next)] : [stop];
  });

function middle(fill: Fill): Rgb {
  const stops = stopsOf(fill);
  const at = (stops.length - 1) / 2;
  return blend(stops[Math.ceil(at)]!, stops[Math.floor(at)]!, at % 1);
}

export const fillCss = (fill: Fill): string =>
  typeof fill === 'string' ? fill : `linear-gradient(${fill.angle}deg, ${fill.stops.join(', ')})`;

/** Marks the lines of tests, before the shift for contrast. A theme does not set it. */
const TEST_LINES = '#c2549a';

/** How see-through the tint and the line of each color are. */
const tints = {
  accent: [0.1, 0.24],
  attention: [0.07, 0.28],
  done: [0.08, 0.3],
  danger: [0.08, 0.3],
  private: [0.1, 0.28],
} as const;

/**
 * The finer kinds of code that a theme does not set: the kind that each one follows, and its shade
 * in Midnight.
 */
const finerCode = {
  plain: ['plain', '#dbd7ca'],
  bracket: ['plain', '#d1d5da'],
  link: ['plain', '#dedcd5'],
  storage: ['keyword', '#cb7676'],
  constant: ['number', '#c99076'],
  escape: ['string', '#e6cc77'],
  regexp: ['string', '#c4704f'],
  property: ['variable', '#b8a965'],
  namespace: ['type', '#db889a'],
  identifier: ['type', '#6872ab'],
  quote: ['comment', '#5d99a9'],
  list: ['punctuation', '#d4976c'],
  inserted: ['added', '#85e89d'],
  deleted: ['removed', '#fdaeb7'],
  changed: ['number', '#ffab70'],
  range: ['type', '#b392f0'],
  heading: ['function', '#79b8ff'],
} as const satisfies Record<string, [CodeId | 'added' | 'removed' | 'plain', string]>;

function resolveLook(theme: Theme, look: Look, place: Place) {
  const shades = hasMidnightGround(look, place) ? midnightShades : null;
  const fills = [stopsOf(look.background), stopsOf(look.panel)];
  const solid = fills.flatMap(extremes);
  const accent = rgb(look.accent);
  const colors = {
    accent,
    attention: rgb(look.attention),
    done: rgb(look.success),
    danger: rgb(look.danger),
    private: rgb(look.private),
  };
  const added = rgb(theme.added);
  const removed = rgb(theme.removed);
  const ground = middle(look.background);
  const panel = middle(look.panel);
  const upper = groundOf[place] === 'surface' ? ground : panel;
  const lower = groundOf[place] === 'surface' ? panel : ground;
  /** The fills under a see-through color, which moves the darkest point of a gradient. */
  const under = (color: Rgb, amount: number) =>
    fills.flatMap((stops) => extremes(stops.map((stop) => blend(color, stop, amount))));
  const tinted = Object.entries(colors).flatMap(([name, color]) =>
    under(color, tints[name as keyof typeof tints][0]),
  );
  const pressed = under(accent, 0.16);
  const lineTints = [
    [added, 0.1],
    [removed, 0.1],
    [accent, 0.14],
  ] as const;

  const light = worstContrast(BLACK, solid) > worstContrast(WHITE, solid);
  const extreme = light ? BLACK : WHITE;
  // The far end of every shift, with a trace of the accent.
  const strongest = blend(accent, extreme, light ? 0.14 : 0.07);
  const raised = shades ? rgb(shades.raised) : blend(strongest, upper, light ? 0.025 : 0.035);
  const hover = shades ? rgb(shades.hover) : blend(strongest, upper, light ? 0.06 : 0.075);
  const sunken = shades
    ? rgb(shades.sunken)
    : light
      ? blend(strongest, lower, 0.03)
      : blend(BLACK, lower, 0.3);
  const lines = lineTints.flatMap(([color, amount]) => [
    ...under(color, amount),
    blend(color, sunken, amount),
  ]);
  const plain = [...solid, raised, hover, sunken];
  const backgrounds = [...plain, ...tinted, ...lines];
  const everywhere = [...backgrounds, ...pressed];

  const clashes: Clash[] = [];
  if (worstContrast(extreme, everywhere) < TEXT_CONTRAST) {
    const byLight = everywhere.sort((a, b) => luminance(a) - luminance(b));
    clashes.push({ place, colors: [hex(byLight[0]!), hex(byLight.at(-1)!)] });
  }

  const shifts: Shift[] = [];
  const asText = (name: string, color: string, on = backgrounds) => {
    const shifted = hex(readable(rgb(color), on, extreme));
    if (shifted !== color.toLowerCase()) shifts.push({ place, name, from: color, to: shifted });
    return shifted;
  };
  // Each fainter shade keeps a part of the contrast that the strongest text has over the minimum.
  const reach = Math.max(worstContrast(strongest, backgrounds), TEXT_CONTRAST);
  const shade = (name: keyof typeof midnightShades, part: number) => {
    // The dim shade stays a little above the faint one, which sits on the minimum.
    const minimum = name === 'text-dim' ? TEXT_CONTRAST + 0.35 : TEXT_CONTRAST;
    if (shades) return hex(readable(rgb(shades[name]), backgrounds, extreme, minimum));
    const target = TEXT_CONTRAST + (reach - TEXT_CONTRAST) * part;
    const toward = worstContrast(strongest, backgrounds) >= target ? strongest : extreme;
    return hex(
      readable(blend(strongest, middle(look.background), 0.3), backgrounds, toward, target),
    );
  };
  const on = (fill: Rgb) => {
    if (contrast(WHITE, fill) > contrast(BLACK, fill)) return '#ffffff';
    return contrast(rgb('#0b0b0d'), fill) >= TEXT_CONTRAST ? '#0b0b0d' : '#000000';
  };
  const accentHover = readable(
    look.accent === midnight.base.accent ? rgb('#b8cfff') : blend(extreme, accent, 0.3),
    [...backgrounds, ...pressed],
    extreme,
  );
  const radius = (size: number) => `${Math.round(size * look.corners * 10) / 10}px`;
  const { shadow, glow } = look;
  // A popup has the shadow of the dialogs, wherever it opens.
  const popup = lookOf(theme, 'dialogs').shadow;
  const terminals = [ground];

  const values: Record<string, string> = {
    ground: fillCss(look.background),
    bg: hex(lower),
    surface: hex(upper),
    'surface-fill': fillCss(groundOf[place] === 'surface' ? look.background : look.panel),
    'panel-fill': fillCss(look.panel),
    'bg-sunken': hex(sunken),
    'surface-raised': hex(raised),
    'surface-hover': hex(hover),
    border: look.border.color,
    'border-strong':
      shades && look.border.color === lookOf(midnight, place).border.color
        ? shades.borderStrong
        : hex(blend(strongest, rgb(look.border.color), 0.14)),
    'border-width': `${look.border.width}px`,
    'border-style': look.border.style,
    'radius-sm': radius(4),
    radius: radius(6),
    'radius-lg': radius(10),
    'popup-shadow': rgba(rgb(popup.color), Math.min(1, popup.strength * 2)),
    backdrop: 'rgba(0, 0, 0, 0.55)',
    glow: glow.strength
      ? `0 0 ${Math.round(8 + 18 * glow.strength)}px ${rgba(rgb(glow.color), glow.strength * 0.6)}`
      : '0 0 transparent',
    text: shade('text', 0.95),
    'text-soft': shade('text-soft', 0.55),
    'text-muted': shade('text-muted', 0.24),
    'text-dim': shade('text-dim', 0.08),
    'text-faint': shade('text-faint', 0),
    accent: look.accent,
    focus: hex(readable(accent, plain, extreme, 3)),
    'test-lines': hex(readable(rgb(TEST_LINES), [...plain, ...tinted], extreme, 3)),
    'accent-hover': hex(accentHover),
    attention: look.attention,
    done: look.success,
    danger: look.danger,
    recording: look.recording,
    agent: look.agent,
    private: look.private,
    'accent-text': asText('Accent', look.accent),
    'attention-text': asText('Attention', look.attention),
    'done-text': asText('Success', look.success),
    'danger-text': asText('Danger', look.danger),
    'recording-text': asText('Recording', look.recording),
    'agent-text': asText('Agent', look.agent),
    'private-text': asText('Private', look.private),
    'on-accent': on(accent),
    'on-accent-hover': on(accentHover),
    'on-attention': on(colors.attention),
    'on-done': on(colors.done),
    'on-text': light ? '#ffffff' : '#0b0b0d',
    'diff-add': rgba(added, light ? 0.1 : 0.08),
    'diff-del': rgba(removed, light ? 0.1 : 0.08),
    'diff-selected': rgba(accent, 0.14),
    'text-selection': rgba(rgb(theme.terminal.selection), 0.3),
    'font-sans': look.interfaceFont,
    'font-mono': look.codeFont,
  };
  values['panel-shadow'] =
    [
      shadow.strength
        ? `0 ${Math.round(2 + 8 * shadow.strength)}px ${Math.round(8 + 32 * shadow.strength)}px ${rgba(rgb(shadow.color), Math.round(shadow.strength * (light ? 22 : 80)) / 100)}`
        : '',
      glow.strength ? values.glow : '',
    ]
      .filter(Boolean)
      .join(', ') || '0 0 transparent';
  for (const [name, [tint, line]] of Object.entries(tints)) {
    const color = colors[name as keyof typeof colors];
    values[`${name}-tint`] = rgba(color, tint);
    values[`${name}-line`] = rgba(color, light ? line + 0.12 : line);
  }
  for (const [name, color] of Object.entries(theme.states)) values[`state-${name}`] = color;
  for (const [name, color] of Object.entries(theme.code))
    values[`code-${name}`] = asText(`Code, ${name}`, color, [...solid, sunken, ...lines]);
  const own = { ...theme.code, added: theme.added, removed: theme.removed };
  const ownInMidnight = { ...midnight.code, added: midnight.added, removed: midnight.removed };
  const onCode = [...solid, sunken, ...lines];
  for (const [name, [like, shade]] of Object.entries(finerCode)) {
    const color =
      like === 'plain'
        ? shades
          ? shade
          : values.text!
        : own[like] === ownInMidnight[like]
          ? shade
          : own[like];
    values[`code-${name}`] = hex(readable(rgb(color), onCode, extreme));
  }
  // The colors of xterm.js are made for the ground of Midnight, so only there they stay as they are.
  values['terminal-contrast'] = String(theme.terminal.palette || !shades ? TEXT_CONTRAST : 1);
  // `initial` keeps out the color of a page in another theme, when this one shows inside it.
  for (let index = 0; index < 16; index++)
    values[`terminal-${index}`] = theme.terminal.palette?.[index] ?? 'initial';
  values['terminal-cursor'] = hex(readable(rgb(theme.terminal.cursor), terminals, extreme, 3));
  return { values, shifts, clashes };
}

/** The look of one place. A terminal paints one color, so there a gradient becomes its middle. */
export function lookOf(theme: Theme, place: Place): Look {
  if (place === 'base') return theme.base;
  const look = { ...theme.base, ...theme.sections[place] };
  return place === 'terminals' ? { ...look, background: hex(middle(look.background)) } : look;
}

export function resolveTheme(theme: Theme): ResolvedTheme {
  const result: ResolvedTheme = { values: {} as ResolvedTheme['values'], shifts: [], clashes: [] };
  for (const place of ['base', ...sectionIds] as const) {
    const { values, shifts, clashes } = resolveLook(theme, lookOf(theme, place), place);
    result.values[place] = values;
    result.shifts.push(...shifts);
    result.clashes.push(...clashes);
  }
  return result;
}

/** The session states whose dot has a contrast below 3 to 1 in the sidebar, which shows them all. */
export function faintStates(theme: Theme): StateId[] {
  const grounds = extremes(stopsOf(lookOf(theme, 'sidebar').background));
  return stateIds.filter((id) => worstContrast(rgb(theme.states[id]), grounds) < 3);
}
