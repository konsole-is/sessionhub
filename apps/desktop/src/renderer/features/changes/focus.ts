import type { Thread } from '@sessionhub/protocol';

/** A request to show a thread: by its id, or the first open review thread of a pull request. */
export interface ThreadFocus {
  threadId?: number;
  prUrl?: string;
  /** Changes on every request, so the same thread can be shown twice. */
  nonce: number;
}

export function findFocusedThread(threads: Thread[], focus: ThreadFocus): Thread | null {
  if (focus.threadId !== undefined)
    return threads.find((thread) => thread.id === focus.threadId) ?? null;
  if (focus.prUrl) {
    const ofPr = threads.filter((thread) => thread.github?.prUrl === focus.prUrl);
    return ofPr.find((thread) => !thread.resolved) ?? ofPr[0] ?? null;
  }
  return null;
}
