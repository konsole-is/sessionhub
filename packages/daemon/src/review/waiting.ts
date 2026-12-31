import type {
  HostComment,
  HostReviewThread,
  IssueDetail,
  MergeStatus,
  PullRequestDetail,
  WaitingEntry,
} from '@sessionhub/protocol';
import type { AnswerableQuestion } from '../store/store.ts';

/** When the owner read each comment or review, by its id. */
export type ReadMarks = ReadonlyMap<string, number>;

/** Whether the owner read `comment`, and it did not change after that. */
function isRead(marks: ReadMarks, id: string, editedAt: number | null): boolean {
  const readAt = marks.get(id);
  return readAt !== undefined && (editedAt === null || editedAt <= readAt);
}

const submittedAt = (comment: HostComment) => comment.publishedAt ?? comment.createdAt;

/**
 * The comments of a review thread without drafts, by the time of submission. The host can sort a
 * comment by the start of its draft, before a comment that was submitted earlier.
 */
function submittedComments(thread: HostReviewThread): HostComment[] {
  return thread.comments
    .filter((comment) => !comment.pending)
    .sort((a, b) => submittedAt(a) - submittedAt(b));
}

/**
 * The ids of everything on an item that `waitingEntries` or `ownReviewEntries` can name, so that
 * a first read can mark them all as read. A draft of the owner is not one of them, because it is
 * new when the owner submits it.
 */
export function entryIds(detail: PullRequestDetail | IssueDetail): string[] {
  const ids = detail.comments.map((comment) => comment.id);
  if ('threads' in detail) {
    ids.push(...detail.reviews.filter((r) => r.state !== 'pending').map((review) => review.id));
    for (const thread of detail.threads) {
      const last = [
        thread.comments.findLast((comment) => !comment.pending),
        submittedComments(thread).at(-1),
      ];
      ids.push(...last.flatMap((comment) => comment?.id ?? []));
    }
  }
  return [...new Set(ids)];
}

export function entryRevision(
  detail: PullRequestDetail | IssueDetail | null | undefined,
  ref: string,
) {
  return JSON.stringify(entrySnapshot(detail, ref));
}

export function entrySnapshot(
  detail: PullRequestDetail | IssueDetail | null | undefined,
  ref: string,
) {
  if (!detail || ref === 'conflict') return;
  if ('reviews' in detail) {
    const review = detail.reviews.find((r) => r.id === ref);
    if (review && !review.retainedForDiscussion)
      return { at: review.submittedAt, body: review.body };
    const thread = detail.threads.find((t) => t.id === ref);
    if (thread) {
      const last = thread.comments.at(-1);
      return {
        resolved: thread.resolved,
        id: last?.id,
        at: last?.editedAt ?? last?.createdAt,
        body: last?.body,
      };
    }
  }
  const comment = detail.comments.find((c) => c.id === ref);
  if (comment && !comment.retainedForDiscussion)
    return { at: comment.editedAt ?? comment.createdAt, body: comment.body };
}

/** What changes which entries wait for the owner, besides the read marks. */
export interface WaitingOptions {
  /**
   * The review threads that the owner reopened after the session fixed them, with the time
   * of the reopen. Each waits, also when its last comment is the owner's, until the owner
   * reads it or replies in it after that time.
   */
  reopened?: ReadonlyMap<string, number>;
  /** The kinds that wait. A comment and a review text are both comments. */
  waits?: { threads: boolean; comments: boolean; conflicts: boolean };
  /** The logins of the bots whose plain comments wait. Case does not count. */
  waitingBots?: readonly string[];
  /** A review by a bot that was submitted before this time does not wait. */
  botReviewsFrom?: number;
  /** The ids of the entries that auto-fix sent to the session: they wait for the session. */
  sent?: ReadonlySet<string>;
  /** The time each discussion opened, keyed like questions. */
  discussions?: ReadonlyMap<string, number>;
  /**
   * The questions that the session handed back with ask_owner, by the id of the review
   * thread, of the comment or review, or "conflict". The question stays visible throughout an open discussion.
   */
  questions?: ReadonlyMap<string, { text: string; at: number }>;
}

/** An entry that auto-fix can send. */
export interface DueEntry extends WaitingEntry {
  /** Set when the owner answered a question of the session in the review thread on the host. */
  answer?: {
    askedAt: number;
    question: string;
    text: string;
    sessionId: string;
    /** The private message that the question is about, by its negative id. */
    privateId: number | null;
  };
  /** Set when the owner wrote the entry in a review: what they wrote since the last answer. */
  own?: { text: string };
}

/**
 * The review threads in which the owner, `viewer`, replied to a question of a session on the
 * code host. The session posts under the same login, so `posted` tells whether sessionhub
 * posted a comment of a thread. Resolved threads count too, and a draft of a review does not.
 */
export function hostAnswers(
  detail: PullRequestDetail | IssueDetail,
  viewer: string,
  questions: ReadonlyMap<string, AnswerableQuestion>,
  posted: (threadId: string, comment: HostComment) => boolean,
): DueEntry[] {
  if (!('threads' in detail)) return [];
  return detail.threads.flatMap((thread) => {
    const question = questions.get(thread.id);
    if (!question) return [];
    const answers = thread.comments.filter(
      (comment) =>
        comment.author.login.toLowerCase() === viewer.toLowerCase() &&
        comment.createdAt >= question.from &&
        (question.closedAt === null || comment.createdAt <= question.closedAt) &&
        !comment.pending &&
        !posted(thread.id, comment),
    );
    const last = answers.at(-1);
    if (!last) return [];
    return [
      {
        kind: 'thread' as const,
        id: last.id,
        threadId: thread.id,
        author: last.author,
        at: last.createdAt,
        answer: {
          askedAt: question.askedAt,
          question: question.text,
          sessionId: question.sessionId,
          privateId: question.privateId,
          text: answers.map((comment) => comment.body).join('\n\n'),
        },
      },
    ];
  });
}

/** Which reviews of the owner `ownReviewEntries` leaves out. */
export interface OwnReviewRules {
  waits?: { threads: boolean; comments: boolean };
  /** What the owner submitted before this time is left out. */
  from: number;
  /** Whether a session wrote a comment of a review thread. It has the login of the owner too. */
  bySession: (threadId: string, comment: HostComment) => boolean;
}

/**
 * What the owner, `viewer`, wrote in reviews of their own pull request for the session that works
 * on it: each review text, and each open review thread that the owner started and in which they
 * wrote last. A draft counts only after the owner submits it.
 */
export function ownReviewEntries(
  detail: PullRequestDetail | IssueDetail,
  viewer: string,
  marks: ReadMarks,
  { waits = { threads: true, comments: true }, from, bySession }: OwnReviewRules,
): DueEntry[] {
  const own = (login: string) => login.toLowerCase() === viewer.toLowerCase();
  if (!('threads' in detail) || !own(detail.author.login)) return [];
  const entries: DueEntry[] = [];
  for (const review of waits.comments ? detail.reviews : []) {
    if (
      review.retainedForDiscussion ||
      review.state === 'pending' ||
      !own(review.author.login) ||
      review.submittedAt < from ||
      isRead(marks, review.id, review.submittedAt)
    )
      continue;
    entries.push({
      kind: 'review',
      id: review.id,
      threadId: null,
      author: review.author,
      at: review.submittedAt,
      own: { text: review.body },
    });
  }
  for (const thread of waits.threads ? detail.threads : []) {
    const comments = submittedComments(thread);
    const [first] = comments;
    const last = comments.at(-1);
    if (thread.resolved || !first || !last || !own(first.author.login)) continue;
    const byOwner = (comment: HostComment) =>
      own(comment.author.login) && !bySession(thread.id, comment);
    if (
      !byOwner(last) ||
      submittedAt(last) < from ||
      isRead(marks, last.id, Math.max(submittedAt(last), last.editedAt ?? 0))
    )
      continue;
    const since = comments
      .slice(comments.findLastIndex((comment) => !byOwner(comment)) + 1)
      .filter((comment) => submittedAt(comment) >= from);
    entries.push({
      kind: 'thread',
      id: last.id,
      threadId: thread.id,
      author: last.author,
      at: last.editedAt ?? last.createdAt,
      own: { text: since.map((comment) => comment.body).join('\n\n') },
    });
  }
  return entries;
}

/**
 * What on an item waits for the owner, oldest first. `viewer` is the owner's login on the
 * host: the session posts under it, so its comments are the owner's or the session's.
 *
 * - A review thread that is not resolved waits when its last comment is someone else's
 *   and the owner did not read it, whatever its author, so that a review bot's thread does.
 * - A comment or a review text by someone else waits until the owner reads it, and again
 *   when its author changes it after that. A review text by a bot waits too, unless it
 *   was submitted before `botReviewsFrom`, but a plain comment by a bot waits only when
 *   its author is on `waitingBots`.
 * - A merge conflict of an open pull request waits.
 * - An entry that auto-fix sent waits for the session instead, unless the session asked a
 *   question about it or the owner opened a discussion.
 */
export function waitingEntries(
  detail: PullRequestDetail | IssueDetail,
  viewer: string,
  marks: ReadMarks,
  options: WaitingOptions = {},
): WaitingEntry[] {
  const own = (login: string) => login.toLowerCase() === viewer.toLowerCase();
  const waits = (comment: HostComment) =>
    !comment.retainedForDiscussion &&
    !own(comment.author.login) &&
    !isRead(marks, comment.id, comment.editedAt);
  const bots = new Set((options.waitingBots ?? []).map((login) => login.toLowerCase()));
  const entries: WaitingEntry[] = detail.comments
    .filter(
      (comment) =>
        (!comment.author.bot || bots.has(comment.author.login.toLowerCase())) && waits(comment),
    )
    .map((comment) => ({
      kind: 'comment',
      id: comment.id,
      threadId: null,
      author: comment.author,
      at: comment.editedAt ?? comment.createdAt,
    }));
  if ('threads' in detail) {
    for (const review of detail.reviews) {
      if (
        review.retainedForDiscussion ||
        own(review.author.login) ||
        isRead(marks, review.id, null)
      )
        continue;
      if (review.author.bot && review.submittedAt < (options.botReviewsFrom ?? 0)) continue;
      entries.push({
        kind: 'review',
        id: review.id,
        threadId: null,
        author: review.author,
        at: review.submittedAt,
      });
    }
    for (const thread of detail.threads) {
      const last = thread.comments.at(-1);
      const reopenedAt = options.reopened?.get(thread.id);
      const reopened =
        reopenedAt !== undefined &&
        last !== undefined &&
        !((marks.get(last.id) ?? -1) > reopenedAt) &&
        !(own(last.author.login) && last.createdAt > reopenedAt);
      if (thread.resolved || !last || !(waits(last) || reopened)) continue;
      entries.push({
        kind: 'thread',
        id: last.id,
        threadId: thread.id,
        author: last.author,
        at: last.editedAt ?? last.createdAt,
      });
    }
    const open = detail.state === 'open' || detail.state === 'draft';
    if (open && detail.mergeable === 'conflicting' && !marks.has('conflict')) {
      entries.push({
        kind: 'conflict',
        id: 'conflict',
        threadId: null,
        author: null,
        at: detail.updatedAt,
      });
    }
  }
  const kinds = options.waits ?? { threads: true, comments: true, conflicts: true };
  const shown = entries.filter(
    (entry) =>
      !options.sent?.has(entry.id) &&
      (entry.kind === 'thread'
        ? kinds.threads
        : entry.kind === 'conflict'
          ? kinds.conflicts
          : kinds.comments),
  );
  return withDiscussions(detail, marks, options, shown);
}

/** Open discussions remain visible from the cached host item while the viewer is unknown. */
export function withDiscussions(
  detail: PullRequestDetail | IssueDetail,
  marks: ReadMarks,
  options: WaitingOptions,
  shown: WaitingEntry[] = [],
): WaitingEntry[] {
  const refs = new Set([
    ...(options.discussions?.keys() ?? []),
    ...(options.questions?.keys() ?? []),
  ]);
  for (const ref of refs) {
    const question = options.questions?.get(ref);
    const opened = options.discussions?.get(ref);
    const at = question?.at ?? opened!;
    const entry = discussionEntry(detail, ref, at);
    if (!entry || (opened === undefined && (marks.get(entry.id) ?? -1) >= at)) continue;
    const same = shown.find((other) => other.kind === entry.kind && other.id === entry.id);
    const target = same ?? entry;
    if (opened !== undefined) target.discussion = true;
    if (question) {
      target.question = question.text;
      target.askedAt = question.at;
    }
    if (!same) shown.push(target);
  }
  return shown.sort((a, b) => a.at - b.at);
}

/** The entry under discussion, or null when it is gone from the item. */
export function discussionEntry(
  detail: PullRequestDetail | IssueDetail,
  ref: string,
  at: number,
): WaitingEntry | null {
  if (ref === 'conflict')
    return { kind: 'conflict', id: 'conflict', threadId: null, author: null, at };
  const comment = detail.comments.find((c) => c.id === ref);
  if (comment) return { kind: 'comment', id: ref, threadId: null, author: comment.author, at };
  if (!('threads' in detail)) return null;
  const review = detail.reviews.find((r) => r.id === ref);
  if (review) return { kind: 'review', id: ref, threadId: null, author: review.author, at };
  const thread = detail.threads.find((t) => t.id === ref);
  const last = thread?.comments.at(-1);
  if (!last) return null;
  return { kind: 'thread', id: last.id, threadId: ref, author: last.author, at };
}

/**
 * The first thing that blocks the merge of a pull request, in this order: conflicts,
 * changes requested, a failed check, missing approvals, and checks that still run. A pull
 * request that needs an approval is never ready, also when the host does not say how many.
 */
export function mergeStatus(detail: PullRequestDetail): MergeStatus {
  if (detail.state === 'merged') return { kind: 'merged', text: 'Merged' };
  if (detail.state === 'closed') return { kind: 'closed', text: 'Closed' };
  if (detail.state === 'draft') return { kind: 'draft', text: 'Draft' };
  if (detail.mergeable === 'conflicting') return { kind: 'conflicts', text: 'Has conflicts' };
  if (detail.reviewDecision === 'changes_requested')
    return { kind: 'changes_requested', text: 'Changes requested' };
  const failed = detail.checks.filter((check) => check.state === 'failed');
  if (failed.length > 0)
    return {
      kind: 'failed_check',
      text: failed.length === 1 ? `${failed[0]!.name} failed` : `${failed.length} checks failed`,
    };
  const missing = Math.max(
    detail.requiredApprovals === null ? 0 : detail.requiredApprovals - detail.approvals,
    detail.reviewDecision === 'review_required' ? 1 : 0,
  );
  if (missing > 0)
    return {
      kind: 'needs_approval',
      text: `Needs ${missing} ${missing === 1 ? 'approval' : 'approvals'}`,
    };
  const running = detail.checks.filter((check) => check.state === 'running').length;
  if (running > 0)
    return {
      kind: 'checks_running',
      text: `${running} ${running === 1 ? 'check runs' : 'checks run'}`,
    };
  return { kind: 'ready', text: 'Ready to merge' };
}
