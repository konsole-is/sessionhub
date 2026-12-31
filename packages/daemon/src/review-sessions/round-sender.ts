import { withAutoreviewLabel } from '@sessionhub/protocol';
import { isSameText } from '../hosts/code-host.ts';
import type { ReviewRecord } from '../store/store.ts';
import { answered, AutomaticReviewer, withoutOpen, type Outgoing } from './automatic-review.ts';
import { withRoundPoints } from './points.ts';
import { dueRound, problemOf, requestsChanges, roundText } from './rounds.ts';

/** Sends the comments of an agent that runs the review, as one review after each assessment. */
export class RoundSender extends AutomaticReviewer {
  protected readonly what = 'autoreview';

  protected override async runNow(sessionId: string): Promise<void> {
    await this.discardLeft(sessionId);
    await super.runNow(sessionId);
    if (this.liveReview(sessionId)) this.deps.reviews.closeRounds(sessionId);
  }

  /**
   * Deletes the review that an interrupted write left on the host, so that the comments can go out
   * again. One that holds another text is of the owner, and stays.
   */
  private async discardLeft(sessionId: string): Promise<void> {
    const { reviews, store, notifier } = this.deps;
    const isLeft = ({ pendingReview, following }: ReviewRecord) =>
      pendingReview &&
      following.leftTexts !== null &&
      following.rounds.every(({ reviewId }) => reviewId !== null);
    const review = this.liveReview(sessionId);
    if (!review || !isLeft(review)) return;
    await reviews.inTurn(sessionId, async () => {
      const now = this.liveReview(sessionId);
      if (!now || !isLeft(now)) return;
      const texts = now.following.leftTexts!;
      const isOurs = (left: string[]) =>
        left.every((text) => texts.some((each) => isSameText(each, text)));
      const isGone = await reviews.hostOf(now).discardPending(now.slug, now.number, isOurs);
      const { following } = store.review(sessionId)!;
      store.updateReview(sessionId, {
        ...(isGone ? { pendingReview: false } : {}),
        following: { ...following, leftTexts: null },
      });
      reviews.countWrite(sessionId);
      notifier.changed('reviews', sessionId);
    });
  }

  protected due(review: ReviewRecord): Outgoing | null {
    const { reviews, store } = this.deps;
    const { sessionId } = review;
    const due = dueRound(review, reviews.unsentRound(review));
    if (!due) return null;
    const { agent } = store.getSession(sessionId)!;
    const { comments, overall, replies } = due;
    const { assessment, round } = review.following;
    const { at: assessedAt } = assessment!;
    const label = (text: string) => withAutoreviewLabel(agent, text);
    const body = label(roundText(due, review));
    const threads = comments.map((comment) => ({
      path: comment.path,
      line: comment.toLine!,
      startLine: comment.fromLine,
      body: label(comment.body),
    }));
    const sent = replies.map((reply) =>
      reply.kind === 'thread' ? { ...reply, body: label(reply.body) } : reply,
    );
    const inThreads = sent
      .filter(({ kind }) => kind === 'thread')
      .map(({ id, body }) => ({ threadId: id, body }));
    const problem = problemOf(review, due);
    const isTakenBack = requestsChanges({ ...(problem ? { problem } : {}) });
    return {
      event: isTakenBack ? 'request_changes' : 'comment',
      state: isTakenBack ? 'changes_requested' : 'commented',
      body,
      threads,
      replies: inThreads,
      answers: replies.length > 0,
      start: ({ rounds }, kept) => ({
        rounds: [
          ...rounds,
          {
            ...kept,
            body,
            commentCount: threads.length + inThreads.length,
            assessedAt,
            comments: comments.map(({ id }) => id),
            overallAt: overall?.at ?? null,
            ...(overall ? { overall: overall.body } : {}),
            ...(overall && round.points ? { points: round.points } : {}),
            replies: sent,
            ...(problem ? { problem } : {}),
          },
        ],
        leftTexts: [...threads, ...inThreads].map(({ body: text }) => text),
      }),
      sent: (following, reviewId) => ({
        ...withRoundPoints({ ...following, rounds: answered(following.rounds, reviewId) }),
        roundRefused: null,
        leftTexts: null,
      }),
      refused: ({ rounds, roundRefused: before }, error) => ({
        rounds: withoutOpen(rounds),
        ...(error === null
          ? {}
          : {
              roundRefused: {
                assessedAt,
                tries: before?.assessedAt === assessedAt ? before.tries + 1 : 1,
                error,
              },
            }),
      }),
    };
  }
}
