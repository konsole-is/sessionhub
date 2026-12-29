import { useEffect, useSyncExternalStore } from 'react';
import { request } from '../../api/bridge.ts';

/** How many fields of each review session hold a text that is not saved. */
const fields = new Map<string, number>();
/** How many replies of each review session hold a text that is not posted. */
const replies = new Map<string, number>();
/** How many actions of each review session change several comments now. */
const runs = new Map<string, number>();
const listeners = new Set<() => void>();
/** Names this window, because several windows can write one review. */
const EDITOR = crypto.randomUUID();
/** The timer of each review session with such a field or reply. */
const repeats = new Map<string, ReturnType<typeof setInterval>>();
/** Well within the time that `reviews.setWriting` lasts. */
const REPEAT_MS = 30_000;

function add(counts: Map<string, number>, sessionId: string, count: number) {
  counts.set(sessionId, (counts.get(sessionId) ?? 0) + count);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Keeps the daemon from an approval while a field or a reply holds a text. */
function tellDaemon(sessionId: string) {
  const writing = [fields, replies].some((counts) => (counts.get(sessionId) ?? 0) > 0);
  if (writing === repeats.has(sessionId)) return;
  // An older daemon does not know the method, and approves nothing.
  const say = () =>
    void request('reviews.setWriting', { sessionId, editor: EDITOR, writing }).catch(() => {});
  if (writing) repeats.set(sessionId, setInterval(say, REPEAT_MS));
  else {
    clearInterval(repeats.get(sessionId));
    repeats.delete(sessionId);
  }
  say();
}

function useCounted(counts: Map<string, number>, sessionId: string, counted: boolean) {
  useEffect(() => {
    if (!counted) return;
    add(counts, sessionId, 1);
    tellDaemon(sessionId);
    return () => {
      add(counts, sessionId, -1);
      tellDaemon(sessionId);
    };
  }, [counts, sessionId, counted]);
}

/** Counts a field of the review as not saved while `unsaved` is true. */
export const useUnsavedField = (sessionId: string, unsaved: boolean) =>
  useCounted(fields, sessionId, unsaved);

/** Holds an automatic approval back while `unposted` is true. Submit does not send a reply. */
export const useUnpostedReply = (sessionId: string, unposted: boolean) =>
  useCounted(replies, sessionId, unposted);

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
