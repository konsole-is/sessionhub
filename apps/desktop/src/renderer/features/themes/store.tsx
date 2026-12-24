import { createContext, use, useMemo, useState, type ReactNode } from 'react';
import { midnight } from './builtin.ts';
import { builtInThemes } from './builtInThemes.ts';
import type { Theme } from './theme.ts';
import { ThemeStyles } from './ThemeStyles.tsx';

/** How many themes of their own a person can keep. */
export const MAX_SAVED = 5;

export interface ThemesState {
  /** The id of the theme in use. It is the id of `unsaved` while the app shows that look. */
  activeId: string;
  saved: Theme[];
  /** A look that an agent proposed and the owner kept, until it is saved or replaced. */
  unsaved: Theme | null;
}

export interface Themes extends ThemesState {
  apply: (id: string) => void;
  /** Saves a theme over the one with its id, or over `replace`, or as a new one. */
  save: (theme: Theme, options: { apply: boolean; replace?: string }) => void;
  remove: (id: string) => void;
}

const ThemesContext = createContext<Themes | null>(null);

export const useThemes = () => use(ThemesContext);

/** Holds the themes in memory and shows the page in the one in use. */
export function ThemesProvider({
  initial,
  children,
}: {
  initial?: Partial<ThemesState>;
  children: ReactNode;
}) {
  const [state, setState] = useState<ThemesState>({
    activeId: midnight.id,
    saved: [],
    unsaved: null,
    ...initial,
  });
  const themes = useMemo<Themes>(
    () => ({
      ...state,
      apply: (id) =>
        setState((now) => ({
          ...now,
          activeId: id,
          unsaved: now.unsaved?.id === id ? now.unsaved : null,
        })),
      save: (theme, { apply, replace }) =>
        setState((now) => {
          const at = now.saved.findIndex((item) => item.id === (replace ?? theme.id));
          const saved = at < 0 ? [...now.saved, theme] : now.saved.with(at, theme);
          const kept = now.unsaved?.id === theme.id;
          const lost = !apply && (kept || (replace === now.activeId && replace !== theme.id));
          return {
            saved,
            unsaved: kept ? null : now.unsaved,
            activeId: apply ? theme.id : lost ? midnight.id : now.activeId,
          };
        }),
      remove: (id) =>
        setState((now) => ({
          ...now,
          saved: now.saved.filter((item) => item.id !== id),
          activeId: now.activeId === id ? midnight.id : now.activeId,
        })),
    }),
    [state],
  );
  const active =
    [...builtInThemes, ...state.saved, ...(state.unsaved ? [state.unsaved] : [])].find(
      (theme) => theme.id === state.activeId,
    ) ?? midnight;
  return (
    <ThemesContext value={themes}>
      <ThemeStyles theme={active} />
      {children}
    </ThemesContext>
  );
}
