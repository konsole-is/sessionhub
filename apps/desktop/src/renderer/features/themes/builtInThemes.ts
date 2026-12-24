import { daylight, ember, midnight, neon, phosphor } from './builtin.ts';
import { christmas } from './christmas/christmas.ts';
import type { Theme } from './theme.ts';

/** The themes that come with sessionhub, in the order of the Themes page. */
export const builtInThemes: readonly Theme[] = [
  midnight,
  daylight,
  neon,
  phosphor,
  ember,
  christmas,
];
