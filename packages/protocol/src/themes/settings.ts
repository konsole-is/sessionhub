import { z } from 'zod';
import { builtInThemes } from './all.ts';
import { midnight } from './built-in.ts';
import { readTheme } from './read-theme.ts';
import type { Theme } from './theme.ts';
import { usableTheme } from './usable.ts';

/** The id of the look that the owner kept from an agent. */
export const KEPT_THEME = 'kept';

/** How many themes of their own a person can save. */
export const MAX_SAVED_THEMES = 5;

type StoredTheme = Record<string, unknown> & { id: string };

/** Gives a new id to each theme that has none of its own, so that every id names one theme. */
function withIds(themes: Array<Record<string, unknown> | null>): StoredTheme[] {
  const given = new Set(themes.map((theme) => theme?.id));
  const taken = new Set<unknown>([KEPT_THEME, ...builtInThemes.map(({ id }) => id)]);
  return themes.flatMap((theme) => {
    if (!theme) return [];
    let id = theme.id;
    if (typeof id !== 'string' || !/^[a-z0-9-]{1,64}$/.test(id) || taken.has(id)) {
      let number = 1;
      while (taken.has(`saved-${number}`) || given.has(`saved-${number}`)) number++;
      id = `saved-${number}`;
    }
    taken.add(id);
    return [{ ...theme, id: id as string }];
  });
}

const storedTheme = z.record(z.string(), z.unknown()).nullable().catch(null);

/** A value that sessionhub cannot read takes its default, so that no theme makes the file invalid. */
const values = z.object({
  /** The id of the theme in use. */
  use: z.string().catch(midnight.id).default(midnight.id),
  /** Whether the drawings of a theme show. */
  animations: z.boolean().catch(true).default(true),
  /** The look that the owner kept last from an agent and did not save, as `readTheme` takes it. */
  kept: storedTheme.default(null),
  /** The themes that the owner saved, as `readTheme` takes them. */
  saved: z.array(storedTheme).catch([]).default([]).transform(withIds),
});

export const themeSettingsSchema = values
  .catch(() => values.parse({}))
  .default(() => values.parse({}));
export type ThemeSettings = z.infer<typeof themeSettingsSchema>;

/** A theme out of the settings. */
export interface OwnTheme {
  /** The theme as the owner made it, with a value for each one that is missing or wrong. */
  theme: Theme;
  /** What the app shows. It differs from `theme` where no text is readable in that. */
  shown: Theme;
}

/** Gives the values that a stored theme lacks, for one from another version or edited by hand. */
const missing: Theme = { ...midnight, name: 'My theme', description: '', sections: {} };

function ownTheme(stored: Record<string, unknown>, id: string): OwnTheme {
  const theme = { ...readTheme(stored, missing).theme, id };
  return { theme, shown: usableTheme(theme) };
}

export const savedThemes = (settings: ThemeSettings): OwnTheme[] =>
  settings.saved.map((stored) => ownTheme(stored, stored.id));

/** The look that the owner kept from an agent and did not save. */
export const keptTheme = ({ kept }: ThemeSettings): OwnTheme | null =>
  kept && ownTheme(kept, KEPT_THEME);

/**
 * The theme that the settings name, without its drawings when animations are off. It is Midnight
 * for an id that this version does not know, and for an older daemon, which has no such settings.
 */
export function themeInUse(settings: ThemeSettings | undefined): Theme {
  const stored =
    settings?.use === KEPT_THEME
      ? settings.kept
      : settings?.saved?.find(({ id }) => id === settings.use);
  const theme = stored
    ? ownTheme(stored, settings!.use).shown
    : (builtInThemes.find(({ id }) => id === settings?.use) ?? midnight);
  return settings?.animations === false ? { ...theme, scenes: [] } : theme;
}

/**
 * Saves a theme over the saved one with the id `replace`, which is the id of the theme itself
 * unless the caller gives another. It is a new one when no saved theme has that id. The app then
 * uses it when `apply` is set. Throws for a new theme when all places are used.
 */
export function saveTheme(
  settings: ThemeSettings,
  theme: Theme,
  { apply, replace = theme.id }: { apply: boolean; replace?: string },
): ThemeSettings {
  const at = settings.saved.findIndex(({ id }) => id === replace);
  if (at < 0 && settings.saved.length >= MAX_SAVED_THEMES)
    throw new Error(
      `You have ${MAX_SAVED_THEMES} saved themes. Choose the one that this theme replaces.`,
    );
  const stored = { ...theme };
  return {
    ...settings,
    saved: at < 0 ? [...settings.saved, stored] : settings.saved.with(at, stored),
    use: apply || settings.use === replace ? theme.id : settings.use,
  };
}

/** Deletes a saved theme, or the kept look. The app goes back to Midnight when it was in use. */
export const deleteTheme = (settings: ThemeSettings, id: string): ThemeSettings => ({
  ...settings,
  saved: settings.saved.filter((theme) => theme.id !== id),
  kept: id === KEPT_THEME ? null : settings.kept,
  use: settings.use === id ? midnight.id : settings.use,
});
