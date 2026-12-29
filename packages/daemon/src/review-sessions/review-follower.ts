import {
  reviewFollowMessage,
  reviewNewHeadMessage,
  RpcError,
  type Config,
  type ConcernFix,
  type FollowedConcern,
  type HostReviewThread,
  type ReviewOutcome,
  type SessionAlert,
} from '@sessionhub/protocol';
import type { Notifier } from '../notifier.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { ReviewRecord, Store } from '../store/store.ts';
import { adviceOf, attentionAlert, attentionOf, commentsForOwner } from './attention.ts';
import { concernsOf, concernThreads } from './concerns.ts';
import {
  ASSESS_MS,
  byOthers,
  commentKey,
  isFollowed,
  isOvertaken,
  keyedComment,
  NO_ANSWER,
  published,
  sameState,
  stateOfThread,
  type ConcernAssessment,
  type Following,
  type Heard,
} from './following.ts';
import { commentAlert, newComments } from './new-comments.ts';
import { pinnedDiffChanges, reviewedBaseOf } from './pinned-diff.ts';
import { heardAtReview, heardOf, reviewEvents, type FollowEvent } from './review-events.ts';
import { pullRequestOf, type ReviewSessionService } from './review-session-service.ts';

/** How long no other push must arrive before the agent hears of one. */
const PUSH_QUIET_MS = 5 * 60_000;

const NEW_HEAD_PURPOSE = 'a new commit on the pull request';
const FOLLOW_PURPOSE = 'a change of the pull request after your review';

/** What assess_review takes. */
export interface AssessmentInput {
  message: number;
  head: string;
  base_branch: string;
  base: string;
  concerns: Array<{
    id: string;
    decision: ConcernAssessment['decision'];
    note: string;
    author_asks: boolean;
    fix?:
      | {
          commit?: string | undefined;
          path?: string | undefined;
          from_line?: number | undefined;
          line?: number | undefined;
        }
      | undefined;
    suggested_reply?: string | undefined;
  }>;
  outcome: ReviewOutcome;
  reason: string;
  author_asks: boolean;
  author_done: boolean;
}

export interface ReviewFollowerDeps {
  store: Store;
  sessions: SessionService;
  notifier: Notifier;
  reviews: ReviewSessionService;
  config: () => Config;
  /** Hands an alert to the connected apps. */
  alert: (alert: SessionAlert) => void;
}

/**
 * Follows a pull request after the owner's review: it tells the agent what changed, takes its
 * assessment, and notifies the owner when they must act.
 */
export class ReviewFollower {
  private readonly deps: ReviewFollowerDeps;
  /** The review sessions that a message is on its way to. */
  private readonly telling = new Set<string>();
  /** The concerns and the advice of each review as the apps last heard of them. */
  private readonly shown = new Map<string, string>();

  constructor(deps: ReviewFollowerDeps) {
    this.deps = deps;
  }

  /**
   * Tells the agent of the session `sessionId` what changed since the last message. Before the
   * owner's first review, that is only a new head. When the agent does not take the message, a
   * later call tries again. Resolves when the message is out, which can take long.
   */
  async tell(sessionId: string): Promise<void> {
    const { sessions } = this.deps;
    if (!this.openReview(sessionId)) return;
    await sessions.refreshAgents();
    // Two reads of one pull request can end at the same time.
    if (this.telling.has(sessionId)) return;
    this.telling.add(sessionId);
    try {
      const review = await this.withDueEvents(sessionId);
      if (!review) return;
      const purpose = isFollowed(review) ? FOLLOW_PURPOSE : NEW_HEAD_PURPOSE;
      if (!sessions.takesMessage(sessionId, purpose)) return;
      const message = await this.message(review);
      const { head, base, baseRefName } = review;
      await sessions.deliverToAgent(sessionId, message, {
        label: { from: 'sessionhub', purpose },
        ready: () => {
          const now = this.openReview(sessionId);
          return (
            now?.head === head &&
            now.base === base &&
            now.baseRefName === baseRefName &&
            (!isFollowed(review) || now.coveredReview === review.coveredReview)
          );
        },
        // The agent can answer before the delivery ends.
        onSubmitted: () => this.told(review),
      });
    } finally {
      this.telling.delete(sessionId);
    }
  }

  /** Stores that the agent got the message about `review`. */
  private told(review: ReviewRecord): void {
    const { store, notifier } = this.deps;
    const { sessionId, head } = review;
    const now = store.review(sessionId);
    if (!now) return;
    store.updateReview(sessionId, {
      notifiedHead: head,
      ...(isFollowed(review)
        ? {
            following: {
              ...now.following,
              heard: heardOf(review),
              askedAt: now.coveredReview === review.coveredReview ? Date.now() : null,
              message: review.following.message + 1,
            },
          }
        : {}),
    });
    notifier.changed('reviews', sessionId);
  }

  private openReview(sessionId: string): ReviewRecord | null {
    const review = this.deps.store.review(sessionId);
    if (!review || review.state === 'merged' || review.state === 'closed') return null;
    return this.deps.store.getSession(sessionId)?.state === 'archived' ? null : review;
  }

  /** The review when a message about it is due now, or null. */
  private async withDueEvents(sessionId: string): Promise<ReviewRecord | null> {
    const review = this.openReview(sessionId);
    if (!review) return null;
    if (!isFollowed(review)) return review.notifiedHead === review.head ? null : review;
    const { following } = review;
    const events = reviewEvents(following.heard, review);
    const now = Date.now();
    if (events.length === 0) {
      const { heard, owedSince } = following;
      const now = heardOf(review);
      if (heard === null) this.update(sessionId, { heard: now });
      // Such as a push that the author took back before the message went out.
      else if (owedSince !== null && following.askedAt === null)
        this.update(sessionId, { owedSince: null });
      // The owner resolved or reopened a thread, so the opposite is news again.
      else if (owedSince === null && JSON.stringify(heard.threads) !== JSON.stringify(now.threads))
        this.update(sessionId, { heard: { ...heard, threads: now.threads } });
      return null;
    }
    // The events of the time that the agent works on an answer go out together after it.
    if (following.askedAt !== null && now - following.askedAt < ASSESS_MS) return null;
    if (following.owedSince === null) this.update(sessionId, { owedSince: now, askedAt: null });
    const onlyPush = events.every(({ kind }) => ['first', 'review', 'head'].includes(kind));
    if (onlyPush && now - following.headAt < PUSH_QUIET_MS) {
      const changed = following.heard
        ? await changesSince(following.heard, review)
        : await changesSinceReview(review);
      if (changed?.size !== 0) return null;
    }
    return this.openReview(sessionId);
  }

  private update(sessionId: string, patch: Partial<Following>): void {
    const { store, notifier } = this.deps;
    const review = store.review(sessionId);
    if (!review) return;
    store.updateReview(sessionId, { following: { ...review.following, ...patch } });
    notifier.changed('reviews', sessionId);
  }

  private async message(review: ReviewRecord): Promise<string> {
    const { notifiedHead, head, base, following } = review;
    const pullRequest = pullRequestOf(review);
    if (!isFollowed(review)) return reviewNewHeadMessage(pullRequest, notifiedHead, head);
    const changed = await changesSinceReview(review);
    const events = reviewEvents(following.heard, review);
    const fresh = new Set(events.flatMap((event) => (event.kind === 'comment' ? event.id : [])));
    return reviewFollowMessage(
      {
        message: following.message + 1,
        pullRequest,
        events: events.map((event) => eventLine(event, review)),
        head,
        base,
        newHead: head !== notifiedHead,
        sameChanges: changed?.size === 0,
        concerns: openConcerns(review).map((thread) => followed(thread, review)),
        comments: [...review.hostData.comments, ...review.hostData.reviews]
          .filter(({ id }) => fresh.has(id))
          .map(({ author, body }) => ({ author: author.login, body })),
      },
      this.deps.config().reviews.follow.instructions,
    );
  }

  /**
   * Stores the assessment `input` of the agent, and answers the agent. Refuses with `outdated`
   * one that misses the last message or review, or is not about the pinned commits and base
   * branch. Refuses with `invalid` one that skips or approves over an open concern.
   */
  assess(sessionId: string, input: AssessmentInput): Promise<string> {
    const { store, notifier, reviews } = this.deps;
    return reviews.inTurn(sessionId, async () => {
      const review = store.review(sessionId);
      if (!review) throw new RpcError('This tool works only in a review session.', 'invalid');
      if (review.reviewedHead === null)
        throw new RpcError('The owner did not submit a review yet.', 'invalid');
      if (review.endedAt !== null)
        throw new RpcError(
          `The pull request is ${review.state}, so nothing is left to do.`,
          'invalid',
        );
      const { head, base, baseRefName, following, hostData } = review;
      if (isOvertaken(following.heard, review)) {
        // The next message is due only while something waits for an assessment.
        if (following.owedSince === null) this.update(sessionId, { owedSince: Date.now() });
        throw new RpcError(
          `The owner submitted another review after the last message, so this assessment misses it. End your turn: another message follows.`,
          'outdated',
        );
      }
      if (input.message !== following.message)
        throw new RpcError(
          `Message ${input.message} is not the last one, so this assessment misses what happened since. Assess what message ${following.message} lists, and call assess_review with message ${following.message}. If you did not get it yet, end your turn: it follows.`,
          'outdated',
        );
      if (input.head !== head || input.base !== base || input.base_branch !== baseRefName)
        throw new RpcError(
          `The pull request changed: its head is ${head}, its base branch is ${baseRefName} and the merge base is ${base}. Run git checkout --detach ${head}, assess the new state, and call assess_review again.`,
          'outdated',
        );
      const open = openConcerns(review);
      const decisions = new Map(input.concerns.map((each) => [each.id, each]));
      const all = new Map(concernThreads(review).map((thread) => [thread.id, thread]));
      const unknown = [...decisions.keys()].filter((id) => !all.has(id));
      if (unknown.length > 0)
        throw new RpcError(
          `The owner has no concern ${unknown.join(', ')}. The open ones are: ${open.map(({ id }) => id).join(', ') || 'none'}.`,
          'invalid',
        );
      const heard = following.heard ?? heardAtReview(review);
      const viewer = hostData.viewer!;
      // The next message tells the agent of a concern that changed since this one.
      const missing = open.filter((thread) => {
        const told = heard.threads[thread.id] ?? NO_ANSWER;
        return !decisions.has(thread.id) && sameState(told, stateOfThread(thread, viewer));
      });
      if (missing.length > 0)
        throw new RpcError(
          `Give a decision for each open concern. These have none: ${missing.map((thread) => `${thread.id} (${placeOf(thread)})`).join(', ')}.`,
          'invalid',
        );
      const decided = open.filter(({ id }) => decisions.has(id));
      const unsettled = decided.filter(({ id }) => decisions.get(id)!.decision !== 'settled');
      if (input.outcome === 'approve' && unsettled.length > 0)
        throw new RpcError(
          `The outcome cannot be "approve" while a concern is not settled: ${unsettled.map(({ id }) => id).join(', ')}.`,
          'invalid',
        );
      const at = Date.now();
      const concerns = { ...following.concerns };
      for (const thread of decided) {
        const { decision, note, author_asks, fix, suggested_reply } = decisions.get(thread.id)!;
        concerns[thread.id] = {
          decision,
          note,
          authorAsks: author_asks,
          ...(fix ? { fix: concernFix(fix) } : {}),
          ...(suggested_reply ? { suggestedReply: suggested_reply } : {}),
          // The agent did not see what anyone wrote after the message.
          ...(heard.threads[thread.id] ?? NO_ANSWER),
          own: heard.own[thread.id] ?? null,
          code: following.code,
          at,
        };
      }
      const known = [
        ...heard.comments,
        ...Object.values(heard.threads).flatMap(({ replies }) => replies),
      ];
      const next: Following = {
        ...following,
        heard: { ...heard, head, base, baseRefName },
        owedSince: null,
        askedAt: null,
        concerns,
        assessment: {
          head,
          base,
          baseRefName,
          outcome: input.outcome,
          reason: input.reason,
          authorAsks: input.author_asks,
          authorDone: input.author_done,
          asked: input.concerns
            .filter(({ decision }) => decision === 'ask_owner')
            .map(({ id }) => id),
          comments: heard.comments,
          ownReplies: heard.ownReplies,
          at,
        },
        handled: [...new Set([...following.handled, ...known])],
      };
      if (reviewEvents(next.heard, { ...review, following: next }).length > 0) next.owedSince = at;
      const assessed = new Set(known.map(keyedComment));
      store.updateReview(sessionId, {
        following: next,
        notifiedHead: head,
        // An edit after the assessment is news for the owner again.
        notifiedComments: review.notifiedComments.filter((id) => !assessed.has(id)),
      });
      notifier.changed('reviews', sessionId);
      this.announce(sessionId);
      return next.owedSince === null
        ? 'Recorded the assessment.'
        : 'Recorded the assessment. Something new happened on the pull request since the message: another message follows.';
    });
  }

  /**
   * Notifies the owner of what needs them and what no notification covered yet: the concerns and
   * the advice of the agent, and the comments that the agent did not assess in time. While
   * notifications are off, it only records them, so none arrives late.
   */
  announce(sessionId: string): void {
    const { store, sessions } = this.deps;
    const review = store.review(sessionId);
    if (!review || store.getSession(sessionId)?.state === 'archived') return;
    const now = Date.now();
    const agentRuns = sessions.agentRunning(sessionId);
    const { following } = review;
    const covered = new Set(review.notifiedComments);
    const forOwner = new Set(commentsForOwner(review, { agentRuns, now }).map(({ id }) => id));
    const held: Record<string, number> = {};
    const due = [];
    for (const comment of newComments(review)) {
      const { id, notifies } = comment;
      const key = commentKey(comment);
      if (!notifies || covered.has(id)) continue;
      if (forOwner.has(id)) due.push(comment);
      else if (!following.handled.includes(key)) held[key] = following.held[key] ?? now;
    }
    const calls = attentionOf(review, { agentRuns, now });
    const newCalls = calls.filter(({ key }) => !following.notified.includes(key));
    const changed =
      due.length > 0 ||
      newCalls.length > 0 ||
      JSON.stringify(held) !== JSON.stringify(following.held);
    if (changed)
      store.updateReview(sessionId, {
        ...(due.length > 0
          ? { notifiedComments: [...review.notifiedComments, ...due.map(({ id }) => id)] }
          : {}),
        following: {
          ...following,
          held,
          notified: [...following.notified, ...newCalls.map(({ key }) => key)],
        },
      });
    const alerts = [attentionAlert(review, newCalls), commentAlert(review, due)];
    if (this.deps.config().reviews.notifications.enabled)
      for (const alert of alerts) if (alert) this.deps.alert(alert);
    this.showTime(review, agentRuns, now);
  }

  /** Tells the apps when only the time changed what they show, such as the end of a wait. */
  private showTime(review: ReviewRecord, agentRuns: boolean, now: number): void {
    const shows = JSON.stringify([
      concernsOf(review, { agentRuns, now }).map(({ id, group, checking }) => [
        id,
        group,
        checking,
      ]),
      adviceOf(review, now)?.at,
    ]);
    const before = this.shown.get(review.sessionId);
    this.shown.set(review.sessionId, shows);
    if (before !== undefined && before !== shows)
      this.deps.notifier.changed('reviews', review.sessionId);
  }
}

/** The files that the pull request changes in another way than at `then`, or null without an answer. */
const changesSince = (then: Pick<Heard, 'base' | 'head'>, review: ReviewRecord) =>
  pinnedDiffChanges(review.mainCheckout, then, review).catch(() => null);

/** `changesSince` the owner's last review. */
async function changesSinceReview(review: ReviewRecord) {
  const base = await reviewedBaseOf(review);
  return base === null ? null : changesSince({ base, head: review.reviewedHead! }, review);
}

const concernFix = ({
  commit,
  path,
  from_line: fromLine,
  line,
}: NonNullable<AssessmentInput['concerns'][number]['fix']>): ConcernFix => ({
  ...(commit ? { commit } : {}),
  ...(path ? { path } : {}),
  ...(fromLine ? { fromLine } : {}),
  ...(line ? { line } : {}),
});

/** The concerns that an assessment needs a decision for: each one that is not settled for sure. */
function openConcerns(review: ReviewRecord): HostReviewThread[] {
  const { following } = review;
  // A concern that the agent settled is open again after a change, also when nothing is owed yet.
  const now = following.owedSince ?? following.askedAt ?? Date.now();
  const owed = { ...review, following: { ...following, owedSince: now, askedAt: null } };
  const open = new Set(
    concernsOf(owed, { agentRuns: true, now })
      .filter(
        ({ group, checking, settledBy }) =>
          settledBy !== 'you' && (group !== 'settled' || checking),
      )
      .map(({ id }) => id),
  );
  return concernThreads(review).filter(({ id }) => open.has(id));
}

const placeOf = ({ path, line, originalLine }: HostReviewThread) => {
  const at = line ?? originalLine ?? null;
  return at === null ? path : `${path}:${at}`;
};

/** The concern in `thread` for the message: its first comment, and what came after it. */
function followed(thread: HostReviewThread, review: ReviewRecord): FollowedConcern {
  const comments = published(thread).filter(({ author }) => !author.bot);
  const { resolved, resolvedBy } = thread;
  return {
    id: thread.id,
    place: placeOf(thread),
    state: resolved ? `resolved${resolvedBy ? ` by ${resolvedBy}` : ''}` : 'not resolved',
    earlier: review.following.concerns[thread.id]?.decision.replace('_', ' ') ?? null,
    comments: comments.map(({ author, body }) => ({
      author:
        author.login === review.hostData.viewer ? `${author.login} (the owner)` : author.login,
      body,
    })),
  };
}

/** One line about `event` for the agent. */
function eventLine(event: FollowEvent, review: ReviewRecord): string {
  const { hostThreads, hostData, author, reviewedHead } = review;
  switch (event.kind) {
    case 'first':
      return `This is the first message about it. The owner reviewed the commit ${reviewedHead}.`;
    case 'review':
      return 'The owner submitted another review.';
    case 'head':
      return `New commits arrived: the head moved from ${event.from} to ${event.to}.`;
    case 'base':
      return event.from === event.to
        ? `The history of the base branch ${event.to} changed.`
        : `The base branch changed from ${event.from} to ${event.to}.`;
    case 'comment':
      return `${author} commented on the whole pull request.`;
    case 'dismissed':
      return 'The review of the owner was dismissed, so it does not count any more.';
    case 'request':
      return `${event.by ?? 'Someone'} asked the owner for a review.`;
    default: {
      const thread = hostThreads.find(({ id }) => id === event.threadId)!;
      if (event.kind === 'rewritten')
        return `The owner rewrote their comment in the thread ${thread.id} on ${placeOf(thread)}. Your decision was about the earlier text.`;
      const last = byOthers(thread, hostData.viewer!).at(-1);
      const who =
        event.kind === 'resolved'
          ? thread.resolvedBy
          : event.kind === 'reopened'
            ? null
            : last?.author.login;
      return `${who ?? 'Someone'} ${event.kind} ${event.kind === 'answered' ? 'in ' : ''}the thread ${thread.id} on ${placeOf(thread)}.`;
    }
  }
}
