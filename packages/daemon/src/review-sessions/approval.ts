import type {
  ApprovalWait,
  HostReview,
  ReviewConcern,
  ReviewPermission,
} from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import { concernsOf } from './concerns.ts';
import {
  approvalCounts,
  approvedBy,
  isAutoreview,
  isFollowed,
  lastReviewAt,
  type Approval,
  type AutomaticReview,
  type Following,
} from './following.ts';
import { newComments } from './new-comments.ts';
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
  /** What holds back the review of an agent that runs the review, as `roundWait` says. */
  round?: 'failed' | 'pending' | null;
  /** Whether a review of an agent that runs the review goes out now, as `sendsRound` says. */
  sendsRound?: boolean;
  /** Whether a review of an agent that runs the review waits to go out, as `owesRound` says. */
  owesRound?: boolean;
}

export const permissionOf = ({ permission }: Following): ReviewPermission => permission ?? 'ask';

export function pendingSubmission(review: ReviewRecord) {
  const { submitted, approvedDiff } = review.following;
  if (!submitted || review.hostData.sentReviews.some(({ id }) => id === submitted.id)) return null;
  if (submitted.event !== 'approve') return submitted.event;
  if ((submitted.head ?? review.reviewedHead) !== review.head) return null;
  if (
    approvedDiff?.reviewId === submitted.id &&
    (approvedDiff.base !== review.base || approvedDiff.baseRefName !== review.baseRefName)
  )
    return null;
  return submitted.event;
}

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
 * Whether the agent assessed all that happened on the pull request at its pinned commits.
 * `concerns` are those of `concernsOf`.
 */
export function isAssessed(review: ReviewRecord, concerns: ReviewConcern[]): boolean {
  const { following, head, base, baseRefName } = review;
  const { assessment, heard, owedSince } = following;
  const isCurrent =
    !assessment ||
    (assessment.head === head &&
      assessment.base === base &&
      assessment.baseRefName === baseRefName);
  return (
    isCurrent &&
    owedSince === null &&
    !concerns.some(({ checking }) => checking) &&
    reviewEvents(heard, review).length === 0
  );
}

/**
 * The first thing that holds an approval of the pinned commits back, or null when sessionhub can
 * send one.
 */
export function approvalWait(
  review: ReviewRecord,
  { agentRuns, now, unsent }: Moment,
): ApprovalWait | null {
  const { following } = review;
  const { assessment, approvals, refused } = following;
  if (review.isOwn) return 'own';
  if (review.endedAt !== null) return 'ended';
  if (review.hostData.discussionPending) return 'discussion';
  const concerns = concernsOf(review, { agentRuns, now });
  // An approval of the agent does not say that a concern of later is settled.
  const isOutdated =
    isAutoreview(following) &&
    approvedBy(review) === 'agent' &&
    concerns.some(({ group }) => group !== 'settled');
  if (approvalCounts(review) && !isOutdated) return 'approved';
  if (!isFollowed(review)) return 'review';
  if (review.state === 'draft') return 'draft';
  if (concerns.some(({ group }) => group !== 'settled')) return 'concerns';
  if (!isAssessed(review, concerns)) return agentRuns ? 'agent' : 'stopped';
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
  const permission = permissionWait(review);
  if (!permission && newComments(review).some((comment) => comment.opensAuthorThread))
    return 'decision';
  return permission;
}

/** The permission after a Submit whose choice to approve later is `approves`, or missing. */
export function afterSubmit(
  permission: ReviewPermission | null,
  approves: boolean | undefined,
): ReviewPermission | null {
  if (approves === undefined) return permission;
  if (!approves) return 'ask';
  return permission === 'without_review' || permission === 'autoreview'
    ? permission
    : 'after_review';
}

/**
 * `sent` after the host listed `listed`, the reviews of the owner. One without an answer of the
 * host takes the review that it made, for which `isLike` is true, and goes away when there is none.
 */
export function confirmed<T extends AutomaticReview>(
  sent: T[],
  listed: HostReview[],
  isLike: (review: HostReview, each: T) => boolean,
): T[] {
  return sent.flatMap((each) => {
    if (each.reviewId !== null) return each;
    const made = listed.find(
      (review) =>
        (review.commentCount ?? 0) === (each.commentCount ?? 0) &&
        review.commitOid === each.head &&
        !each.known.includes(review.id) &&
        isLike(review, each),
    );
    return made ? { ...each, reviewId: made.id } : [];
  });
}

/** `approvals` after the host listed `listed`, as `confirmed` says. */
export const approvalsAfter = (approvals: Approval[], listed: HostReview[]) =>
  confirmed(
    approvals,
    listed,
    ({ state, body }, approval) =>
      // A push can dismiss it before this read. A review with another text is one of the owner.
      (state === 'approved' || state === 'dismissed') &&
      body.trim() === (approval.body ?? '').trim(),
  );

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
