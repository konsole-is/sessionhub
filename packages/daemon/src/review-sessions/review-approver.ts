import { withAutoreviewLabel } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import { approvalWait, MAX_TRIES, permissionWait } from './approval.ts';
import { answered, AutomaticReviewer, withoutOpen, type Outgoing } from './automatic-review.ts';
import { concernsOf } from './concerns.ts';
import { isAutoreview } from './following.ts';

/**
 * Approves a pull request for the owner when nothing holds the approval back, and resolves the
 * threads that the agent settled. It does so only in a review whose owner allowed it.
 */
export class ReviewApprover extends AutomaticReviewer {
  protected readonly what = 'approval';
  /** How often the host refused to resolve each thread, by id. */
  private readonly refused = new Map<string, number>();

  protected override async runNow(sessionId: string): Promise<void> {
    const review = this.liveReview(sessionId);
    if (!review) return;
    await this.resolveSettled(sessionId);
    await super.runNow(sessionId);
  }

  protected due(review: ReviewRecord): Outgoing | null {
    if (approvalWait(review, this.deps.reviews.momentOf(review.sessionId)) !== null) return null;
    const { reason, at: assessedAt } = review.following.assessment!;
    const body = this.textFor(review);
    return {
      event: 'approve',
      state: 'approved',
      body,
      start: ({ approvals }, kept) => ({
        approvals: [...approvals, { ...kept, reason, assessedAt, body }],
      }),
      sent: ({ approvals }, reviewId) => ({
        approvals: answered(approvals, reviewId),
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

  private async resolveSettled(sessionId: string, byOwner = false): Promise<void> {
    const { reviews, refresh } = this.deps;
    const due = () => {
      const review = this.liveReview(sessionId);
      if (!review || review.isOwn) return [];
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
          !resolved &&
          (this.refused.get(id) ?? 0) < MAX_TRIES,
      );
    };
    if (due().length === 0) return;
    // An answer since the last read can open a concern again.
    if ((await refresh(sessionId)) === null) return;
    for (const { id } of due())
      await reviews.inTurn(sessionId, async () => {
        if (!due().some((thread) => thread.id === id)) return;
        await reviews.resolveForAgent(sessionId, id).catch((error: unknown) => {
          this.refused.set(id, (this.refused.get(id) ?? 0) + 1);
          this.log(sessionId, error);
        });
      });
  }
}
