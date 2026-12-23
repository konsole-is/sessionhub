import { useEffect, useSyncExternalStore } from 'react';

/** How many fields of each review session hold a text that is not saved. */
const fields = new Map<string, number>();
/** How many actions of each review session change several comments now. */
const runs = new Map<string, number>();
const listeners = new Set<() => void>();

function add(counts: Map<string, number>, sessionId: string, count: number) {
  counts.set(sessionId, (counts.get(sessionId) ?? 0) + count);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Counts a field of the review as not saved while `unsaved` is true. */
export function useUnsavedField(sessionId: string, unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return;
    add(fields, sessionId, 1);
    return () => add(fields, sessionId, -1);
  }, [sessionId, unsaved]);
}

/** True while a field of the review in either tab holds a text that Submit would not send. */
export const useHasUnsaved = (sessionId: string) =>
  useSyncExternalStore(subscribe, () => (fields.get(sessionId) ?? 0) > 0);

/** Runs `change` and holds Submit until it settles, also when the owner leaves the session. */
export async function holdingSubmit(sessionId: string, change: () => Promise<unknown>) {
  add(runs, sessionId, 1);
  try {
    await change();
  } finally {
    add(runs, sessionId, -1);
  }
}

/** True while `holdingSubmit` runs for the session. */
export const useSubmitHeld = (sessionId: string) =>
  useSyncExternalStore(subscribe, () => (runs.get(sessionId) ?? 0) > 0);
