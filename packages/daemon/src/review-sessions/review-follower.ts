import {
  autoreviewLabel,
  DEFAULT_AUTOREVIEW_INSTRUCTIONS,
  DEFAULT_OWN_AUTOREVIEW_INSTRUCTIONS,
  reviewFollowMessage,
  reviewNewHeadMessage,
  RpcError,
  type Config,
  type CommentToRead,
  type ConcernFix,
  type ReviewOutcome,
  type SessionAlert,
} from '@sessionhub/protocol';
import type { Notifier } from '../notifier.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { ReviewRecord, Store } from '../store/store.ts';
import type { Moment } from './approval.ts';
import {
  checkAnswers,
  fixSubjects,
  matchesOf,
  readComments,
  type FindingInput,
} from './assessed-points.ts';
import {
  adviceOf,
  approvedAlert,
  attentionAlert,
  attentionOf,
  commentsForOwner,
  problemAlert,
  requestCall,
} from './attention.ts';
import { answeredConcerns, concernsOf, concernThreads, isChangedSince } from './concerns.ts';
import {
  ASSESS_MS,
  authorComments,
  byOthers,
  commentKey,
  isAutoreview,
  isFollowed,
  isOvertaken,
  keyedComment,
  laterAnswers,
  NO_ANSWER,
  NO_ROUND,
  openRequest,
  ownApproval,
  progressAtOf,
  resolvedByReviewer,
  sameState,
  saysReady,
  WIDE,
  type Following,
  type Heard,
  type Point,
  type ThreadState,
} from './following.ts';
import { allConcerns, followed, namesOf, placeOf, type OpenConcern } from './followed-concerns.ts';
import { commentAlert, newComments } from './new-comments.ts';
import { pinnedDiffChanges, reviewedBaseOf } from './pinned-diff.ts';
import { pointsOf, unreadComments, type OwnerComment } from './points.ts';
import { untouched } from './reminder.ts';
import { atPins, isEmptyRound, isReplyLimit, type UnsentRound } from './rounds.ts';
import {
  externalComments,
  heardAtReview,
  heardOf,
  reviewEvents,
  withSettledReplies,
  type FollowEvent,
} from './review-events.ts';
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
  concerns: Array<FindingInput & { id: string; note: string }>;
  comments: Array<{ id: string; points: Array<FindingInput & { text: string; quote: string }> }>;
  outcome: ReviewOutcome;
  reason: string;
  concerns_only?: boolean;
  author_asks: boolean;
  author_done: boolean;
  /** The ids of the concerns and of the comments that the owner answered in the chat. */
  owner_answered?: string[];
  /** The answers of an agent that runs the review to comments of the author outside the concerns. */
  replies?: Array<{ comment_id: string; body: string }>;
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
    deps.notifier.on('changed', ({ topic, sessionId }) => {
      // The agent can stop and restart between two polls that both see it running.
      if (topic === 'terminals' && sessionId) this.shown.delete(sessionId);
    });
  }

  /**
   * Tells the agent of the session `sessionId` what changed since the last message. Before the
   * owner's first review, that is only a new head, unless they allow an approval without it.
   * When the agent does not take the message, a later call tries again. Resolves when the message
   * is out, which can take long.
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
      const unsent = this.deps.reviews.unsentRound(review);
      const message = await this.message(review, unsent);
      const { head, base, baseRefName } = review;
      await sessions.deliverToAgent(sessionId, message, {
        label: { from: 'sessionhub', purpose },
        ready: () => {
          const now = this.openReview(sessionId);
          return (
            now?.head === head &&
            now.base === base &&
            now.baseRefName === baseRefName &&
            isAutoreview(now.following) === isAutoreview(review.following) &&
            !this.deps.reviews.sendsRound(now) &&
            (!isFollowed(review) || now.coveredReview === review.coveredReview)
          );
        },
        // The agent can answer before the delivery ends.
        onSubmitted: () => this.told(review, unsent),
      });
    } finally {
      this.telling.delete(sessionId);
    }
  }

  /** Stores that the agent got the message about `review`. */
  private told(review: ReviewRecord, unsent: UnsentRound): void {
    const { store, notifier } = this.deps;
    const { sessionId, head } = review;
    if (!store.review(sessionId)) return;
    this.deps.reviews.dropRound(sessionId, unsent);
    const now = store.review(sessionId)!;
    store.updateReview(sessionId, {
      notifiedHead: head,
      ...(isFollowed(review)
        ? {
            following: {
              ...now.following,
              heard: heardOf(review),
              askedAt: now.coveredReview === review.coveredReview ? Date.now() : null,
              message: review.following.message + 1,
              round: NO_ROUND,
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
    const found = this.openReview(sessionId);
    if (!found) return null;
    if (!isFollowed(found)) return found.notifiedHead === found.head ? null : found;
    if (this.deps.reviews.sendsRound(found)) return null;
    const before = found.following.heard;
    const heard = before && withSettledReplies(before, found);
    if (JSON.stringify(heard?.own) !== JSON.stringify(before?.own))
      this.update(sessionId, { heard });
    const following = { ...found.following, heard };
    const review = { ...found, following };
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

  private async message(review: ReviewRecord, unsent: UnsentRound): Promise<string> {
    const { notifiedHead, head, base, following } = review;
    const pullRequest = pullRequestOf(review);
    if (!isFollowed(review)) return reviewNewHeadMessage(pullRequest, notifiedHead, head);
    const { follow } = this.deps.config().reviews;
    const runs = isAutoreview(following);
    const changed = await changesSinceReview(review);
    const events = reviewEvents(following.heard, review);
    if (
      following.heard &&
      following.message === 0 &&
      review.reviewedHead === null &&
      ownApproval(review)
    )
      events.unshift({ kind: 'first' });
    const fresh = new Set(events.flatMap((event) => (event.kind === 'comment' ? event.id : [])));
    const external = new Set(
      events.flatMap((event) => (event.kind === 'external' ? event.id : [])),
    );
    return reviewFollowMessage(
      {
        message: following.message + 1,
        pullRequest,
        events: events.map((event) => eventLine(event, review)),
        head,
        base,
        newHead: head !== notifiedHead,
        sameChanges: changed?.size === 0,
        reviewed: review.reviewedHead !== null || ownApproval(review) !== null,
        approved: following.approvals.at(-1)?.head ?? null,
        concerns: openConcerns(review).map((concern) => followed(concern, review)),
        toRead: unreadComments(review).map((comment) => toRead(comment, review)),
        comments: [
          ...authorComments(review)
            .filter(({ id }) => fresh.has(id))
            .map(({ id, author, body }) => ({ id, author: author.login, body })),
          ...externalComments(review)
            .filter(({ comment }) => external.has(comment.id))
            .map(({ comment: { id, author, body }, thread }) => ({
              id,
              author: author.login,
              body,
              place: thread && placeOf(thread),
            })),
        ],
        ...lastUpdate(review),
        ...(runs
          ? {
              autoreview: {
                label: autoreviewLabel(this.deps.store.getSession(review.sessionId)!.agent),
                started: review.reviewedHead !== null || following.rounds.length > 0,
                unsent: [
                  ...unsent.comments.map(({ path, toLine, body }) => ({
                    place: `${path}:${toLine}`,
                    body,
                  })),
                  ...(unsent.overall ? [{ place: null, body: unsent.overall.body }] : []),
                ],
              },
            }
          : {}),
      },
      runs
        ? review.isOwn && follow.autoreviewInstructions === DEFAULT_AUTOREVIEW_INSTRUCTIONS
          ? DEFAULT_OWN_AUTOREVIEW_INSTRUCTIONS
          : follow.autoreviewInstructions
        : follow.instructions,
    );
  }

  /**
   * Stores the assessment `input` of the agent, and answers the agent. Refuses with `outdated`
   * one that misses the last message or review, or is not about the pinned commits and base
   * branch. Refuses with `invalid` one that skips an open concern or a comment of the owner,
   * approves over an open concern, or names what does not exist.
   */
  assess(sessionId: string, input: AssessmentInput): Promise<string> {
    const { store, notifier, reviews } = this.deps;
    return reviews.inTurn(sessionId, async () => {
      const review = store.review(sessionId);
      if (!review) throw new RpcError('This tool works only in a review session.', 'invalid');
      if (review.endedAt !== null)
        throw new RpcError(
          `The pull request is ${review.state}, so nothing is left to do.`,
          'invalid',
        );
      if (!isFollowed(review))
        throw new RpcError('The owner did not submit a review yet.', 'invalid');
      const { head, base, baseRefName, following } = review;
      const runs = isAutoreview(following);
      if (runs && input.outcome === 'review_again')
        throw new RpcError(
          'You run this review, so the owner does not review it again. Use wait when the author must act, or ask_owner for what only the owner can know.',
          'invalid',
        );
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
      const heard = following.heard ?? heardAtReview(review);
      const { points, listed, read } = readComments(review, input.comments, heard);
      // An edited comment can ask for more than the earlier assessment of its points knew.
      const earlier = Object.fromEntries(
        Object.entries(following.concerns).filter(([id]) => !listed.has(id)),
      );
      const open = openConcerns({
        ...review,
        following: { ...following, points, read, concerns: earlier },
      });
      const decisions = new Map<string, FindingInput>([
        ...input.concerns.map((each) => [each.id, each] as const),
        ...listed,
      ]);
      const all = new Set([
        ...concernThreads(review).map(({ id }) => id),
        ...following.points.map(({ id }) => id),
        ...points.map(({ id }) => id),
      ]);
      const unknown = [...decisions.keys()].filter((id) => !all.has(id));
      if (unknown.length > 0)
        throw new RpcError(
          `The owner has no concern ${unknown.join(', ')}. The open ones are: ${open.map(({ id }) => id).join(', ') || 'none'}.`,
          'invalid',
        );
      const answeredIds = new Set(input.owner_answered);
      const comments = new Set(heard.comments.map(keyedComment));
      const unanswerable = [...answeredIds].filter((id) => !all.has(id) && !comments.has(id));
      if (unanswerable.length > 0)
        throw new RpcError(
          `The last message has no concern or comment ${unanswerable.join(', ')}. Name only those in owner_answered.`,
          'invalid',
        );
      const { replies = [] } = input;
      if (replies.length > 0 && !runs)
        throw new RpcError(
          'Give replies only when you run the review. The owner answers the author otherwise.',
          'invalid',
        );
      const unanswered = replies.filter(({ comment_id }) => !comments.has(comment_id));
      if (unanswered.length > 0)
        throw new RpcError(
          `The last message has no comment ${unanswered.map(({ comment_id }) => comment_id).join(', ')} of the author on the whole pull request. Answer in a thread with suggested_reply of its concern.`,
          'invalid',
        );
      const toldState = ({ id, thread }: OpenConcern): ThreadState =>
        thread ? (heard.threads[id] ?? NO_ANSWER) : { replies: heard.comments, resolved: false };
      // The agent did not know what the owner did with a concern after the message.
      const current = open.filter((concern) => !isChangedSince(heard, review, concern));
      // The next message tells the agent of a concern that changed since this one.
      const missing = current.filter(
        (concern) => !decisions.has(concern.id) && sameState(toldState(concern), concern.state),
      );
      if (missing.length > 0)
        throw new RpcError(
          `Give a decision for each open concern. These have none: ${namesOf(missing)}.`,
          'invalid',
        );
      const decided = current.filter(({ id }) => decisions.has(id));
      const unsettled = decided.filter(({ id }) => decisions.get(id)!.decision !== 'settled');
      const concernsOnly =
        input.concerns_only &&
        (input.outcome === 'wait' || input.outcome === 'ask_owner') &&
        !input.author_asks &&
        replies.length === 0 &&
        unsettled.length > 0;
      const closed = unsettled.filter(({ id, thread }) => {
        const { decision, suggested_reply } = decisions.get(id)!;
        const byOther = thread?.resolved && !resolvedByReviewer(thread, review);
        return byOther && decision === 'waiting' && !suggested_reply;
      });
      if (runs && closed.length > 0)
        throw new RpcError(
          `The author resolved ${namesOf(closed)}. Say in suggested_reply what is still missing, and sessionhub opens it again.`,
          'invalid',
        );
      if (input.outcome === 'approve' && unsettled.length > 0)
        throw new RpcError(
          `The outcome cannot be "approve" while a concern is not settled: ${unsettled.map(({ id, point }) => (point ? `${id} (${point.text})` : id)).join(', ')}.`,
          'invalid',
        );
      if (runs && input.outcome === 'approve' && this.deps.reviews.hasOpenRound(sessionId))
        throw new RpcError(
          'The outcome cannot be "approve" now, because it is not known yet if your last comments went out. Use wait.',
          'invalid',
        );
      if (
        runs &&
        input.outcome === 'approve' &&
        !isEmptyRound(atPins(this.deps.reviews.unsentRound(review), review))
      )
        throw new RpcError(
          'The outcome cannot be "approve" while you propose comments, because they go out for the author to answer. Use wait.',
          'invalid',
        );
      checkAnswers(review, heard, decisions.values());
      const matched = await matchesOf(
        review,
        decided.flatMap(({ point }) => point ?? []),
        decisions,
      );
      const subjects = await fixSubjects(review, decisions);
      const at = Date.now();
      const byId = (keys: string[]) => new Map(keys.map((key) => [keyedComment(key), key]));
      const heardKeys = byId(heard.comments);
      const currentKeys = byId(authorComments(review).map(commentKey));
      const concerns = { ...following.concerns };
      for (const concern of decided) {
        const {
          decision,
          note = '',
          author_asks,
          fix,
          suggested_reply,
          answers: named,
        } = decisions.get(concern.id)!;
        // An answer to a thread can be a comment on the whole pull request.
        const earlier = following.concerns[concern.id]?.answers?.map(keyedComment) ?? [];
        // The agent did not see that an answer went away after the message.
        const matches = [...new Set([...earlier, ...named])];
        const fixSubject = subjects.get(concern.id);
        const gone = matches.filter((id) => heardKeys.has(id) && !currentKeys.has(id));
        const answers = concern.thread
          ? [...laterAnswers(review, concern.thread, matches), ...gone].map(
              (id) => heardKeys.get(id) ?? currentKeys.get(id)!,
            )
          : [];
        concerns[concern.id] = {
          decision,
          note,
          authorAsks: author_asks,
          ...(fix ? { fix: concernFix(fix) } : {}),
          ...(fixSubject === undefined ? {} : { fixSubject }),
          ...(suggested_reply ? { suggestedReply: suggested_reply } : {}),
          ...(answers.length > 0 ? { answers } : {}),
          ...(following.concerns[concern.id]?.closed ? { closed: true as const } : {}),
          // The agent did not see what anyone wrote after the message.
          ...toldState(concern),
          own: heard.own[concern.id] ?? null,
          code: following.code,
          at,
        };
      }
      const covered = [
        ...heard.comments,
        ...Object.values(heard.threads).flatMap(({ replies }) => replies),
      ];
      const next: Following = {
        ...following,
        heard: { ...heard, head, base, baseRefName },
        owedSince: null,
        askedAt: null,
        concerns,
        round: runs ? { ...following.round, assessedAt: at } : following.round,
        points: points.map((point) => ({ ...point, since: matched.get(point.id) ?? point.since })),
        read,
        chatAnswers: {
          ...following.chatAnswers,
          ...Object.fromEntries([...answeredIds].map((id) => [all.has(id) ? id : WIDE, at])),
        },
        assessment: {
          head,
          base,
          baseRefName,
          outcome: input.outcome,
          reason: input.reason,
          authorAsks: input.author_asks,
          authorDone: input.author_done,
          ...(concernsOnly && { blockingConcerns: unsettled.map(({ id }) => id) }),
          asked: [...decisions].flatMap(([id, { decision }]) =>
            decision === 'ask_owner' ? id : [],
          ),
          comments: heard.comments,
          ownReplies: heard.ownReplies,
          ...(replies.length > 0
            ? {
                replies: replies.map(({ comment_id, body }) => ({
                  comment: heardKeys.get(comment_id)!,
                  body,
                })),
              }
            : {}),
          at,
        },
        handled: [...new Set([...following.handled, ...covered])],
      };
      const answered = answeredConcerns({ ...review, following: next });
      for (const { id } of decided) if (concerns[id]!.answers) answered.add(id);
      // Someone can delete an answer after the message.
      for (const id of heard.answered ?? []) answered.add(id);
      for (const { id, point } of decided) {
        const found = { ...concerns[id]!, answered: answered.has(id) };
        const before = following.concerns[id];
        const progressAt = progressAtOf(
          before ? { found: before, since: point?.since ?? null } : null,
          { found, since: point ? (matched.get(id) ?? point.since) : null },
        );
        concerns[id] = { ...found, progressAt };
      }
      const notes = runs ? limitReplies(review, next, decided) : [];
      const proposes = !isEmptyRound(atPins(this.deps.reviews.unsentRound(review), review));
      if (
        runs &&
        heard.request === openRequest(review) &&
        !proposes &&
        !this.deps.reviews.hasOpenRound(sessionId) &&
        isSilent({ ...review, following: next }, this.deps.reviews.momentOf(sessionId))
      )
        throw new RpcError(
          'The author requested a review, and this answer tells them nothing. Say in suggested_reply of a concern what is still missing, or propose a comment. If nothing is missing, use the outcome approve. If only the owner can know the answer, use ask_owner.',
          'invalid',
        );
      if (reviewEvents(next.heard, { ...review, following: next }).length > 0) next.owedSince = at;
      const assessed = new Set(covered.map(keyedComment));
      const seen = new Set([
        // The app can report comments as seen while this assessment runs.
        ...store.review(sessionId)!.seenComments,
        ...[...answeredIds].flatMap((id) => {
          const replies = heard.threads[id]?.replies ?? [];
          const since = next.points.find((point) => point.id === id)?.since ?? [];
          return [
            ...(comments.has(id) ? [id] : []),
            ...[...replies, ...(concerns[id]?.answers ?? [])].map(keyedComment),
            ...since.flatMap((match) => (match.kind === 'comment' ? match.id : [])),
          ];
        }),
      ]);
      store.updateReview(sessionId, {
        seenComments: [...seen],
        following: next,
        notifiedHead: head,
        // An edit after the assessment is news for the owner again.
        notifiedComments: review.notifiedComments.filter((id) => !assessed.has(id)),
      });
      notifier.changed('reviews', sessionId);
      this.announce(sessionId);
      return [
        'Recorded the assessment.',
        ...notes,
        ...(next.owedSince === null
          ? []
          : [
              'Something new happened on the pull request since the message: another message follows.',
            ]),
      ].join(' ');
    });
  }

  /**
   * Notifies the owner of what no notification covered yet: the concerns and the advice of the
   * agent, an approval by sessionhub, and the comments that the agent did not assess in time. While
   * notifications are off, it only records them, so none arrives late.
   */
  announce(sessionId: string): void {
    const { store } = this.deps;
    const review = store.review(sessionId);
    if (!review || store.getSession(sessionId)?.state === 'archived') return;
    const moment = this.deps.reviews.momentOf(sessionId);
    const { now } = moment;
    const { following } = review;
    const covered = new Set(review.notifiedComments);
    const forOwner = new Set(commentsForOwner(review, moment).map(({ id }) => id));
    const held: Record<string, number> = {};
    const due = [];
    for (const comment of newComments(review)) {
      const { id, key, notifies } = comment;
      if (!notifies || covered.has(id)) continue;
      if (forOwner.has(id)) due.push(comment);
      else if (!following.handled.includes(key)) held[key] = following.held[key] ?? now;
    }
    const calls = attentionOf(review, moment);
    const request = requestCall(review, moment);
    const isNewRequest = request !== null && !following.notified.includes(request.key);
    const newCalls =
      isNewRequest && request.isDue
        ? calls
        : calls.filter(({ key }) => !following.notified.includes(key));
    const approved = following.approvals.filter(
      ({ reviewId }) => reviewId !== null && !following.notified.includes(reviewId),
    );
    const problems = following.rounds.filter(
      ({ reviewId, problem }) =>
        problem && reviewId !== null && !following.notified.includes(reviewId),
    );
    const changed =
      due.length > 0 ||
      newCalls.length > 0 ||
      approved.length > 0 ||
      problems.length > 0 ||
      JSON.stringify(held) !== JSON.stringify(following.held);
    if (changed)
      store.updateReview(sessionId, {
        ...(due.length > 0
          ? { notifiedComments: [...review.notifiedComments, ...due.map(({ id }) => id)] }
          : {}),
        following: {
          ...following,
          held,
          notified: [
            ...new Set([...following.notified, ...newCalls.map(({ key }) => key)]),
            ...(isNewRequest && newCalls.length > 0 ? [request.key] : []),
            ...[...approved, ...problems].map(({ reviewId }) => reviewId!),
          ],
        },
      });
    const alerts = [
      ...approved.map((approval) => approvedAlert(review, approval)),
      ...problems.map((round) => problemAlert(review, round)),
      attentionAlert(review, newCalls),
      commentAlert(review, due),
    ];
    if (this.deps.config().reviews.notifications.enabled)
      for (const alert of alerts) if (alert) this.deps.alert(alert);
    this.showTime(review, moment);
  }

  /** Tells the apps when a wait ends or the agent starts or stops between reads. */
  private showTime(review: ReviewRecord, moment: Moment): void {
    const shows = JSON.stringify([
      moment.agentRuns,
      concernsOf(review, moment).map(({ id, group, checking }) => [id, group, checking]),
      adviceOf(review, moment)?.at,
    ]);
    const before = this.shown.get(review.sessionId);
    this.shown.set(review.sessionId, shows);
    if (before !== shows) this.deps.notifier.changed('reviews', review.sessionId);
  }
}

/**
 * Whether the assessment `next` opens `concern` again after the agent settled it, and the author
 * wrote nothing about it since then.
 */
function isBrokenBy({ following }: ReviewRecord, next: Following, concern: OpenConcern): boolean {
  const { id, point } = concern;
  const before = following.concerns[id];
  const now = next.concerns[id]!;
  if (before?.decision !== 'settled' || now.decision !== 'waiting') return false;
  const isNew = (earlier: string[] = [], later: string[] = []) =>
    later.some((key) => !earlier.includes(key));
  if (!point) return !isNew(before.replies, now.replies) && !isNew(before.answers, now.answers);
  const comments = ({ since }: Point) =>
    since.flatMap((match) => (match.kind === 'comment' ? match.id : []));
  return !isNew(comments(point), comments(next.points.find((each) => each.id === id)!));
}

/**
 * Whether the author of `review` waits for a review that they requested, and the last assessment
 * gives neither them nor the owner anything: no reply, no reminder and no question.
 */
function isSilent(review: ReviewRecord, moment: Moment): boolean {
  const { assessment, concerns } = review.following;
  const { outcome, asked, replies, at } = assessment!;
  return (
    openRequest(review) !== null &&
    outcome === 'wait' &&
    asked.length === 0 &&
    !replies &&
    !Object.values(concerns).some((found) => found.at === at && found.sends) &&
    untouched(review, moment).length === 0
  );
}

/**
 * Marks in the assessment `next` of an agent that runs the review the replies about `decided` that
 * go out, and answers what the agent must know about the others. A reply after a push alone does
 * not go out: the author can still be working. After the limit of replies, the owner decides.
 */
function limitReplies(review: ReviewRecord, next: Following, decided: OpenConcern[]): string[] {
  const { concerns } = next;
  const assessment = next.assessment!;
  const now = { ...review, following: next };
  const isReady = openRequest(review) !== null || saysReady(now, assessment.at);
  const early: OpenConcern[] = [];
  const limited: string[] = [];
  for (const concern of decided) {
    const { id } = concern;
    const found = concerns[id]!;
    if (found.decision === 'ask_owner' || !found.suggestedReply) continue;
    const isBroken = isBrokenBy(review, next, concern);
    if (isBroken) concerns[id] = { ...found, broken: true };
    const isEarly = !isReady && !found.answered && !found.resolved && !isBroken;
    if (isEarly) early.push(concern);
    else if (!isReplyLimit(now, concern)) concerns[id] = { ...concerns[id]!, sends: true };
    else {
      limited.push(namesOf([concern]));
      if (found.decision === 'settled') continue;
      concerns[id] = { ...found, decision: 'ask_owner', authorAsks: true };
      assessment.asked.push(id);
    }
  }
  if (assessment.replies && isReplyLimit(now, null)) {
    limited.push('the comments on the whole pull request');
    delete assessment.replies;
    assessment.outcome = 'ask_owner';
    assessment.authorAsks = true;
  }
  return [
    ...(early.length > 0
      ? [
          `These replies do not go out, because the author did nothing there since the last comment: ${namesOf(early)}.`,
        ]
      : []),
    ...(limited.length > 0
      ? [
          `The author already got three replies, so no more go out until the owner answers: ${limited.join(', ')}.`,
        ]
      : []),
  ];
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

/** The concerns that an assessment needs a decision for. */
function openConcerns(review: ReviewRecord): OpenConcern[] {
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
  // The agent lists the points of such a comment again.
  const unread = new Set(unreadComments(review).map(({ id }) => id));
  return allConcerns(review).filter(
    ({ id, point }) =>
      open.has(id) && (!point || point.by === 'you' || !unread.has(point.commentId)),
  );
}

/** The last update that the owner posted, for the message. */
function lastUpdate({ hostData, following }: ReviewRecord): { update?: string } {
  // A retry that finds the comment of an older update adds it after the newer ones.
  const sentAt = ({ id }: { id: string }) => following.updates[id] ?? 0;
  const update = hostData.comments
    .filter(({ id }) => id in following.updates)
    .sort((a, b) => sentAt(a) - sentAt(b))
    .at(-1);
  return update ? { update: update.body } : {};
}

/** The comment `comment` of the owner for the message, with what is known about its points. */
function toRead({ id, kind, body }: OwnerComment, review: ReviewRecord): CommentToRead {
  const removed = pointsOf(review).filter((point) => point.commentId === id && point.removed);
  return {
    id,
    what: kind === 'review' ? 'the overall comment of a review' : 'a comment',
    body,
    ...(removed.length > 0 ? { notConcerns: removed.map(({ quote }) => quote) } : {}),
  };
}

/** One line about `event` for the agent. */
function eventLine(event: FollowEvent, review: ReviewRecord): string {
  const { hostThreads, author, reviewedHead } = review;
  switch (event.kind) {
    case 'first':
      if (isAutoreview(review.following))
        return review.isOwn
          ? 'The owner gives this review to you: comment, follow the fixes and finish when nothing is left.'
          : 'The owner gives this review to you: comment, follow the fixes and approve.';
      if (reviewedHead === null && ownApproval(review))
        return 'The owner approved this pull request, but the reviewed commit is unknown. Check the full diff.';
      if (reviewedHead === null) return 'The owner lets you approve it when you find nothing.';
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
    case 'external':
      return `Another reviewer added or edited comment ${event.id}. Check whether it calls for a fix.`;
    case 'withdrawn':
      return `Comment ${event.id} is no longer open. Check whether the pull request still needs a fix.`;
    case 'own':
      return `The owner ${event.edited ? 'edited the comment' : 'wrote the comment'} ${event.id} on the whole pull request.`;
    case 'point':
      return `The owner changed the concern ${event.pointId}: look at it again.`;
    case 'settled':
      return 'The owner settled or removed the last open concern.';
    case 'rewritten': {
      const isThread = hostThreads.some(({ id }) => id === event.concernId);
      return `The owner rewrote their comment ${isThread ? 'in the thread' : 'about the concern'} ${event.concernId}. Your decision was about the earlier text.`;
    }
    case 'deleted': {
      const isThread = hostThreads.some(({ id }) => id === event.concernId);
      return `A comment ${isThread && !event.onPullRequest ? 'in the thread' : 'about the concern'} ${event.concernId} was deleted. Look at the concern without it.`;
    }
    case 'replied': {
      const thread = hostThreads.find(({ id }) => id === event.concernId);
      const where = thread
        ? `in the thread ${thread.id} on ${placeOf(thread)}`
        : `about the concern ${event.concernId}`;
      return `The owner replied ${where}. Settle it if the reply accepts what the author did.`;
    }
    case 'dismissed':
      return 'The review of the owner was dismissed, so it does not count any more.';
    case 'changes_requested':
      return 'Another reviewer requested changes on your pull request. Check the review on GitHub.';
    case 'change_request_dismissed':
      return `GitHub dismissed the change request in review ${event.reviewId}. Check which fixes are still needed.`;
    case 'change_request_superseded':
      return `The reviewer who requested changes in review ${event.reviewId} later approved the pull request. Check which fixes are still needed.`;
    case 'changes_cleared':
      return 'GitHub no longer requires changes. Check whether the pull request still needs a fix.';
    case 'request':
      return `${event.by ?? 'Someone'} asked the owner for a review.`;
    default: {
      const thread = hostThreads.find(({ id }) => id === event.threadId)!;
      const last = byOthers(thread, review).at(-1);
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
