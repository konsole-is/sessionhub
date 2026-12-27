import { daylight, ember, midnight, neon, phosphor } from './built-in.ts';
import { christmas } from './christmas.ts';
import { inTheMatrix } from './in-the-matrix.ts';
import { octopusGarden } from './octopus-garden.ts';
import type { Theme } from './theme.ts';

/** The themes that come with sessionhub, in the order of the Themes page. */
export const builtInThemes: readonly Theme[] = [
  midnight,
  daylight,
  neon,
  phosphor,
  ember,
  inTheMatrix,
  octopusGarden,
  christmas,
];
