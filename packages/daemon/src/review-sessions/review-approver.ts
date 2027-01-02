import { withAutoreviewLabel, type HostReviewThread } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import { approvalWait, MAX_TRIES, pendingSubmission, permissionWait } from './approval.ts';
import { answered, AutomaticReviewer, withoutOpen, type Outgoing } from './automatic-review.ts';
import { concernsOf } from './concerns.ts';
import { isAbout, isAutoreview, isReplySent, resolvedByReviewer } from './following.ts';

/**
 * Approves a pull request for the owner when nothing holds the approval back, resolves the threads
 * that the agent settled, and reopens the ones that it did not settle in autoreview. It does so
 * only in a review whose owner allowed it.
 */
export class ReviewApprover extends AutomaticReviewer {
  protected readonly what = 'approval';
  /** How often the host refused to resolve each thread, by id. */
  private readonly refused = new Map<string, number>();

  protected override async runNow(sessionId: string): Promise<void> {
    await this.resolveSettled(sessionId);
    await this.reopenUnsettled(sessionId);
    await super.runNow(sessionId);
  }

  protected due(review: ReviewRecord): Outgoing | null {
    const { reviews } = this.deps;
    if (review.hostData.discussionPending) return null;
    if (pendingSubmission(review) === 'approve') return null;
    if (approvalWait(review, reviews.momentOf(review.sessionId)) !== null) return null;
    if (reviews.owesRound(review)) return null;
    const { reason, at: assessedAt } = review.following.assessment!;
    const { base, baseRefName } = review;
    const body = this.textFor(review);
    return {
      event: 'approve',
      state: 'approved',
      body,
      start: ({ approvals, submitted }, kept) => ({
        approvals: [
          ...approvals,
          {
            ...kept,
            base,
            baseRefName,
            reason,
            assessedAt,
            sentAt: Date.now(),
            body,
            ...(submitted && { supersedes: submitted.id }),
          },
        ],
      }),
      sent: ({ approvals }, reviewId) => ({
        approvals: answered(approvals, reviewId),
        approvedDiff: { reviewId, head: review.head, base, baseRefName, unconfirmed: true },
        refused: null,
      }),
      refused: ({ approvals, refused }, error) => ({
        approvals: withoutOpen(approvals),
        ...(error === null
          ? {}
          : {
              refused: {
                assessedAt,
                tries: refused?.assessedAt === assessedAt ? refused.tries + 1 : 1,
                error,
              },
            }),
      }),
    };
  }

  /** The text of the approval. Only the approval of an agent that runs the review has one. */
  private textFor(review: ReviewRecord): string {
    if (!isAutoreview(review.following)) return '';
    const { agent } = this.deps.store.getSession(review.sessionId)!;
    const why =
      concernsOf(review).length > 0
        ? 'Every discussion is settled.'
        : 'I found nothing that must change.';
    return withAutoreviewLabel(agent, `Approved. ${why}`);
  }

  /** Resolves each open thread that the agent settled, also with `ask`. It never rejects. */
  async resolveForOwner(sessionId: string): Promise<void> {
    await this.resolveSettled(sessionId, true).catch((error: unknown) =>
      this.log(sessionId, error),
    );
  }

  private resolveSettled(sessionId: string, byOwner = false): Promise<void> {
    const { reviews } = this.deps;
    return this.changeThreads(sessionId, true, (review) => {
      if (review.isOwn && !byOwner && !isAutoreview(review.following)) return [];
      if (!byOwner && permissionWait(review) !== null) return [];
      const { code, concerns } = review.following;
      const settled = new Set(
        concernsOf(review, reviews.momentOf(sessionId))
          .filter(({ settledBy, checking }) => settledBy === 'agent' && !checking)
          .map(({ id }) => id),
      );
      return review.hostThreads.filter(
        ({ id, resolved }) =>
          settled.has(id) &&
          // After a push, the agent has to look at it again.
          concerns[id]?.code === code &&
          !resolved,
      );
    });
  }

  /** Reopens each thread that someone resolved and in which the agent replied what is missing. */
  private reopenUnsettled(sessionId: string): Promise<void> {
    return this.changeThreads(sessionId, false, (review) => {
      const { following, hostThreads } = review;
      if (!isAutoreview(following)) return [];
      return hostThreads.filter((thread) => {
        const found = following.concerns[thread.id];
        return (
          thread.resolved &&
          (!resolvedByReviewer(thread, review) || found?.closed) &&
          found?.decision === 'waiting' &&
          isReplySent(following, thread.id, found.at) &&
          isAbout(found, thread, review)
        );
      });
    });
  }

  /** Resolves or reopens each thread that `dueIn` gives, also after another read of the host. */
  private async changeThreads(
    sessionId: string,
    resolved: boolean,
    dueIn: (review: ReviewRecord) => HostReviewThread[],
  ): Promise<void> {
    const { reviews, refresh } = this.deps;
    const due = () => {
      const review = this.liveReview(sessionId);
      // The author reads the replies before the discussions close.
      if (!review || reviews.owesRound(review)) return [];
      return dueIn(review).filter(({ id }) => (this.refused.get(id) ?? 0) < MAX_TRIES);
    };
    if (due().length === 0) return;
    // An answer since the last read can open a concern again.
    if ((await refresh(sessionId)) === null) return;
    for (const { id } of due())
      await reviews.inTurn(sessionId, async () => {
        if (!due().some((thread) => thread.id === id)) return;
        await reviews.resolveForAgent(sessionId, id, resolved).catch((error: unknown) => {
          this.refused.set(id, (this.refused.get(id) ?? 0) + 1);
          this.log(sessionId, error);
        });
      });
  }
}
