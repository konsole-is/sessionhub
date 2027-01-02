import type {
  HostComment,
  HostReview,
  HostReviewThread,
  ReviewHostData,
} from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import {
  answeredNow,
  concernsOf,
  concernThreads,
  isConcern,
  markKey,
  ownInConcerns,
} from './concerns.ts';
import {
  addedIn,
  approvalCounts,
  authorComments,
  byOthers,
  commentKey,
  hasLost,
  isAutoreview,
  isOvertaken,
  isRewritten,
  keyedComment,
  lastReviewAt,
  NO_ANSWER,
  ownApproval,
  published,
  resolvedByReviewer,
  reviewsOfOwner,
  sameState,
  shownAt,
  stateOfThread,
  type Heard,
} from './following.ts';
import { openPoints, ownerComments, pointKey, pointsOf, unreadComments } from './points.ts';

/** Something on the pull request that the agent must assess. */
export type FollowEvent =
  /** The first message after a review, when something happened already. */
  | { kind: 'first' }
  /** Another review of the owner, while something waits for an assessment. */
  | { kind: 'review' }
  | { kind: 'head'; from: string; to: string }
  | { kind: 'base'; from: string; to: string }
  | { kind: 'answered' | 'edited' | 'resolved' | 'reopened'; threadId: string }
  /** The owner edited the comment that the assessment of a concern is about. */
  | { kind: 'rewritten'; concernId: string }
  /** A comment in a thread or about a point is gone. */
  | { kind: 'deleted'; concernId: string; onPullRequest?: true }
  /** The owner wrote another comment in a concern that is still open. */
  | { kind: 'replied'; concernId: string }
  | { kind: 'comment'; id: string }
  | { kind: 'external'; id: string }
  | { kind: 'withdrawn'; id: string }
  /** A comment of the owner that the agent must go through. */
  | { kind: 'own'; id: string; edited: boolean }
  /** The owner marked, restored or corrected a point. */
  | { kind: 'point'; pointId: string }
  /** The owner settled or removed the last open concern, so nothing holds the agent back. */
  | { kind: 'settled' }
  | { kind: 'dismissed'; reviewId: string }
  | { kind: 'changes_requested' }
  | { kind: 'change_request_dismissed'; reviewId: string }
  | { kind: 'change_request_superseded'; reviewId: string }
  | { kind: 'changes_cleared' }
  | { kind: 'request'; by: string | null };

/**
 * Names what the owner settled or removed by hand. Null while a concern is open, and when the
 * owner did nothing.
 */
function settledByOwner(review: ReviewRecord): string | null {
  const concerns = concernsOf(review);
  if (concerns.some(({ group }) => group !== 'settled')) return null;
  const settled = concerns
    .filter(({ settledBy }) => settledBy === 'you')
    .map(({ id }) => `${id}@${review.concernMarks[id]?.at ?? ''}`);
  const removed = pointsOf(review)
    .filter((point) => point.removed)
    .map(pointKey);
  const keys = [...settled, ...removed].sort();
  return keys.length > 0 ? JSON.stringify(keys) : null;
}

function changeRequestsOf({
  reviews,
  textlessVerdicts,
  changesRequested,
  verdictOrder,
}: ReviewHostData) {
  const verdicts = [...reviews, ...(textlessVerdicts ?? [])];
  const order = new Map(verdictOrder?.map((id, index) => [id, index]));
  const approvedAt = new Map<string, { at: number; index: number }>();
  for (const { id, state, author, submittedAt } of verdicts) {
    if (state !== 'approved' || !submittedAt || !author || author.login === 'ghost') continue;
    const prior = approvedAt.get(author.login);
    const index = order.get(id) ?? -1;
    if (!prior || submittedAt > prior.at || (submittedAt === prior.at && index > prior.index))
      approvedAt.set(author.login, { at: submittedAt, index });
  }
  const active = ({ id, state, author, submittedAt }: (typeof verdicts)[number]) => {
    if (state !== 'changes_requested') return false;
    const approval = author && approvedAt.get(author.login);
    if (!approval || !submittedAt) return true;
    if (approval.at !== submittedAt) return approval.at < submittedAt;
    const index = order.get(id);
    return index === undefined || index > approval.index;
  };
  const requests = reviews.filter(active);
  return {
    ids: verdicts.filter(active).map(({ id }) => id),
    versions: Object.fromEntries(requests.map((request) => [request.id, commentKey(request)])),
    requested: changesRequested,
  };
}

export function externalComments(review: ReviewRecord) {
  const { viewer, comments, reviews } = review.hostData;
  const feedback: { comment: HostComment | HostReview; thread?: HostReviewThread }[] = [];
  if (!review.isOwn || isAutoreview(review.following) || viewer === null) return feedback;
  for (const comment of comments)
    if (!comment.pending && comment.author.login !== viewer && !comment.author.bot)
      feedback.push({ comment });
  for (const comment of reviews)
    if (comment.state !== 'dismissed' && !comment.author.bot) feedback.push({ comment });
  for (const thread of review.hostThreads) {
    if (thread.resolved || isConcern(thread, review)) continue;
    for (const comment of byOthers(thread, review))
      if (comment.author.login !== viewer) feedback.push({ comment, thread });
  }
  return feedback;
}

/** What the agent hears about `review` as it is stored now. */
export function heardOf(review: ReviewRecord): Heard {
  const { hostData, head, base, baseRefName } = review;
  const { viewer, sentReviews, reviewRequest } = hostData;
  const states = concernThreads(review).map(
    (thread) => [thread.id, stateOfThread(thread, review)] as const,
  );
  return {
    head,
    base,
    baseRefName,
    review: review.coveredReview,
    threads: Object.fromEntries(states.filter(([, state]) => !sameState(state, NO_ANSWER))),
    answered: answeredNow(review),
    own: ownInConcerns(review),
    comments: authorComments(review).map(commentKey),
    ownReplies: hostData.comments.filter((each) => each.author.login === viewer).map(commentKey),
    ownComments: ownerComments(review).map(({ key }) => key),
    points: openPoints(review)
      .filter(({ changedAt }) => changedAt !== null)
      .map(pointKey),
    marks: Object.entries(review.concernMarks).map(([id, mark]) => markKey(id, mark)),
    dismissed: sentReviews.filter(({ state }) => state === 'dismissed').map(({ id }) => id),
    ...(review.isOwn && {
      changeRequests: changeRequestsOf(hostData),
      externalComments: externalComments(review).map(({ comment }) => commentKey(comment)),
    }),
    request: reviewRequest?.at ?? null,
    settled: settledByOwner(review),
  };
}

/**
 * What the agent knows about `review` before the first message: all from before the last review,
 * and nothing that the owner wrote on the whole pull request. The host does not say when someone
 * resolved a thread, so each resolved one is news.
 */
export function heardAtReview(review: ReviewRecord): Heard {
  const now = heardOf(review);
  const { hostData, hostThreads, following } = review;
  const { comments, reviews, sentReviews, reviewRequest } = hostData;
  const at = lastReviewAt(review);
  const last = reviewsOfOwner(review).findLast(({ submittedAt }) => submittedAt === at);
  const order = hostData.verdictOrder ?? [];
  const lastIndex = last ? order.indexOf(last.id) : -1;
  const knownVerdict = ({
    id,
    state,
    submittedAt,
  }: NonNullable<ReviewHostData['textlessVerdicts']>[number]) => {
    if (submittedAt === undefined || submittedAt > at) return false;
    if (!review.isOwn || state !== 'changes_requested' || submittedAt < at) return true;
    const index = order.indexOf(id);
    return index >= 0 && index < lastIndex;
  };
  const approved = sentReviews.some(
    ({ submittedAt, state }) => submittedAt === at && state === 'approved',
  );
  const knownAt = (time: number, login: string) =>
    time < at || (time === at && (!approved || login === hostData.viewer));
  const known = (all: HostComment[]) =>
    all
      .filter((comment) => knownAt(shownAt(comment), comment.author.login))
      .map((each) =>
        each.editedAt && !knownAt(each.editedAt, each.author.login)
          ? { ...each, editedAt: null }
          : each,
      );
  const then = heardOf({
    ...review,
    hostThreads: hostThreads.map((thread) => ({
      ...thread,
      resolved: false,
      comments: known(thread.comments),
    })),
    hostData: {
      ...hostData,
      comments: known(comments),
      reviews: reviews.filter(
        (entry) =>
          knownVerdict(entry) &&
          knownAt(Math.max(entry.submittedAt, entry.editedAt ?? 0), entry.author.login),
      ),
      textlessVerdicts: hostData.textlessVerdicts?.filter(knownVerdict),
      sentReviews: sentReviews.filter(({ submittedAt }) => submittedAt <= at),
    },
  });
  return {
    ...now,
    head: review.reviewedHead ?? now.head,
    base: review.reviewedBase ?? now.base,
    baseRefName: following.reviewedBaseRef ?? now.baseRefName,
    threads: then.threads,
    answered: then.answered ?? [],
    own: then.own,
    comments: then.comments,
    externalComments: then.externalComments,
    changeRequests: then.changeRequests,
    ownComments: [],
    points: [],
    settled: null,
    dismissed: now.dismissed.filter((id) => id !== last?.id),
    request: reviewRequest && reviewRequest.at > at ? null : now.request,
  };
}

/** The ids of the concerns that the owner settled. */
const settledByYou = (review: ReviewRecord) =>
  new Set(concernsOf(review).flatMap(({ id, settledBy }) => (settledBy === 'you' ? id : [])));

/**
 * `before` with each comment that the owner added to a concern that they settled. It is no news,
 * also not after they open the concern again.
 */
export function withSettledReplies(before: Heard, review: ReviewRecord): Heard {
  const now = ownInConcerns(review);
  const own = { ...before.own };
  for (const id of settledByYou(review)) {
    const added = new Set(addedIn(own[id] ?? null, now[id] ?? null));
    const keys = (now[id]?.split(' ') ?? []).filter((key) => added.has(keyedComment(key)));
    if (keys.length > 0) own[id] = [...(own[id]?.split(' ') ?? []), ...keys].join(' ');
  }
  return { ...before, own };
}

/**
 * What changed for the agent since it heard `before`. Null in place of `before` starts to follow
 * the pull request: the events are the ones since the owner's last review, and each comment of the
 * owner that the agent did not go through, after one that says so. That one is also there when the
 * owner did not review it.
 */
export function reviewEvents(before: Heard | null, review: ReviewRecord): FollowEvent[] {
  const owed = review.following.owedSince !== null;
  if (before === null) {
    const since = reviewEvents(heardAtReview(review), review);
    const changed = review.following.headAt > 0 || review.following.retargetedAt !== undefined;
    const needsReview =
      review.reviewedHead === null && (changed || !ownApproval(review) || !approvalCounts(review));
    const isDue = owed || since.length > 0 || needsReview;
    return isDue ? [{ kind: 'first' }, ...since] : [];
  }
  const now = heardOf(review);
  const { assessment } = review.following;
  const isDone =
    approvalCounts(review) ||
    (assessment?.outcome === 'approve' && assessment.at > lastReviewAt(review));
  const isSettled = now.settled !== null && now.settled !== (before.settled ?? null) && !isDone;
  const events: FollowEvent[] = [];
  const prior = before.changeRequests;
  const requests = now.changeRequests;
  if (requests) {
    const changed = requests.ids.some(
      (id) =>
        !prior?.ids.includes(id) ||
        (prior.versions && prior.versions[id] !== requests.versions?.[id]),
    );
    if (changed || (requests.requested && !prior?.requested))
      events.push({ kind: 'changes_requested' });
    else if (
      !requests.requested &&
      (prior?.requested || (!requests.ids.length && prior?.ids.length))
    )
      events.push({ kind: 'changes_cleared' });
    if (requests.requested || requests.ids.length) {
      const { reviews, textlessVerdicts } = review.hostData;
      for (const { id, state } of [...reviews, ...(textlessVerdicts ?? [])]) {
        if (!prior?.ids.includes(id)) continue;
        if (state === 'dismissed') events.push({ kind: 'change_request_dismissed', reviewId: id });
        if (state === 'changes_requested' && !requests.ids.includes(id))
          events.push({ kind: 'change_request_superseded', reviewId: id });
      }
    }
  }
  if (before.externalComments && now.externalComments) {
    const known = new Set(before.externalComments);
    for (const key of now.externalComments)
      if (!known.has(key)) events.push({ kind: 'external', id: keyedComment(key) });
    const remaining = new Set(now.externalComments.map(keyedComment));
    for (const id of before.externalComments.map(keyedComment))
      if (!remaining.has(id)) events.push({ kind: 'withdrawn', id });
  }
  if (owed && isOvertaken(before, review)) events.push({ kind: 'review' });
  if (now.head !== before.head) events.push({ kind: 'head', from: before.head, to: now.head });
  // A push moves the merge base too. Alone, it moves only with the base branch.
  if (
    now.baseRefName !== before.baseRefName ||
    (now.head === before.head && now.base !== before.base)
  )
    events.push({ kind: 'base', from: before.baseRefName, to: now.baseRefName });
  for (const thread of concernThreads(review)) {
    const { id } = thread;
    const [was, is] = [before.threads[id] ?? NO_ANSWER, now.threads[id] ?? NO_ANSWER];
    const known = new Set(was.replies.map(keyedComment));
    if (is.replies.some((key) => !known.has(keyedComment(key))))
      events.push({ kind: 'answered', threadId: id });
    else if (is.replies.some((key) => !was.replies.includes(key)))
      events.push({ kind: 'edited', threadId: id });
    const byOwner = is.resolved
      ? resolvedByReviewer(thread, review)
      : review.concernMarks[id]?.reopened;
    if (was.resolved !== is.resolved && !byOwner)
      events.push({ kind: is.resolved ? 'resolved' : 'reopened', threadId: id });
  }
  const hasLostOne = (matched: string[]) => {
    const known = before.comments.filter((key) => matched.includes(keyedComment(key)));
    return hasLost(known, now.comments);
  };
  const concerns = [
    ...concernThreads(review).flatMap(({ id }) => {
      const found = review.following.concerns[id];
      if (!found) return [];
      const lost = hasLost(before.threads[id]?.replies ?? [], now.threads[id]?.replies ?? []);
      return { id, lost, lostAnswer: hasLostOne((found.answers ?? []).map(keyedComment)) };
    }),
    // The owner can settle a point before the agent assesses it, and a change opens it.
    ...openPoints(review).map(({ id, since }) => ({
      id,
      lost: hasLostOne(since.flatMap((match) => (match.kind === 'comment' ? match.id : []))),
      lostAnswer: false,
    })),
  ];
  const settled = settledByYou(review);
  const openings = [
    ...concernThreads(review).map((thread) => ({ id: thread.id, first: published(thread)[0]?.id })),
    ...openPoints(review).map(({ id, commentId }) => ({ id, first: commentId })),
  ];
  for (const { id: concernId, first } of openings) {
    const added = addedIn(before.own[concernId] ?? null, now.own[concernId] ?? null);
    if (added.some((id) => id !== first) && !settled.has(concernId))
      events.push({ kind: 'replied', concernId });
  }
  for (const { id: concernId, lost, lostAnswer } of concerns) {
    const [was, is] = [before.own[concernId] ?? null, now.own[concernId] ?? null];
    if (isRewritten(was, is)) events.push({ kind: 'rewritten', concernId });
    if (lost || hasLost(was?.split(' ') ?? [], is?.split(' ') ?? []))
      events.push({ kind: 'deleted', concernId });
    if (lostAnswer) events.push({ kind: 'deleted', concernId, onPullRequest: true });
  }
  for (const key of now.comments)
    if (!before.comments.includes(key)) events.push({ kind: 'comment', id: keyedComment(key) });
  const { ownComments = [], points = [] } = before;
  const knownOwn = new Set(ownComments.map(keyedComment));
  for (const { id, key } of unreadComments(review))
    if (!ownComments.includes(key)) events.push({ kind: 'own', id, edited: knownOwn.has(id) });
  for (const key of now.points ?? [])
    if (!points.includes(key)) events.push({ kind: 'point', pointId: keyedComment(key) });
  if (isSettled) events.push({ kind: 'settled' });
  for (const reviewId of now.dismissed)
    if (!before.dismissed.includes(reviewId)) events.push({ kind: 'dismissed', reviewId });
  if (now.request !== null && now.request !== before.request)
    events.push({ kind: 'request', by: review.hostData.reviewRequest?.by ?? null });
  return events;
}
