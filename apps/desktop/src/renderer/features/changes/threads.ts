import { createContext, type ReactNode } from 'react';
import type { CreateThreadParams, ParamsOf, Thread } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';

/** One empty list for every file or line without threads, so props compare equal between renders. */
export const noThreads: Thread[] = [];

export const waitingForSession = (thread: Thread) =>
  thread.messages.some((message) => message.privateReplyPending) ||
  (!thread.resolved &&
    thread.messages.findLast(
      (message) => message.author !== 'host' && message.privateReplyPending === undefined,
    )?.author === 'you');

/** A map key for a file of a workspace. */
export const fileKey = (root: string, path: string) => `${root}\0${path}`;

/**
 * The session whose Changes view shows a thread. A reply to a review thread of a code host names it,
 * so the daemon can pick the copy of the thread in a running session of that view.
 */
export const ViewerContext = createContext<string | null>(null);

/** What a comment on a line is, which gives the bar of its lines and its block their color. */
export type CommentKind = 'suggestion' | 'review' | 'private' | 'host';

/** How a view that is not the Changes tab shows a thread of its own session, one that no code host mirrors. */
export interface ThreadLook {
  /** The name of the thread in its header, in place of "Comment". */
  label: string;
  kind: CommentKind;
  /** Blocks under the messages of an open thread. */
  footer: (thread: Thread) => ReactNode;
}

export const ThreadLookContext = createContext<ThreadLook | null>(null);

/**
 * Starts a thread of the owner on a file of the view. A view whose files are at a pinned
 * commit adds that commit, so that the daemon refuses lines of an older commit.
 */
export type CreateThread = (params: Omit<CreateThreadParams, 'head'>) => Promise<Thread>;

export const CreateThreadContext = createContext<CreateThread>((params) =>
  request('threads.create', params),
);

/**
 * Stores the Reviewed mark of a file of the view. A view whose files are at pinned commits
 * adds them, so that the daemon refuses a mark from an older diff.
 */
export type SetReviewed = (
  params: Omit<ParamsOf<'files.setReviewed'>, 'head' | 'base'>,
) => Promise<null>;

export const SetReviewedContext = createContext<SetReviewed>((params) =>
  request('files.setReviewed', params),
);
