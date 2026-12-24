import {
  BLACK,
  TEXT_CONTRAST,
  WHITE,
  blend,
  contrast,
  hex,
  readable,
  rgb,
  rgba,
  worstContrast,
  type Rgb,
} from './color.ts';
import { midnight } from './built-in.ts';
import {
  sectionIds,
  type CodeId,
  type Fill,
  type Look,
  type SectionId,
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

/** The colors along a fill. Two colors can pass through a darker one, so the ends are not enough. */
function samples(fill: Fill): Rgb[] {
  if (typeof fill === 'string') return [rgb(fill)];
  const stops = fill.stops.map(rgb);
  return stops.flatMap((stop, index) => {
    const next = stops[index + 1];
    return next ? [0, 0.25, 0.5, 0.75].map((part) => blend(next, stop, part)) : [stop];
  });
}

const middle = (fill: Fill): Rgb => {
  const all = samples(fill);
  return all[Math.floor(all.length / 2)]!;
};

export const fillCss = (fill: Fill): string =>
  typeof fill === 'string' ? fill : `linear-gradient(${fill.angle}deg, ${fill.stops.join(', ')})`;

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
  const grounds = samples(look.background);
  const panels = samples(look.panel);
  const solid = [...grounds, ...panels];
  const light = worstContrast(BLACK, solid) > worstContrast(WHITE, solid);
  const accent = rgb(look.accent);
  // The far end of every shift, with a trace of the accent.
  const strongest = blend(accent, light ? BLACK : WHITE, light ? 0.14 : 0.07);
  const extreme = light ? BLACK : WHITE;

  const ground = middle(look.background);
  const panel = middle(look.panel);
  const upper = groundOf[place] === 'surface' ? ground : panel;
  const lower = groundOf[place] === 'surface' ? panel : ground;
  const raised = shades ? rgb(shades.raised) : blend(strongest, upper, light ? 0.025 : 0.035);
  const hover = shades ? rgb(shades.hover) : blend(strongest, upper, light ? 0.06 : 0.075);
  const sunken = shades
    ? rgb(shades.sunken)
    : light
      ? blend(strongest, lower, 0.03)
      : blend(BLACK, lower, 0.3);
  const colors = {
    accent,
    attention: rgb(look.attention),
    done: rgb(look.success),
    danger: rgb(look.danger),
    private: rgb(look.private),
  };
  const added = rgb(theme.added);
  const removed = rgb(theme.removed);
  const plain = [...solid, raised, hover, sunken];
  const tinted = solid.flatMap((under) =>
    Object.entries(colors).map(([name, color]) =>
      blend(color, under, tints[name as keyof typeof tints][0]),
    ),
  );
  const lines = [...solid, sunken].flatMap((under) => [
    blend(added, under, 0.1),
    blend(removed, under, 0.1),
    blend(accent, under, 0.14),
  ]);
  const backgrounds = [...plain, ...tinted];
  const pressed = solid.map((under) => blend(accent, under, 0.16));

  const clashes: Clash[] = [];
  if (worstContrast(extreme, [...backgrounds, ...lines]) < TEXT_CONTRAST) {
    const byLight = [...solid].sort((a, b) => contrast(a, BLACK) - contrast(b, BLACK));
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
  const terminals = [ground];

  const values: Record<string, string> = {
    ground: fillCss(look.background),
    bg: hex(lower),
    surface: hex(upper),
    'surface-fill': fillCss(groundOf[place] === 'surface' ? look.background : look.panel),
    'bg-sunken': hex(sunken),
    'surface-raised': hex(raised),
    'surface-hover': hex(hover),
    border: look.border.color,
    'border-strong': shades
      ? shades.borderStrong
      : hex(blend(strongest, rgb(look.border.color), 0.14)),
    'border-width': `${look.border.width}px`,
    'border-style': look.border.style,
    'radius-sm': radius(4),
    radius: radius(6),
    'radius-lg': radius(10),
    shadow: shadow.color,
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
  const chosen = { ...theme.code, added: theme.added, removed: theme.removed };
  const chosenInMidnight = { ...midnight.code, added: midnight.added, removed: midnight.removed };
  const onCode = [...solid, sunken, ...lines];
  for (const [name, [like, own]] of Object.entries(finerCode)) {
    const color =
      like === 'plain'
        ? shades
          ? own
          : values.text!
        : chosen[like] === chosenInMidnight[like]
          ? own
          : chosen[like];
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
