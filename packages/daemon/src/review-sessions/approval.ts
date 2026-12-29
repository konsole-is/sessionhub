import type { ApprovalWait, HostReview, ReviewPermission } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import { concernsOf } from './concerns.ts';
import {
  approvalCounts,
  isFollowed,
  lastReviewAt,
  type Approval,
  type Following,
} from './following.ts';
import { reviewEvents } from './review-events.ts';

/** How often sessionhub tries a write on its own that the host refuses. */
export const MAX_TRIES = 3;

/** What the owner wrote or has to decide in a review that they did not send. */
export interface Unsent {
  comments: number;
  suggestions: number;
}

/** What the store does not say about a review now. */
export interface Moment {
  /** Whether the agent of the session runs. */
  agentRuns: boolean;
  now: number;
  unsent: Unsent;
}

export const permissionOf = ({ permission }: Following): ReviewPermission => permission ?? 'ask';

/** What the permission of the owner waits for before sessionhub writes to the host, or null. */
export function permissionWait({
  following,
  reviewedHead,
}: Pick<ReviewRecord, 'following' | 'reviewedHead'>): 'permission' | 'review' | null {
  const permission = permissionOf(following);
  if (permission === 'ask') return 'permission';
  return permission === 'after_review' && reviewedHead === null ? 'review' : null;
}

/**
 * The first thing that holds an approval of the pinned commits back, or null when sessionhub can
 * send one.
 */
export function approvalWait(
  review: ReviewRecord,
  { agentRuns, now, unsent }: Moment,
): ApprovalWait | null {
  const { following, head, base, baseRefName } = review;
  const { assessment, approvals, refused } = following;
  if (review.isOwn) return 'own';
  if (review.endedAt !== null) return 'ended';
  if (approvalCounts(review)) return 'approved';
  if (!isFollowed(review)) return 'review';
  if (review.state === 'draft') return 'draft';
  const concerns = concernsOf(review, { agentRuns, now });
  if (concerns.some(({ group }) => group !== 'settled')) return 'concerns';
  const isCurrent =
    !assessment ||
    (assessment.head === head &&
      assessment.base === base &&
      assessment.baseRefName === baseRefName);
  if (
    !isCurrent ||
    following.owedSince !== null ||
    concerns.some(({ checking }) => checking) ||
    reviewEvents(following.heard, review).length > 0
  )
    return agentRuns ? 'agent' : 'stopped';
  if (!assessment || assessment.at <= lastReviewAt(review)) return 'author';
  const { outcome } = assessment;
  if (outcome === 'wait') return 'author';
  if (outcome === 'ask_owner') return 'decision';
  if (outcome === 'review_again') return 'review_again';
  // One went out already, and the host does not list it yet or did not keep it.
  if (approvals.some(({ assessedAt }) => assessedAt === assessment.at)) return 'approved';
  if (unsent.comments + unsent.suggestions > 0) return 'unfinished';
  if (review.pendingReview) return 'pending';
  if (refused?.assessedAt === assessment.at && refused.tries >= MAX_TRIES) return 'failed';
  // An approval without a review also starts to follow the pull request.
  return permissionWait(review);
}

/** The permission after a Submit whose choice to approve later is `approves`, or missing. */
export function afterSubmit(
  permission: ReviewPermission | null,
  approves: boolean | undefined,
): ReviewPermission | null {
  if (approves === undefined) return permission;
  if (!approves) return 'ask';
  return permission === 'without_review' ? permission : 'after_review';
}

/**
 * `approvals` after the host listed `sentReviews`, the reviews of the owner. An approval without
 * an answer of the host takes the review that it made, and goes away when there is none.
 */
export function approvalsAfter(approvals: Approval[], sentReviews: HostReview[]): Approval[] {
  return approvals.flatMap((approval) => {
    if (approval.reviewId !== null) return approval;
    const made = sentReviews.find(
      ({ id, state, body, commentCount, commitOid }) =>
        // A push can dismiss it before this read. A review with any text is one of the owner.
        (state === 'approved' || state === 'dismissed') &&
        body.trim() === '' &&
        !commentCount &&
        commitOid === approval.head &&
        !approval.known.includes(id),
    );
    return made ? { ...approval, reviewId: made.id } : [];
  });
}

/** The reviews of `sentReviews` that the owner sent, and not sessionhub on its own. */
export const byOwner = (sentReviews: HostReview[], approvals: Approval[]) =>
  sentReviews.filter(({ id }) => !approvals.some(({ reviewId }) => reviewId === id));

const counted = (count: number, one: string, more = `${one}s`) =>
  count > 0 ? [`${count} ${count === 1 ? one : more}`] : [];

/** Tells the owner what is left of the review that they did not send. */
export function finishReason(review: ReviewRecord, { comments, suggestions }: Unsent): string {
  const start =
    concernsOf(review).length > 0
      ? 'Every concern is settled.'
      : 'Nothing else holds the approval back.';
  const parts = [
    ...counted(comments, 'comment not sent', 'comments not sent'),
    ...counted(suggestions, 'suggestion to decide', 'suggestions to decide'),
  ];
  if (parts.length === 0)
    return `${start} You have a review on GitHub that is not submitted. Submit or discard it there.`;
  return `${start} Finish your review: ${parts.join(', ')}.`;
}
