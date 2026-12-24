import type { Theme } from '@sessionhub/protocol/themes';
import { useState } from 'react';

/** The key of the open draft in the storage of the window. */
export const OPEN_DRAFT = 'sessionhub.theme-draft';

export interface ThemeDraft {
  theme: Theme;
  /** The theme before the first edit. */
  start: Theme;
  /** The id of the theme that the owner opened the editor from. */
  from: string;
}

function openDraft(): ThemeDraft | null {
  try {
    return JSON.parse(sessionStorage.getItem(OPEN_DRAFT) ?? 'null') as ThemeDraft | null;
  } catch {
    return null;
  }
}

/** The theme in the editor. It stays while the owner looks at another page, until the app closes. */
export function useThemeDraft() {
  const [draft, setDraft] = useState(openDraft);
  const change = (next: ThemeDraft | null) => {
    if (next) sessionStorage.setItem(OPEN_DRAFT, JSON.stringify(next));
    else sessionStorage.removeItem(OPEN_DRAFT);
    setDraft(next);
  };
  return [draft, change] as const;
}
