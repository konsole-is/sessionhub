import { createContext, type ReactNode } from 'react';
import type { Thread } from '@sessionhub/protocol';

/** One empty list for every file or line without threads, so props compare equal between renders. */
export const noThreads: Thread[] = [];

/** A map key for a file of a workspace. */
export const fileKey = (root: string, path: string) => `${root}\0${path}`;

/**
 * The session whose Changes view shows a thread. A reply to a review thread of a code host names it,
 * so the daemon can pick the copy of the thread in a running session of that view.
 */
export const ViewerContext = createContext<string | null>(null);

/** How a view that is not the Changes tab shows a thread of its own session, one that no code host mirrors. */
export interface ThreadLook {
  /** The name of the thread in its header, in place of "Comment". */
  label: string;
  /** Blocks under the messages of an open thread. */
  footer: (thread: Thread) => ReactNode;
}

export const ThreadLookContext = createContext<ThreadLook | null>(null);
