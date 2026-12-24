import type { GitAlert } from '@sessionhub/protocol';

/**
 * A pull request or an issue that the Git tab opens, by its key or its URL, and an entry of
 * it to show, such as the entry of a clicked notification.
 */
export interface GitTarget {
  key?: string;
  url?: string;
  entry?: GitAlert['entry'];
  /** Opens the item at its Summary, also when another of its tabs is open. */
  summary?: boolean;
  onOpened?: () => void;
  /** A new value for each request, so that the same entry opens again. */
  nonce: number;
}

export type OpenGit = (target: Omit<GitTarget, 'nonce'>) => void;

/** The id of the conversation entry that shows `entry`: a thread's id, or the entry's own. */
export function conversationEntryId(entry: GitAlert['entry']): string {
  return entry.kind === 'thread' ? (entry.threadId ?? entry.id) : entry.id;
}
