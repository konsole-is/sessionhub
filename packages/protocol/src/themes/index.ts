import { daylight, ember, midnight, neon, phosphor } from './built-in.ts';
import { christmas } from './christmas.ts';
import type { Theme } from './theme.ts';

export { contrast, rgb } from './color.ts';
export * from './read-theme.ts';
export * from './resolve.ts';
export * from './theme.ts';
export { midnight };

/** The themes that come with sessionhub, in the order of the Themes page. */
export const builtInThemes: readonly Theme[] = [
  midnight,
  daylight,
  neon,
  phosphor,
  ember,
  christmas,
];
