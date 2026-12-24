import { midnight } from './built-in.ts';
import { resolveTheme } from './resolve.ts';
import { sectionIds, type Theme } from './theme.ts';

/**
 * A theme that text is readable in everywhere. A section where no text color works has the look of
 * the whole app instead, and a whole app where none works has the look of Midnight.
 */
export function usableTheme(theme: Theme): Theme {
  const clashing = (of: Theme) => new Set(resolveTheme(of).clashes.map(({ place }) => place));
  let result = theme;
  let places = clashing(result);
  if (places.has('base')) {
    result = { ...result, base: midnight.base };
    places = clashing(result);
  }
  if (!places.size) return result;
  const sections = { ...result.sections };
  for (const id of sectionIds) if (places.has(id)) delete sections[id];
  return { ...result, sections };
}
