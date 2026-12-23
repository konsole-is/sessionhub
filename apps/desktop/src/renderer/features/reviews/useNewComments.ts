import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ReviewEntry, ReviewView } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { afterDialogs } from '../../components/Dialog.tsx';
import { entryKey, newIn } from './review.ts';

const onFocusChange = (listener: () => void) => {
  window.addEventListener('focus', listener);
  window.addEventListener('blur', listener);
  return () => {
    window.removeEventListener('focus', listener);
    window.removeEventListener('blur', listener);
  };
};

/**
 * The ids of the comments to mark as new in the entry `entry`, or in none when it is null. The
 * daemon hears that the owner saw them once no dialog or inbox covers the focused window. The
 * marks stay until the owner leaves the entry.
 */
export function useNewComments(
  view: ReviewView | undefined,
  entry: ReviewEntry | null,
): ReadonlySet<string> {
  const at = entry && entryKey(entry);
  const unseen = view && entry ? newIn(view, entry) : [];
  const [marks, setMarks] = useState<{ at: string | null; ids: ReadonlySet<string> }>({
    at: null,
    ids: new Set(),
  });
  if (marks.at !== at) setMarks({ at, ids: new Set(unseen) });
  else if (unseen.some((id) => !marks.ids.has(id)))
    setMarks({ at, ids: new Set([...marks.ids, ...unseen]) });
  const focused = useSyncExternalStore(onFocusChange, () => document.hasFocus());
  const sessionId = view?.sessionId;
  const ids = unseen.join('\n');
  useEffect(() => {
    if (!sessionId || !ids || !focused) return;
    // After a failure the comments stay new, and the next visit sends them again.
    return afterDialogs(() => {
      request('reviews.markSeen', { sessionId, ids: ids.split('\n') }).catch(() => {});
    });
  }, [sessionId, ids, focused]);
  return marks.ids;
}
