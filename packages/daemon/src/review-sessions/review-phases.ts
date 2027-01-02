import {
  firstPullRequest,
  phaseLinks,
  type HostComment,
  type Phase,
  type PhaseItem,
  type PhaseLink,
  type PhaseState,
  type ReviewTurn,
} from '@sessionhub/protocol';
import type { PullRequestSnapshot } from '../hosts/code-host.ts';
import type { ReviewRecord } from '../store/store.ts';
import { approvalWait, pendingSubmission, type Moment } from './approval.ts';
import { ADVICE_TEXT, attentionOf, commentsForOwner, type Attention } from './attention.ts';
import { concernsOf, concernThreads } from './concerns.ts';
import {
  allWideBefore,
  approvalCounts,
  commentKey,
  discussionAtClosure,
  isFollowed,
  matchedAnswers,
  ownApproval,
  published,
  shownAt,
  type Following,
} from './following.ts';
import { authorThreadAfterApproval, newComments } from './new-comments.ts';
import { lastUnreadFeedback, unreadComments } from './points.ts';
import { reviewEvents } from './review-events.ts';

function confirmedApproval(review: ReviewRecord, head = review.head) {
  const { hostData, following } = review;
  if (hostData.discussionPending || !approvalCounts({ head, hostData })) return false;
  const counted = hostData.sentReviews.findLast(({ state }) => state === 'approved')!;
  if (
    hostData.confirmedApprovalId !== counted.id &&
    following.approvals.some(({ reviewId }) => reviewId === counted.id)
  )
    return false;
  const pending = following.approvedDiff;
  if (!pending?.unconfirmed) return true;
  if (counted.id === pending.reviewId) return false;
  const sent = following.approvals.find(({ reviewId }) => reviewId === pending.reviewId);
  return (
    !!sent &&
    !sent.known.includes(counted.id) &&
    counted.submittedAt > (sent.sentAt ?? sent.assessedAt)
  );
}

function submissionStatus(review: ReviewRecord, moment: Moment) {
  const pending = pendingSubmission(review);
  let wait = approvalWait(review, moment);
  if (wait === 'approved' && pending && pending !== 'approve') wait = 'author';
  const confirmed = wait === 'approved' && confirmedApproval(review);
  const comments =
    (confirmed || wait === 'decision') && !pending ? commentsForOwner(review, moment).length : 0;
  return { pending, wait, confirmed, comments };
}

export function approvalStatus(review: ReviewRecord, moment: ReviewMoment) {
  const status = submissionStatus(review, moment);
  const { pending, wait, confirmed, comments } = status;
  if (wait === 'ended' || wait === 'own') return wait;
  if (needsTargetCheck(review)) return 'verifying';
  if (pending === 'approve' || (wait === 'approved' && !confirmed)) return 'confirming';
  if (moment.prompt) return 'decision';
  if (review.pendingReview) return 'pending';
  if (wait === 'approved') {
    const turn = reviewTurn(review, moment, status);
    if (turn === 'agent' || turn === 'stopped') return turn;
    if (moment.writing || moment.unsent.suggestions) return 'unfinished';
    const calls = attentionOf(review, moment);
    if (calls.some(({ advice }) => advice?.outcome === 'review_again')) return 'review_again';
    if (calls.length > 0 || comments > 0) return 'decision';
    if (feedbackAfterApproval(review, moment)) return 'author';
  }
  return wait;
}

function reviewDecision(review: ReviewRecord, moment: Moment) {
  const status = submissionStatus(review, moment);
  const { assessment } = review.following;
  if (status.pending === 'approve' && assessment && assessment.outcome !== 'approve')
    status.pending = null;
  if (status.wait === 'approved' && !status.pending && feedbackAfterApproval(review, moment))
    status.wait = 'author';
  return status;
}

export function needsTargetCheck(review: ReviewRecord): boolean {
  const { headRefOid, openTarget } = review.hostData;
  return (
    (headRefOid !== undefined && headRefOid !== review.head) ||
    (openTarget !== undefined &&
      (openTarget.name !== review.baseRefName || openTarget.mergeBase !== review.base))
  );
}

/** Whose turn it is in the sidebar and the review phases. */
export function reviewTurn(
  review: ReviewRecord,
  moment: ReviewMoment,
  { wait, pending, confirmed, comments } = reviewDecision(review, moment),
): ReviewTurn | undefined {
  if (moment.prompt) return undefined;
  if (review.endedAt === null && needsTargetCheck(review)) return 'verifying';
  if (review.pendingReview) return undefined;
  if (wait === 'discussion') return wait;
  const followed = isFollowed(review);
  // An open concern or an earlier approval can hide a change that the agent still has to check.
  if (
    followed &&
    (wait === 'agent' ||
      wait === 'stopped' ||
      review.following.owedSince !== null ||
      reviewEvents(review.following.heard, review).length > 0)
  )
    return moment.agentRuns ? 'agent' : 'stopped';
  if (comments > 0 || moment.writing || pending === 'approve' || wait === 'own' || wait === null)
    return undefined;
  if (wait === 'approved') return confirmed ? 'approved' : undefined;
  return followed ? 'author' : undefined;
}

const firstReview = 'Review the pull request';
const waitForAuthor = 'Wait for the author';
const reviewChanges = 'Review changes';
const approval = 'Approve the pull request';
const earlierApproval = `Earlier review (${approval})`;
const reopened = 'Reopened pull request';
const waitForClosure = 'Wait for the pull request to close';
const skipped = new Map([
  [firstReview, 'Review skipped'],
  [waitForAuthor, 'Author wait skipped'],
  [reviewChanges, 'Follow-up review skipped'],
  [approval, 'Approval skipped'],
]);

const isEnd = (phase: Phase) =>
  phase.title === 'Pull request closed' || phase.title === 'Pull request merged';

/** An active editor or a draft that could go out in the next review counts as writing. */
export type ReviewMoment = Moment & {
  writing: 'editing' | 'draft' | null;
  handoff?: 'briefing' | 'submit' | 'restart';
  prompt?: 'question' | 'permission';
};

/** The sidebar and the phases use the same assessment and owner decisions. */
export function reviewProgress(
  review: ReviewRecord,
  moment: ReviewMoment,
  previous: Phase[],
  reported: Phase[] = [],
) {
  const decision = reviewDecision(review, moment);
  const turn = reviewTurn(review, moment, decision);
  const calls = attentionOf(review, moment);
  const steps = new Map<string, string>();
  const approvalLinks: PhaseLink[] = [];
  const automatic = previous.filter((phase) => phase.reviewPhase === 'automatic');
  for (const phase of [...automatic, ...reported]) {
    if (phase.title === approval) approvalLinks.push(...phaseLinks(phase));
    if (phase.stepId)
      steps.set(phase.title === waitForClosure ? 'Pull request closed' : phase.title, phase.stepId);
    const closure = phase.items?.find((item) => item.title === reopened)?.stepId;
    if (closure) steps.set('Pull request closed', closure);
    if (!isEnd(phase)) continue;
    for (const [title, label] of skipped) {
      const item = phase.items?.find((item) => item.title === label);
      if (item?.stepId) steps.set(title, item.stepId);
      if (item && title === approval) approvalLinks.push(...phaseLinks(item));
    }
  }
  const phases = reviewPhases(review, moment, decision, turn, calls, steps, automatic);
  const end = phases.find(isEnd);
  // Keep the links for reopening. A skipped approval cannot satisfy a project dependency.
  if (end) {
    for (const [title, label] of skipped) {
      const stepId = steps.get(title);
      const hasLinks = title === approval && !review.isOwn && approvalLinks.length > 0;
      if ((stepId || hasLinks) && !phases.some((phase) => phase.title === title)) {
        (end.items ??= []).push({
          title: label,
          ...(stepId && { stepId }),
          state: title === approval ? 'waiting' : 'done',
          ...(title === firstReview && { links: end.links }),
        });
      }
    }
  }
  for (const phase of phases) {
    phase.reviewPhase = 'automatic';
    const stepId = steps.get(phase.title);
    if (stepId) phase.stepId = stepId;
  }
  const active = phases.find(({ state }) => state === 'doing' || state === 'waiting');
  const closure = end?.stepId ?? steps.get('Pull request closed');
  if (closure) {
    const links = phases[0]!.links;
    if (end) {
      end.stepId ??= closure;
      end.links = links;
    } else if (active) {
      active.items = [{ title: reopened, state: active.state, stepId: closure, links }];
    } else {
      phases.push({
        title: waitForClosure,
        state: 'doing',
        stepId: closure,
        links,
        reviewPhase: 'automatic',
      });
    }
  }
  const skippedApproval = skipped.get(approval)!;
  let target =
    phases.find(({ title }) => title === approval) ??
    end?.items?.find(({ title }) => title === skippedApproval);
  const moveApproval = (entry: PhaseItem) => {
    if (
      review.isOwn ||
      !entry.stepId ||
      (entry.title !== approval && entry.title !== earlierApproval)
    )
      return false;
    if (!target && end) {
      target = { title: skippedApproval, state: 'waiting' };
      (end.items ??= []).push(target);
    }
    if (!target) return false;
    target.stepId ??= entry.stepId;
    if (entry.stepId === target.stepId) {
      approvalLinks.push(...phaseLinks(entry));
      delete entry.stepId;
      entry.state = 'done';
    } else entry.state = target.state;
    return true;
  };
  for (const old of previous) {
    if (old.reviewPhase === 'automatic') continue;
    if (
      old.state !== 'done' &&
      old.state !== 'waiting' &&
      !(old.note || old.items || old.stepId || old.links || old.pullRequest)
    )
      continue;
    const { reviewBeforeClose, ...rest } = old;
    const before = reviewBeforeClose?.state ?? old.state;
    const saved: Phase = { ...rest, state: 'done' };
    if (
      end &&
      (before !== 'done' || reviewBeforeClose || old.items?.some((item) => item.state !== 'done'))
    )
      saved.reviewBeforeClose = {
        state: before,
        items: old.items?.map((item, index) => reviewBeforeClose?.items[index] ?? item.state) ?? [],
      };
    if (isEnd(old) || skipped.has(old.title)) saved.title = `Earlier review (${old.title})`;
    const stepId = steps.get(saved.title);
    if (stepId) saved.stepId = stepId;
    const update = reported.find(({ title }) => title === saved.title);
    if ((before !== 'done' || old.reviewPhase === 'linked') && moveApproval(saved)) {
      if (saved.stepId) saved.reviewPhase = 'linked';
      else {
        delete saved.reviewPhase;
        if (saved.reviewBeforeClose) saved.reviewBeforeClose.state = 'done';
      }
      if (
        !saved.stepId &&
        !saved.note &&
        !saved.items?.length &&
        !saved.links &&
        !saved.pullRequest
      )
        continue;
    } else if (before === 'waiting' && !old.reviewPhase) {
      if (update?.state === 'done') {
        if (saved.reviewBeforeClose) saved.reviewBeforeClose.state = 'done';
      } else if (!end) saved.state = 'waiting';
    } else if (saved.stepId && (before !== 'done' || old.reviewPhase === 'linked')) {
      saved.reviewPhase = 'linked';
      saved.state = active?.state ?? 'done';
    }
    if (old.items) {
      const resume = new Map<number, PhaseState>();
      saved.items = old.items.map((item, index) => {
        const change = update?.items?.find(({ title }) => title === item.title);
        const state = reviewBeforeClose?.items[index] ?? item.state;
        const resolved = change?.state === 'done' && (item.state !== 'done' || state === 'waiting');
        if (resolved && saved.reviewBeforeClose) saved.reviewBeforeClose.items[index] = 'done';
        const unanswered =
          !end &&
          state === 'waiting' &&
          saved.reviewPhase !== 'linked' &&
          !item.stepId &&
          !change?.stepId;
        const kept: PhaseItem = {
          ...item,
          ...(change?.stepId && { stepId: change.stepId }),
          state: (active || unanswered) && !resolved ? state : 'done',
        };
        if ((state !== 'done' || item.followsApproval) && moveApproval(kept)) {
          if (kept.stepId) kept.followsApproval = true;
          else {
            delete kept.followsApproval;
            if (saved.reviewBeforeClose) saved.reviewBeforeClose.items[index] = 'done';
          }
        } else if (!active && !end && kept.stepId && state !== 'done' && !resolved) {
          resume.set(index, state);
        }
        return kept;
      });
      if (saved.items.some((item) => item.state === 'waiting')) saved.state = 'waiting';
      else if (saved.state === 'done') {
        if (saved.items.some((item) => item.state === 'doing')) saved.state = 'doing';
        else if (saved.items.some((item) => item.state === 'next')) saved.state = 'next';
      }
      if (resume.size)
        saved.reviewBeforeClose = {
          state: saved.state,
          items: saved.items.map((item, index) => resume.get(index) ?? item.state),
        };
    }
    phases.push(saved);
  }
  if (target && approvalLinks.length) {
    target.links = [...new Map(approvalLinks.map((link) => [JSON.stringify(link), link])).values()];
    const url = firstPullRequest(target.links);
    if (url) target.pullRequest = url;
  }
  return { turn, calls, phases };
}

function missingThreadFeedback(
  discussion: ReviewRecord,
  other: ReviewRecord | undefined,
  key: (comment: HostComment) => string,
) {
  const known = new Set(other?.hostThreads.flatMap(published).map(key));
  const missing = discussion.hostThreads.flatMap((thread) =>
    published(thread)
      .filter((entry) => !entry.author.bot && !known.has(key(entry)))
      .map((entry) => ({ id: thread.id, at: Math.max(shownAt(entry), entry.editedAt ?? 0) })),
  );
  if (!missing.length) return [];
  const blocking = new Set(blockingConcerns(discussion).map(({ id }) => id));
  return missing.filter(({ id }) => blocking.has(id));
}

function unreadAuthorThreads(previous: ReviewRecord, discussion: ReviewRecord, first: boolean) {
  const prior = new Map(previous.hostThreads.map((thread) => [thread.id, thread]));
  const edited = new Set<string>();
  const hostThreads = [];
  for (const thread of discussion.hostThreads) {
    const opening = thread.comments[0]!;
    const before = prior.get(thread.id)?.comments[0];
    prior.delete(thread.id);
    if (opening.author.login !== discussion.author) continue;
    if (before?.id === opening.id && before.body !== opening.body) edited.add(opening.id);
    if (first || !before || edited.has(opening.id) || commentKey(before) !== commentKey(opening))
      hostThreads.push(thread);
  }
  if (first) hostThreads.push(...prior.values());
  if (!hostThreads.length) return [];
  const seenComments = discussion.seenComments.filter((id) => !edited.has(id));
  const unread = newComments({ ...discussion, hostThreads, seenComments, endedAt: null });
  return unread.filter((comment) => comment.opensAuthorThread);
}

/** Keep the blockers at closure even if someone later settles a concern or deletes a reply. */
export function feedbackAtClosure(
  current: ReviewRecord,
  next: ReviewRecord,
  clearedReviews: PullRequestSnapshot['clearedReviews'] = [],
): Following['atClosure'] {
  const at = next.hostData.closedAt ?? next.endedAt;
  if (at === null) return;
  let { hostData } = next;
  if (clearedReviews.length) {
    const sent = new Map(hostData.sentReviews.map((review) => [review.id, review]));
    const reviews = [...hostData.reviews];
    for (const review of clearedReviews) {
      if (sent.has(review.id)) continue;
      if (review.author.login === hostData.viewer) sent.set(review.id, review);
      else reviews.push(review);
    }
    hostData = {
      ...hostData,
      reviews,
      sentReviews: [...sent.values()].sort((a, b) => a.submittedAt - b.submittedAt),
    };
  }
  const first = current.following.atClosure?.at !== at;
  if (first && !next.isOwn && current.hostData.comments !== hostData.comments) {
    const listed = new Set(hostData.comments.map(({ id }) => id));
    const missing = current.hostData.comments.filter(({ id }) => !listed.has(id));
    if (missing.length) hostData = { ...hostData, comments: [...hostData.comments, ...missing] };
  }
  const discussion = discussionAtClosure({ ...next, hostData }, current);
  let saved = discussion.following.atClosure;
  if (next.isOwn) return saved;
  const previous = first
    ? discussionAtClosure({ ...current, endedAt: next.endedAt, hostData: discussion.hostData })
    : discussionAtClosure(current);
  // GitHub gives no deletion time. A later poll can also be the first to list the approval.
  const deleted =
    first && current.hostThreads !== next.hostThreads
      ? missingThreadFeedback(previous, discussion, ({ id }) => id)
      : [];
  const received =
    first || current.hostThreads !== next.hostThreads
      ? missingThreadFeedback(discussion, first ? undefined : previous, commentKey)
      : [];
  const unreadAt = Math.max(
    lastUnreadFeedback(discussion),
    ...deleted.map(({ at }) => at),
    ...received.map(({ at }) => at),
  );
  if (unreadAt > (saved?.unreadAt ?? 0)) saved = { at, originals: {}, ...saved, unreadAt };
  const openings = unreadAuthorThreads(previous, discussion, first);
  if (openings.length) {
    const threads = { ...saved?.unreadAuthorThreads };
    for (const opening of openings) threads[opening.key] = opening.at;
    saved = { at, originals: {}, ...saved, unreadAuthorThreads: threads };
  }
  const latest = discussion.hostData.sentReviews.findLast(({ state }) => state === 'approved');
  if (latest && saved?.concerns?.approvalId !== latest.id) {
    const blocking = new Set(blockingConcerns(discussion).map(({ id }) => id));
    for (const { id } of deleted) blocking.add(id);
    saved = {
      at,
      originals: {},
      ...saved,
      concerns: { approvalId: latest.id, blocking: [...blocking] },
    };
  } else if (latest && saved?.concerns && received.length) {
    const blocking = new Set(saved.concerns.blocking);
    for (const { id } of received) blocking.add(id);
    if (blocking.size !== saved.concerns.blocking.length)
      saved = { ...saved, concerns: { approvalId: latest.id, blocking: [...blocking] } };
  }
  return saved;
}

/** Whether feedback still needs a response despite the approval on the host. */
function feedbackAfterApproval(review: ReviewRecord, moment: Moment): boolean {
  const { assessment } = review.following;
  const latest = review.hostData.sentReviews.findLast(({ state }) => state === 'approved');
  if (latest) {
    const { sentReviews } = review.hostData;
    const unread = unreadComments(review);
    if (lastUnreadFeedback(review, unread) >= latest.submittedAt) return true;
    const later = sentReviews.slice(sentReviews.indexOf(latest) + 1);
    if (unread.some(({ id, kind }) => kind === 'review' && later.some((sent) => sent.id === id)))
      return true;
  }
  if (
    latest &&
    assessment &&
    assessment.outcome !== 'approve' &&
    assessment.at > latest.submittedAt
  ) {
    if (!assessment.blockingConcerns?.length) return true;
  }
  const saved = review.following.atClosure;
  if (
    saved?.at === (review.hostData.closedAt ?? review.endedAt) &&
    saved?.concerns &&
    saved.concerns.approvalId === latest?.id
  )
    return saved.concerns.blocking.length > 0;
  return blockingConcerns(review, moment).length > 0;
}

function blockingConcerns(review: ReviewRecord, moment?: Moment) {
  const open = concernsOf(review, moment).filter(({ group }) => group !== 'settled');
  const approval = ownApproval(review);
  if (!approval) return open;
  const { assessment } = review.following;
  const latest = review.hostData.sentReviews.findLast(({ state }) => state === 'approved')!;
  const outstanding =
    assessment && assessment.outcome !== 'approve' && assessment.at > latest.submittedAt
      ? assessment.blockingConcerns
      : undefined;
  const later = review.hostData.sentReviews.slice(
    review.hostData.sentReviews.indexOf(approval) + 1,
  );
  const at = approval.submittedAt;
  // A suggestion in the approving review can stay open without holding up approval.
  return open.filter(({ id, kind }) => {
    if (outstanding?.includes(id)) return true;
    if ((review.concernMarks[id]?.at ?? 0) >= at) return true;
    if (kind === 'point') {
      const point = review.following.points.find((point) => point.id === id)!;
      const answers = point.since.flatMap((match) => (match.kind === 'comment' ? [match.id] : []));
      return (
        point.commentId !== approval.id ||
        (point.changedAt ?? 0) >= at ||
        !allWideBefore(answers, review, at)
      );
    }
    const thread = review.hostThreads.find((thread) => thread.id === id)!;
    if (later.some((sent) => sent.id === thread.reviewId)) return true;
    if (!allWideBefore(matchedAnswers(review, thread), review, at)) return true;
    return published(thread).some((comment, index) => {
      if (comment.author.bot) return false;
      const reviewId = comment.reviewId ?? (index === 0 ? thread.reviewId : null);
      const posted = shownAt(comment);
      return (
        posted > at || (comment.editedAt ?? 0) >= at || (posted === at && reviewId !== approval.id)
      );
    });
  });
}

function approvedAtClosure(review: ReviewRecord, moment: Moment): boolean {
  const { hostData, following } = review;
  const { baseAtClosure } = hostData;
  const { head = hostData.headRefOid } = baseAtClosure ?? {};
  if (!head || !baseAtClosure?.mergeBase) return false;
  if (review.isOwn || following.submitted || !confirmedApproval(review, head)) return false;
  const closedAt = hostData.closedAt ?? review.endedAt;
  if (closedAt === null) return false;
  const missingOriginal = (comment: HostComment) =>
    !comment.author.bot && !comment.pending && (comment.editedAt ?? 0) > closedAt;
  if (
    hostData.comments.some(
      (comment) =>
        (comment.author.login === review.author || comment.author.login === hostData.viewer) &&
        missingOriginal(comment),
    ) ||
    concernThreads(review).some((thread) => thread.comments.some(missingOriginal))
  )
    return false;
  const { assessment, approvedDiff } = following;
  const { mergeBase: base, name: branch } = baseAtClosure;
  const approved = hostData.sentReviews.findLast(({ state }) => state === 'approved')!;
  const saved = following.atClosure;
  if (saved?.at === closedAt) {
    if (saved.unknownReview || (saved.unreadAt ?? 0) >= approved.submittedAt) return false;
    for (const [key, at] of Object.entries(saved.unreadAuthorThreads ?? {}))
      if (authorThreadAfterApproval(key, at, approved, following)) return false;
  }
  const checked =
    (assessment?.head === head &&
      assessment.base === base &&
      assessment.baseRefName === branch &&
      assessment.outcome === 'approve') ||
    (approvedDiff?.head === head &&
      approvedDiff.reviewId === approved.id &&
      approvedDiff.base === base &&
      approvedDiff.baseRefName === branch);
  return checked && !feedbackAfterApproval(review, moment);
}

/** Each round reuses the same phases. Only a decision or action of the owner uses "waiting". */
function reviewPhases(
  review: ReviewRecord,
  moment: ReviewMoment,
  { wait, pending, confirmed, comments }: ReturnType<typeof reviewDecision>,
  turn: ReviewTurn | undefined,
  calls: Attention[],
  steps: Map<string, string>,
  previous: Phase[],
): Phase[] {
  const { url, number, following, state } = review;
  const closed = state === 'merged' || state === 'closed';
  const discussion = closed ? discussionAtClosure(review) : review;
  const { hostData } = discussion;
  const first: Phase = {
    title: firstReview,
    state: 'done',
    links: [{ kind: 'pr', url, number }],
    pullRequest: url,
  };
  const author: Phase = { title: waitForAuthor, state: 'next' };
  const changes: Phase = { title: reviewChanges, state: 'next' };
  const approve: Phase = { title: approval, state: 'next' };
  const feedback =
    pending === 'request_changes' ||
    pending === 'comment' ||
    hostData.sentReviews.some((sent) => sent.state !== 'approved');
  const showFollowUp =
    feedback ||
    steps.has(author.title) ||
    steps.has(changes.title) ||
    previous.some(
      ({ title, state }) =>
        (title === waitForAuthor || title === reviewChanges) && state !== 'next',
    );
  const reviewed =
    ((following.permission === 'autoreview' || following.permission === 'without_review') &&
      previous.some(({ title, state }) => title === firstReview && state === 'done')) ||
    (review.isOwn && following.assessment?.outcome === 'approve') ||
    (following.assessment?.outcome === 'wait' && !moment.sendsRound && !moment.round) ||
    review.reviewedHead !== null ||
    hostData.sentReviews.length > 0 ||
    following.rounds.some(({ reviewId }) => reviewId !== null);
  if (closed) {
    const end: Phase = { title: `Pull request ${state}`, state: 'done' };
    if (!reviewed) return [{ ...end, links: first.links, pullRequest: url }];
    const history = [first];
    if (showFollowUp) {
      if (!review.isOwn) history.push({ ...author, state: 'done' });
      history.push({ ...changes, state: 'done' });
    }
    if (approvedAtClosure(discussion, moment)) history.push({ ...approve, state: 'done' });
    return [...history, end];
  }
  const actions = review.isOwn
    ? calls.filter(({ advice }) => advice?.outcome !== 'approve')
    : calls;
  const advice = actions.find((call) => call.advice)?.advice;
  const checking =
    moment.prompt !== undefined ||
    hostData.discussionPending ||
    turn === 'verifying' ||
    turn === 'agent' ||
    turn === 'stopped' ||
    moment.sendsRound ||
    (moment.agentRuns && review.suggestions?.state === 'asked');
  const unread = comments > 0 && !checking;
  const needsOwner = actions.length > 0 || moment.unsent.suggestions > 0 || unread;
  const phases = [first, author, changes, approve];
  const { writing } = moment;
  const ready = !needsOwner && (wait === 'approved' || wait === null);
  const approving = pending
    ? pending === 'approve' && !needsOwner
    : ready || advice?.outcome === 'approve';
  if (!review.isOwn && !checking && !review.pendingReview && !writing && approving) {
    if (pending === 'approve') approve.state = 'doing';
    else if (wait === 'approved') approve.state = confirmed ? 'done' : 'doing';
    else approve.state = wait === null ? 'doing' : 'waiting';
    if (wait === 'failed') approve.note = 'Approval failed.';
    if (!showFollowUp) return [first, approve];
    author.state = 'done';
    changes.state = 'done';
    return phases;
  }
  const manual =
    wait === 'review' &&
    following.permission !== null &&
    !review.reviewedHead &&
    hostData.sentReviews.length === 0;
  const current = reviewed && !manual ? changes : first;
  if (current === changes) author.state = 'done';
  const handoff = !reviewed && !checking && !writing && moment.handoff;
  if (moment.prompt) {
    current.state = 'waiting';
    current.note =
      moment.prompt === 'permission'
        ? 'Respond to the agent’s permission request.'
        : 'Answer the agent’s question.';
  } else if (turn === 'verifying') {
    current.state = 'doing';
    current.note = 'Waiting to verify the pull request target.';
  } else if (review.pendingReview) {
    current.state = 'waiting';
    current.note = 'Submit or discard your pending review on GitHub.';
  } else if (turn === 'discussion') {
    current.state = 'doing';
    current.note = 'Waiting for the latest discussion from GitHub.';
  } else if (writing === 'draft' && !checking) {
    current.state = 'waiting';
    current.note = 'Submit or discard your draft in Changes.';
  } else if (needsOwner || turn === 'stopped' || handoff || (manual && !checking && !writing)) {
    current.state = 'waiting';
    if (advice) current.note = ADVICE_TEXT[advice.outcome];
    else if (turn === 'stopped') current.note = 'Restart the agent to check the changes.';
    else if (unread)
      current.note =
        comments === 1 ? 'Read the new comment in Reviews.' : 'Read the new comments in Reviews.';
    else if (handoff === 'restart') current.note = 'Restart the agent to review the pull request.';
    else if (handoff === 'briefing') current.note = 'Ask the agent to finish the review briefing.';
    else if (manual || handoff === 'submit')
      current.note = review.isOwn
        ? 'Finish your self-review in Changes.'
        : 'Submit your review first.';
    else current.note = 'Your decision is needed.';
  } else if (checking || writing || (review.isOwn && pending === 'comment')) {
    current.state = 'doing';
  } else if (!reviewed && !(wait === 'draft' && following.assessment?.outcome === 'approve')) {
    first.state = 'doing';
  } else if (review.isOwn) {
    const { assessment } = following;
    if (assessment && assessment.outcome !== 'approve') {
      changes.state = 'waiting';
      changes.note = assessment.reason;
    } else if (concernsOf(review, moment).some(({ group }) => group !== 'settled')) {
      changes.state = 'waiting';
      changes.note = 'Address the open review feedback.';
    } else changes.state = 'done';
  } else {
    author.state = 'doing';
    if (wait === 'draft') author.note = 'The pull request is still a draft.';
  }
  if (review.isOwn) return reviewed ? [first, changes] : [first];
  return phases;
}
