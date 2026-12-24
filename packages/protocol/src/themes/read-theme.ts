import {
  codeIds,
  sectionIds,
  stateIds,
  type Fill,
  type Look,
  type Scene,
  type Theme,
} from './theme.ts';

export const MAX_SCENES = 8;

export interface ReadTheme {
  /** Complete, also when the value holds nothing that sessionhub knows. */
  theme: Theme;
  /** One line for each value that is wrong and each name that sessionhub does not know. */
  problems: string[];
}

type Values = Record<string, unknown>;
/** Returns the value in its stored form, or a text that says what the value must be. */
type Reader<T> = (value: unknown) => { ok: T } | string;

const isValues = (value: unknown): value is Values =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isColor = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

const color: Reader<string> = (value) =>
  isColor(value) ? { ok: value.toLowerCase() } : 'must be a color such as "#8fb4ff"';

const solidOrGradient: Reader<Fill> = (value) => {
  if (isColor(value)) return color(value);
  if (
    isValues(value) &&
    Number.isFinite(value.angle) &&
    Array.isArray(value.stops) &&
    value.stops.length >= 2 &&
    value.stops.length <= 4 &&
    value.stops.every(isColor)
  )
    return {
      ok: {
        angle: (((value.angle as number) % 360) + 360) % 360,
        stops: value.stops.map((stop) => stop.toLowerCase()),
      },
    };
  return 'must be a color such as "#8fb4ff", or { "angle": degrees, "stops": [2 to 4 colors] }';
};

const number =
  (low: number, high: number, whole = false): Reader<number> =>
  (value) =>
    typeof value === 'number' &&
    value >= low &&
    value <= high &&
    (!whole || Number.isInteger(value))
      ? { ok: value }
      : `must be a${whole ? ' whole' : ''} number from ${low} to ${high}`;

const oneOf =
  <T extends string>(...allowed: T[]): Reader<T> =>
  (value) =>
    allowed.includes(value as T) ? { ok: value as T } : `must be one of ${allowed.join(', ')}`;

/** CSS reads these words as a font name only in quotes. */
const reservedWords = ['default', 'inherit', 'initial', 'revert', 'revert-layer', 'unset'];

/** Font names become CSS, so each name is read alone and written back in quotes where it needs them. */
const fonts: Reader<string> = (value) => {
  const names =
    typeof value === 'string'
      ? value.split(',').map((name) => name.trim().replace(/^(['"])(.*)\1$/, '$2'))
      : [];
  if (
    !names.length ||
    names.length > 8 ||
    !names.every((name) => /^[\p{L}\p{N} ._-]{1,64}$/u.test(name))
  )
    return 'must be font names with commas between them, such as "Inter, sans-serif"';
  return {
    ok: names
      .map((name) =>
        /^[a-z][a-z-]*$/i.test(name) && !reservedWords.includes(name.toLowerCase())
          ? name
          : `'${name}'`,
      )
      .join(', '),
  };
};

const text =
  (limit: number): Reader<string> =>
  (value) =>
    typeof value === 'string' && value.trim() && value.trim().length <= limit
      ? { ok: value.trim() }
      : `must be a text of 1 to ${limit} characters`;

const palette: Reader<string[] | null> = (value) =>
  value === null
    ? { ok: null }
    : Array.isArray(value) && value.length === 16 && value.every(isColor)
      ? { ok: value.map((entry) => entry.toLowerCase()) }
      : 'must be 16 colors, or null for the colors of the terminal';

/** Terminals paint their own ground, so a drawing cannot show in them. */
const canDraw = sectionIds.filter((id) => id !== 'terminals');

const drawingSections: Reader<Scene['sections']> = (value) =>
  Array.isArray(value) && value.length && value.every((id) => canDraw.includes(id))
    ? { ok: [...new Set(value as Scene['sections'])] }
    : `must be a list of sections out of ${canDraw.join(', ')}`;

/** Reads the known names of one object, and keeps the value of `fallback` for each other one. */
class ObjectReader {
  readonly problems: string[];

  constructor(problems: string[]) {
    this.problems = problems;
  }

  /** Reads what `value` has. A name that is missing or wrong is not in the result. */
  some<T extends object>(
    value: unknown,
    readers: { [K in keyof T]: Reader<T[K]> },
    path: string,
  ): Partial<T> {
    if (value === undefined) return {};
    if (!isValues(value)) {
      this.problems.push(`${path || 'the theme'} must be an object`);
      return {};
    }
    const result: Partial<T> = {};
    for (const [name, entry] of Object.entries(value)) {
      const at = path ? `${path}.${name}` : name;
      if (!Object.hasOwn(readers, name)) {
        this.problems.push(`${at} is not a value of a theme`);
        continue;
      }
      if (entry === undefined) continue;
      const read = readers[name as keyof T](entry);
      if (typeof read === 'string') this.problems.push(`${at} ${read}`);
      else result[name as keyof T] = read.ok;
    }
    return result;
  }

  /** A reader of an object inside another one, with the values of `fallback` for what it lacks. */
  nested<T extends object>(
    readers: { [K in keyof T]: Reader<T[K]> },
    fallback: T,
    path: string,
  ): Reader<T> {
    return (value) => ({ ok: { ...fallback, ...this.some(value, readers, path) } });
  }
}

const each = <K extends string, T>(names: readonly K[], reader: Reader<T>) =>
  Object.fromEntries(names.map((name) => [name, reader])) as Record<K, Reader<T>>;

/**
 * Reads a theme from a file or from an agent. `fallback` gives every value that is missing or
 * wrong, so changes on top of a theme are read with that theme as the fallback. A look of a section
 * falls back to the base of the result, and null in its place removes the one of `fallback`. Nothing in the result can end the CSS value that it is
 * written into.
 */
export function readTheme(value: unknown, fallback: Theme): ReadTheme {
  const problems: string[] = [];
  const reader = new ObjectReader(problems);
  const strength = (look: { color: string; strength: number }, path: string) =>
    reader.nested({ color, strength: number(0, 1) }, look, path);
  const look = (under: Look, path: string): { [K in keyof Look]: Reader<Look[K]> } => ({
    background: solidOrGradient,
    panel: solidOrGradient,
    border: reader.nested(
      { color, width: number(0, 3, true), style: oneOf('solid', 'dashed', 'dotted') },
      under.border,
      `${path}.border`,
    ),
    corners: number(0, 3),
    shadow: strength(under.shadow, `${path}.shadow`),
    glow: strength(under.glow, `${path}.glow`),
    ...each(
      ['accent', 'attention', 'success', 'danger', 'recording', 'agent', 'private'] as const,
      color,
    ),
    interfaceFont: fonts,
    codeFont: fonts,
  });
  const given = isValues(value) ? value : {};
  if (!isValues(value)) problems.push('the theme must be an object');
  const { base: givenBase, sections: givenSections, ...rest } = given;

  const base = {
    ...fallback.base,
    ...reader.some<Look>(givenBase, look(fallback.base, 'base'), 'base'),
  };
  const sections: Theme['sections'] = { ...fallback.sections };
  const read = reader.some<Record<string, unknown>>(
    givenSections,
    each(sectionIds, (section: unknown) => ({ ok: section })),
    'sections',
  );
  for (const id of sectionIds) {
    if (read[id] === undefined) continue;
    if (read[id] === null) {
      delete sections[id];
      continue;
    }
    const own = fallback.sections[id];
    const path = `sections.${id}`;
    const changed = {
      ...own,
      ...reader.some<Look>(read[id], look({ ...base, ...own }, path), path),
    };
    // A terminal measures the contrast of its text against one color.
    if (id === 'terminals' && typeof changed.background === 'object') {
      problems.push(`${path}.background must be one color, not a gradient`);
      if (own?.background) changed.background = own.background;
      else delete changed.background;
    }
    sections[id] = changed;
  }

  const scenes: Reader<Scene[]> = (list) => {
    if (!Array.isArray(list) || list.length > MAX_SCENES)
      return `must be a list of at most ${MAX_SCENES} drawings`;
    return {
      ok: list.flatMap((entry, index) => {
        const path = `scenes.${index}`;
        const scene = reader.some<Required<Scene>>(
          entry,
          {
            sections: drawingSections,
            place: oneOf('fill', 'top', 'bottom'),
            drawing: (name) =>
              typeof name === 'string' && /^[a-z0-9-]{1,80}$/.test(name)
                ? { ok: name }
                : 'must be the name of a drawing',
            opacity: number(0, 1),
            height: number(1, 2000),
            offset: number(0, 2000),
          },
          path,
        );
        const { sections: shownIn, place, drawing, opacity = 1 } = scene;
        if (shownIn && place && drawing)
          return [{ ...scene, sections: shownIn, place, drawing, opacity }];
        problems.push(`${path} needs sections, a place and a drawing`);
        return [];
      }),
    };
  };
  const theme: Theme = {
    ...fallback,
    ...reader.some<Omit<Theme, 'base' | 'sections'>>(
      rest,
      {
        id: (id) =>
          typeof id === 'string' && /^[a-z0-9-]{1,64}$/.test(id)
            ? { ok: id }
            : 'must be small letters, digits and dashes',
        name: text(40),
        description: text(200),
        seasonal: () => 'is only for the built-in themes',
        states: reader.nested(each(stateIds, color), fallback.states, 'states'),
        code: reader.nested(each(codeIds, color), fallback.code, 'code'),
        added: color,
        removed: color,
        scenes,
        terminal: reader.nested(
          { cursor: color, selection: color, palette },
          fallback.terminal,
          'terminal',
        ),
      },
      '',
    ),
    base,
    sections,
  };
  return { theme, problems };
}
