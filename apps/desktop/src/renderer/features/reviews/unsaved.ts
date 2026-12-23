import { useEffect, useSyncExternalStore } from 'react';

/** How many fields of each review session hold a text that is not saved. */
const fields = new Map<string, number>();
const listeners = new Set<() => void>();

function add(sessionId: string, count: number) {
  fields.set(sessionId, (fields.get(sessionId) ?? 0) + count);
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
    add(sessionId, 1);
    return () => add(sessionId, -1);
  }, [sessionId, unsaved]);
}

/** True while a field of the review in either tab holds a text that Submit would not send. */
export const useHasUnsaved = (sessionId: string) =>
  useSyncExternalStore(subscribe, () => (fields.get(sessionId) ?? 0) > 0);
