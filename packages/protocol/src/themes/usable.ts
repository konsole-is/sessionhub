import { midnight } from './built-in.ts';
import { resolveTheme, type Place } from './resolve.ts';
import { sectionIds, type Theme } from './theme.ts';

const clashing = (theme: Theme) => new Set(resolveTheme(theme).clashes.map(({ place }) => place));

/** The theme with the look of the whole app in each of the given sections. */
function plainIn(places: Set<Place>, theme: Theme): Theme {
  const sections = { ...theme.sections };
  for (const id of sectionIds) if (places.has(id)) delete sections[id];
  return { ...theme, sections };
}

/**
 * A theme that text is readable in everywhere. A section where no text color works has the look of
 * the whole app instead. That look is the one of Midnight when the chosen one does not work there.
 */
export function usableTheme(theme: Theme): Theme {
  const places = clashing(theme);
  if (!places.size) return theme;
  const plain = plainIn(places, theme);
  if (!clashing(plain).size) return plain;
  const onMidnight = { ...theme, base: midnight.base };
  return plainIn(clashing(onMidnight), onMidnight);
}
