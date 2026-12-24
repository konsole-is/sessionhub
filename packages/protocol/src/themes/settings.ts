import { z } from 'zod';
import { builtInThemes } from './all.ts';
import { midnight } from './built-in.ts';
import type { Theme } from './theme.ts';

/** A value that sessionhub cannot read takes its default, so that no theme makes the file invalid. */
const values = z.object({
  /** The id of the theme in use. */
  use: z.string().catch(midnight.id).default(midnight.id),
  /** Whether the drawings of a theme show. */
  animations: z.boolean().catch(true).default(true),
});

export const themeSettingsSchema = values
  .catch(() => values.parse({}))
  .default(() => values.parse({}));
export type ThemeSettings = z.infer<typeof themeSettingsSchema>;

/**
 * The theme that the settings name, without its drawings when animations are off. It is Midnight
 * for an id that this version does not know, and for an older daemon, which has no such settings.
 */
export function themeInUse(settings: ThemeSettings | undefined): Theme {
  const theme = builtInThemes.find(({ id }) => id === settings?.use) ?? midnight;
  return settings?.animations === false ? { ...theme, scenes: [] } : theme;
}
