import type { Thread } from '@sessionhub/protocol';

/**
 * A request to show a thread: by its id, by its code host's id, or the first open review
 * thread of a pull request. Or, with `path`, a request to show a file.
 */
export interface ThreadFocus {
  threadId?: number;
  prUrl?: string;
  /** The code host's id of a review thread of `prUrl`, to show that thread. */
  hostThreadId?: string;
  /** A file to show: a path relative to a workspace root, or an absolute path. */
  path?: string;
  /** The line of `path` to scroll to. */
  line?: number;
  /** Changes on every request, so the same thread can be shown twice. */
  nonce: number;
}

export function findFocusedThread(threads: Thread[], focus: ThreadFocus): Thread | null {
  if (focus.threadId !== undefined)
    return threads.find((thread) => thread.id === focus.threadId) ?? null;
  if (focus.prUrl) {
    const ofPr = threads.filter((thread) => thread.host?.prUrl === focus.prUrl);
    const exact = focus.hostThreadId
      ? ofPr.find((thread) => thread.host?.threadId === focus.hostThreadId)
      : undefined;
    if (exact) return exact;
    return ofPr.find((thread) => !thread.resolved) ?? ofPr[0] ?? null;
  }
  return null;
}
