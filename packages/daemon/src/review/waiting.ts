import type {
  HostComment,
  IssueDetail,
  MergeStatus,
  PullRequestDetail,
  WaitingEntry,
} from '@sessionhub/protocol';

/** When the owner read each comment or review, by its id. */
export type ReadMarks = Map<string, number>;

/** Whether the owner read `comment`, and it did not change after that. */
function isRead(marks: ReadMarks, id: string, editedAt: number | null): boolean {
  const readAt = marks.get(id);
  return readAt !== undefined && (editedAt === null || editedAt <= readAt);
}

/**
 * The ids of everything on an item that `waitingEntries` can name, so that a first read
 * can mark them all as read: comments, review texts and the last comment of each thread.
 */
export function entryIds(detail: PullRequestDetail | IssueDetail): string[] {
  const ids = detail.comments.map((comment) => comment.id);
  if ('threads' in detail) {
    ids.push(...detail.reviews.map((review) => review.id));
    for (const thread of detail.threads) {
      const last = thread.comments.at(-1);
      if (last) ids.push(last.id);
    }
  }
  return ids;
}

/**
 * What on an item waits for the owner, oldest first. `viewer` is the owner's login on the
 * host: the session posts under it, so its comments are the owner's or the session's.
 *
 * - A review thread that is not resolved waits when its last comment is someone else's
 *   and the owner did not read it, whatever its author, so that a review bot's thread does.
 * - A comment or a review text by someone else waits until the owner reads it, and again
 *   when its author changes it after that. A plain comment by a bot does not wait.
 * - A merge conflict of an open pull request waits while auto-fix is off.
 */
export function waitingEntries(
  detail: PullRequestDetail | IssueDetail,
  viewer: string,
  marks: ReadMarks,
  options: {
    autoFix: boolean;
    /**
     * The review threads that the owner reopened after the session fixed them, with the time
     * of the reopen. Each waits, also when its last comment is the owner's, until the owner
     * reads it or replies in it after that time.
     */
    reopened?: ReadonlyMap<string, number>;
  },
): WaitingEntry[] {
  const own = (login: string) => login.toLowerCase() === viewer.toLowerCase();
  const waits = (comment: HostComment) =>
    !own(comment.author.login) && !isRead(marks, comment.id, comment.editedAt);
  const entries: WaitingEntry[] = detail.comments
    .filter((comment) => !comment.author.bot && waits(comment))
    .map((comment) => ({
      kind: 'comment',
      id: comment.id,
      threadId: null,
      author: comment.author,
      at: comment.editedAt ?? comment.createdAt,
    }));
  if ('threads' in detail) {
    for (const review of detail.reviews) {
      if (review.author.bot || own(review.author.login) || isRead(marks, review.id, null)) continue;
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
    if (open && detail.mergeable === 'conflicting' && !options.autoFix) {
      entries.push({
        kind: 'conflict',
        id: 'conflict',
        threadId: null,
        author: null,
        at: detail.updatedAt,
      });
    }
  }
  return entries.sort((a, b) => a.at - b.at);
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
