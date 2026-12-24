import { z } from 'zod';
import { builtInThemes } from './all.ts';
import { midnight } from './built-in.ts';
import { readTheme } from './read-theme.ts';
import type { Theme } from './theme.ts';
import { usableTheme } from './usable.ts';

/** The id of the look that the owner kept from an agent. */
export const KEPT_THEME = 'kept';

/** A value that sessionhub cannot read takes its default, so that no theme makes the file invalid. */
const values = z.object({
  /** The id of the theme in use. */
  use: z.string().catch(midnight.id).default(midnight.id),
  /** Whether the drawings of a theme show. */
  animations: z.boolean().catch(true).default(true),
  /** The look that the owner kept last from an agent, as `readTheme` takes it. */
  kept: z.record(z.string(), z.unknown()).nullable().catch(null).default(null),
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
  const kept = settings?.use === KEPT_THEME && settings.kept;
  const theme = kept
    ? { ...usableTheme(readTheme(kept, { ...midnight, sections: {} }).theme), id: KEPT_THEME }
    : (builtInThemes.find(({ id }) => id === settings?.use) ?? midnight);
  return settings?.animations === false ? { ...theme, scenes: [] } : theme;
}
