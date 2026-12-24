import type { Theme } from '@sessionhub/protocol/themes';
import { useSyncExternalStore } from 'react';

/** The key of the open draft in the storage of the window. */
export const OPEN_DRAFT = 'sessionhub.theme-draft';

export interface ThemeDraft {
  theme: Theme;
  /** The theme before the first edit. */
  start: Theme;
  /** The id of the theme that the owner opened the editor from. */
  from: string;
}

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

let text: string | null = null;
let read: ThemeDraft | null = null;
let saves = 0;

function openDraft(): ThemeDraft | null {
  const stored = sessionStorage.getItem(OPEN_DRAFT);
  if (stored === text) return read;
  text = stored;
  try {
    read = JSON.parse(stored ?? 'null') as ThemeDraft | null;
  } catch {
    read = null;
  }
  return read;
}

function setDraft(next: ThemeDraft | null) {
  if (next) sessionStorage.setItem(OPEN_DRAFT, JSON.stringify(next));
  else sessionStorage.removeItem(OPEN_DRAFT);
  for (const listener of listeners) listener();
}

function countSaves(change: 1 | -1) {
  saves += change;
  for (const listener of listeners) listener();
}

/** Counts as a change of the themes on its way until `save` ends. */
export async function whileSaving<T>(save: Promise<T>): Promise<T> {
  countSaves(1);
  try {
    return await save;
  } finally {
    countSaves(-1);
  }
}

/** The theme in the editor. It stays while the owner looks at another page, until the app closes. */
export const useThemeDraft = () => [useSyncExternalStore(subscribe, openDraft), setDraft] as const;

/** Whether a change of the themes is on its way, also one from before the owner left the page. */
export const useThemeSaving = () => useSyncExternalStore(subscribe, () => saves > 0);
