import { createContext, useContext, type ReactNode } from 'react';

/**
 * The search of Settings. `query` is empty outside a search. `whole` is true inside a group that
 * matches as a whole, where each setting shows.
 */
export interface SettingsSearch {
  query: string;
  whole: boolean;
}

export const SearchContext = createContext<SettingsSearch>({ query: '', whole: false });

export const useSettingsSearch = () => useContext(SearchContext);

/** True when one of `texts` holds `query`, without case. Only strings count. */
export function matches(query: string, ...texts: Array<ReactNode | readonly string[]>): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return texts.some((text) =>
    Array.isArray(text)
      ? text.some((word: string) => word.toLowerCase().includes(needle))
      : typeof text === 'string' && text.toLowerCase().includes(needle),
  );
}

/**
 * True when a setting with the texts `label` and `hint` hides during the search: a search runs,
 * its group does not match as a whole, and neither text matches.
 */
export function useHiddenBySearch(...texts: ReactNode[]): boolean {
  const { query, whole } = useSettingsSearch();
  return query.trim() !== '' && !whole && !matches(query, ...texts);
}
