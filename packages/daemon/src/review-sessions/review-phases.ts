import type { ApprovalWait, Phase, ReviewTurn } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import { approvalWait, type Moment } from './approval.ts';
import { ADVICE_TEXT, attentionOf, type Attention } from './attention.ts';
import { approvalCounts, isFollowed } from './following.ts';
import { reviewEvents } from './review-events.ts';

/** Whose turn it is in the sidebar and the review phases. */
export function reviewTurn(
  review: ReviewRecord,
  moment: Moment,
  wait: ApprovalWait | null = approvalWait(review, moment),
): ReviewTurn | undefined {
  if (!isFollowed(review)) return undefined;
  // An open concern or an earlier approval can hide a change that the agent still has to check.
  if (
    wait === 'agent' ||
    wait === 'stopped' ||
    review.following.owedSince !== null ||
    reviewEvents(review.following.heard, review).length > 0
  )
    return moment.agentRuns ? 'agent' : 'stopped';
  return wait === 'approved' ? 'approved' : 'author';
}

/** The sidebar and the phases use the same assessment and owner decisions. */
export function reviewProgress(review: ReviewRecord, moment: Moment) {
  const wait = approvalWait(review, moment);
  const turn = reviewTurn(review, moment, wait);
  const calls = attentionOf(review, moment);
  return { turn, calls, phases: reviewPhases(review, moment, wait, turn, calls) };
}

/** Each round reuses the same phases. Only a decision or action of the owner uses "waiting". */
function reviewPhases(
  review: ReviewRecord,
  moment: Moment,
  wait: ApprovalWait | null,
  turn: ReviewTurn | undefined,
  calls: Attention[],
): Phase[] {
  const { url, number, following, hostData, state } = review;
  const first: Phase = {
    title: 'Review the pull request',
    state: 'done',
    links: [{ kind: 'pr', url, number }],
    pullRequest: url,
  };
  const author: Phase = { title: 'Wait for the author', state: 'next' };
  const changes: Phase = { title: 'Review changes', state: 'next' };
  const approve: Phase = { title: 'Approve the pull request', state: 'next' };
  const feedback = hostData.sentReviews.some((sent) => sent.state !== 'approved');
  const sent =
    review.reviewedHead !== null ||
    hostData.sentReviews.length > 0 ||
    following.rounds.some(({ reviewId }) => reviewId !== null);
  if (state === 'merged' || state === 'closed') {
    const end: Phase = { title: `Pull request ${state}`, state: 'done' };
    if (!sent) return [{ ...end, links: first.links, pullRequest: url }];
    return approvalCounts(review) ? [first, { ...approve, state: 'done' }, end] : [first, end];
  }
  const advice = calls.find((call) => call.advice)?.advice;
  const checking = turn === 'agent' || turn === 'stopped' || moment.sendsRound;
  const phases = [first, author, changes, approve];
  if (review.isOwn) {
    first.state = sent ? 'done' : 'doing';
    return [first];
  }
  if (!checking && (turn === 'approved' || wait === null || advice?.outcome === 'approve')) {
    if (turn === 'approved') approve.state = approvalCounts(review) ? 'done' : 'doing';
    else approve.state = wait === null ? 'doing' : 'waiting';
    if (wait === 'failed') approve.note = 'Approval failed.';
    if (!feedback) return [first, approve];
    author.state = 'done';
    changes.state = 'done';
    return phases;
  }
  const current = sent ? changes : first;
  if (sent) author.state = 'done';
  if (calls.length > 0 || moment.unsent.suggestions > 0 || turn === 'stopped') {
    current.state = 'waiting';
    if (advice) current.note = ADVICE_TEXT[advice.outcome];
    else if (turn === 'stopped') current.note = 'Restart the agent to check the changes.';
    else current.note = 'Your decision is needed.';
  } else if (!sent || checking || moment.unsent.comments > 0) {
    current.state = 'doing';
  } else {
    author.state = 'doing';
    if (wait === 'draft') author.note = 'The pull request is still a draft.';
  }
  return phases;
}
