import type {
  AutoFixedEntry,
  HostComment,
  HostItem,
  HostReview,
  HostReviewThread,
  WaitingEntry,
} from '@sessionhub/protocol';

/** One block of the conversation of an item, with what waits for the owner on it. */
export type ConversationEntry = (
  | { kind: 'thread'; id: string; thread: HostReviewThread }
  | { kind: 'comment'; id: string; comment: HostComment }
  | { kind: 'review'; id: string; review: HostReview }
) & {
  /** When it started, which orders the conversation. */
  at: number;
  /** The id that `git.markRead` takes while it waits, or null when it does not wait. */
  waitingId: string | null;
  /** The question of the session, when it handed the entry back to the owner. */
  question: string | null;
  discussion: boolean;
  /** The agent of the session that owes the owner an answer in the discussion, or null. */
  withAgent: string | null;
  autoFixed: AutoFixedEntry | null;
};

export type ConversationFilter = 'all' | 'waiting' | 'autoFixed';

export const conversationFilterLabels: Record<ConversationFilter, string> = {
  all: 'All',
  waiting: 'Needs you',
  autoFixed: 'Auto-fixed',
};

/**
 * The review threads, comments and review texts of an item, newest first, each with what
 * waits for the owner on it and whether the session fixed it on its own.
 */
export function conversation(item: HostItem): ConversationEntry[] {
  const find = <T extends WaitingEntry>(
    entries: T[],
    kind: string,
    id: string,
    threadId: string | null,
  ) =>
    entries.find(
      (entry) => entry.kind === kind && (threadId ? entry.threadId === threadId : entry.id === id),
    );
  const waiting = (kind: string, id: string, threadId: string | null = null) => {
    const own = find(item.waiting, kind, id, threadId);
    const owed = own ? undefined : find(item.withAgent ?? [], kind, id, threadId);
    const entry = own ?? owed;
    return {
      waitingId: own?.id ?? null,
      withAgent: owed?.agent ?? null,
      question: entry?.question ?? null,
      discussion: entry?.discussion ?? false,
    };
  };
  const fixed = (id: string, threadId: string | null = null) =>
    item.autoFixed.find((entry) => (threadId ? entry.threadId === threadId : entry.id === id)) ??
    null;
  const comments = item.pullRequest?.comments ?? item.issue?.comments ?? [];
  const entries: ConversationEntry[] = comments.map((comment) => ({
    kind: 'comment',
    id: comment.id,
    comment,
    at: comment.createdAt,
    ...waiting('comment', comment.id),
    autoFixed: fixed(comment.id),
  }));
  for (const review of item.pullRequest?.reviews ?? [])
    entries.push({
      kind: 'review',
      id: review.id,
      review,
      at: review.submittedAt,
      ...waiting('review', review.id),
      autoFixed: fixed(review.id),
    });
  for (const thread of item.pullRequest?.threads ?? [])
    entries.push({
      kind: 'thread',
      id: thread.id,
      thread,
      at: thread.comments[0]?.createdAt ?? 0,
      ...waiting('thread', '', thread.id),
      autoFixed: fixed('', thread.id),
    });
  return entries.sort((a, b) => b.at - a.at);
}

/** The entries that a filter of the Conversation tab shows. */
export function filterConversation(
  entries: ConversationEntry[],
  filter: ConversationFilter,
): ConversationEntry[] {
  if (filter === 'waiting') return entries.filter((entry) => entry.waitingId !== null);
  if (filter === 'autoFixed') return entries.filter((entry) => entry.autoFixed !== null);
  return entries;
}

const reviewStates: Record<HostReview['state'], string> = {
  approved: 'approved',
  changes_requested: 'requested changes',
  commented: 'reviewed',
  dismissed: 'reviewed (dismissed)',
  pending: 'started a review',
};

/** The line over an entry, such as "bob requested changes" or "src/a.ts line 12". */
export function entryHeading(entry: ConversationEntry): string {
  if (entry.kind === 'review')
    return `${entry.review.author.login} ${reviewStates[entry.review.state]}`;
  if (entry.kind === 'comment')
    return `${entry.comment.agentLabel ?? entry.comment.author.login} commented`;
  const { path, startLine, line } = entry.thread;
  if (line === null) return path;
  return startLine !== null && startLine !== line
    ? `${path} lines ${startLine}-${line}`
    : `${path} line ${line}`;
}

export function commentBody(comment: HostComment) {
  const prefix = '[' + comment.agentLabel + ']';
  return comment.agentLabel && comment.body.startsWith(prefix)
    ? comment.body.slice(prefix.length).replace(/^(?:\r?\n\r?\n| )/, '')
    : comment.body;
}
