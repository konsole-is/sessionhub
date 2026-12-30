import { withAutoreviewLabel } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import { answered, AutomaticReviewer, withoutOpen, type Outgoing } from './automatic-review.ts';
import { dueRound } from './rounds.ts';

/** Sends the comments of an agent that runs the review, as one review after each assessment. */
export class RoundSender extends AutomaticReviewer {
  protected readonly what = 'autoreview';

  protected override async runNow(sessionId: string): Promise<void> {
    await super.runNow(sessionId);
    if (this.liveReview(sessionId)) this.deps.reviews.closeRounds(sessionId);
  }

  protected due(review: ReviewRecord): Outgoing | null {
    const { reviews, store } = this.deps;
    const { sessionId } = review;
    const due = dueRound(review, reviews.unsentRound(review));
    if (!due) return null;
    const { agent } = store.getSession(sessionId)!;
    const { comments, overall } = due;
    const { at: assessedAt } = review.following.assessment!;
    const body = overall ? withAutoreviewLabel(agent, overall.body) : '';
    const threads = comments.map((comment) => ({
      path: comment.path,
      line: comment.toLine!,
      startLine: comment.fromLine,
      body: withAutoreviewLabel(agent, comment.body),
    }));
    return {
      event: 'comment',
      state: 'commented',
      body,
      threads,
      start: ({ rounds }, kept) => ({
        rounds: [
          ...rounds,
          {
            ...kept,
            body,
            commentCount: threads.length,
            assessedAt,
            comments: comments.map(({ id }) => id),
            overallAt: overall?.at ?? null,
          },
        ],
      }),
      sent: ({ rounds }, reviewId) => ({
        rounds: answered(rounds, reviewId),
        roundRefused: null,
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
