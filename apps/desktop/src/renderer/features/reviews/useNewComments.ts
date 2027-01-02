import { useEffect, useState, useSyncExternalStore } from 'react';
import { request } from '../../api/bridge.ts';
import { afterDialogs } from '../../components/Dialog.tsx';

const onFocusChange = (listener: () => void) => {
  window.addEventListener('focus', listener);
  window.addEventListener('blur', listener);
  return () => {
    window.removeEventListener('focus', listener);
    window.removeEventListener('blur', listener);
  };
};

/**
 * The ids of the comments to mark as new on the page `at`, or on none when it is null. `unseen`
 * has the new comments that the page shows now. The daemon hears that the owner saw them once no
 * dialog or inbox covers the focused window. The marks stay until the owner leaves the page.
 */
export function useNewComments(
  sessionId: string,
  at: string | null,
  unseen: string[],
  versions?: Record<string, string>,
): ReadonlySet<string> {
  const [marks, setMarks] = useState<{ at: string | null; ids: ReadonlySet<string> }>({
    at: null,
    ids: new Set(),
  });
  if (marks.at !== at) setMarks({ at, ids: new Set(unseen) });
  else if (unseen.some((id) => !marks.ids.has(id)))
    setMarks({ at, ids: new Set([...marks.ids, ...unseen]) });
  const focused = useSyncExternalStore(onFocusChange, () => document.hasFocus());
  const ids = unseen.join('\n');
  useEffect(() => {
    if (!ids || !focused) return;
    // After a failure the comments stay new, and the next visit sends them again.
    return afterDialogs(() => {
      const displayed = ids.split('\n');
      request('reviews.markSeen', {
        sessionId,
        ids: displayed,
        ...(versions && {
          versions: Object.fromEntries(displayed.map((id) => [id, versions[id]!])),
        }),
      }).catch(() => {});
    });
  }, [sessionId, ids, versions, focused]);
  return marks.ids;
}
