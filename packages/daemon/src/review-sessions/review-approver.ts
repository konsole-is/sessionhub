import { RpcError } from '@sessionhub/protocol';
import type { Notifier } from '../notifier.ts';
import type { ReviewRecord, Store } from '../store/store.ts';
import { MAY_HAVE_PUBLISHED_TEXT } from '../hosts/code-host.ts';
import { approvalWait, MAX_TRIES, permissionWait } from './approval.ts';
import { concernsOf } from './concerns.ts';
import type { Approval, Following } from './following.ts';
import type { ReviewSessionService } from './review-session-service.ts';

export interface ReviewApproverDeps {
  store: Store;
  notifier: Notifier;
  reviews: ReviewSessionService;
  /** `ReviewPoller.refresh`. */
  refresh: (sessionId: string) => Promise<string | null>;
  /** `ReviewFollower.announce`. */
  announce: (sessionId: string) => void;
  /** Writes one line for a write to the host that failed. */
  log?: (line: string) => void;
}

const CHANGED = 'the review changed before the approval went out';

/**
 * Approves a pull request for the owner when nothing holds the approval back, and resolves the
 * threads that the agent settled. It does so only in a review whose owner allowed it.
 */
export class ReviewApprover {
  private readonly deps: ReviewApproverDeps;
  private readonly running = new Map<string, Promise<void>>();
  /** How often the host refused to resolve each thread, by id. */
  private readonly refused = new Map<string, number>();
  private stopped = false;

  constructor(deps: ReviewApproverDeps) {
    this.deps = deps;
  }

  /**
   * Does what is due in the review session `sessionId`. A call while one runs gives that one. It
   * never rejects: a later call tries again what failed.
   */
  run(sessionId: string): Promise<void> {
    if (this.stopped) return Promise.resolve();
    const now = this.running.get(sessionId);
    if (now) return now;
    const run = this.runNow(sessionId)
      .catch((error: unknown) => this.log(sessionId, error))
      .finally(() => this.running.delete(sessionId));
    this.running.set(sessionId, run);
    return run;
  }

  /** Resolves when nothing runs any more. A later `run` does nothing. */
  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.all(this.running.values());
  }

  private log(sessionId: string, error: unknown): void {
    const write = this.deps.log ?? ((line: string) => process.stderr.write(`${line}\n`));
    write(`the approval of review session ${sessionId} failed: ${(error as Error).message}`);
  }

  private liveReview(sessionId: string): ReviewRecord | null {
    const { store } = this.deps;
    const review = store.review(sessionId);
    if (!review || review.endedAt !== null) return null;
    return store.getSession(sessionId)?.state === 'archived' ? null : review;
  }

  private async runNow(sessionId: string): Promise<void> {
    const review = this.liveReview(sessionId);
    if (!review) return;
    await this.resolveSettled(sessionId);
    if (!this.isDue(sessionId)) return;
    const baseTip = await this.deps.refresh(sessionId);
    if (baseTip === null) return;
    const { reviews, announce } = this.deps;
    await reviews.inTurn(sessionId, () => this.approve(sessionId, baseTip));
    announce(sessionId);
  }

  private isDue(sessionId: string): boolean {
    const review = this.liveReview(sessionId);
    return !!review && approvalWait(review, this.deps.reviews.momentOf(sessionId)) === null;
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

  /** Approves the pinned head, unless something changed. `baseTip` is the tip of the base branch. */
  private async approve(sessionId: string, baseTip: string): Promise<void> {
    const { store, reviews, notifier } = this.deps;
    if (!this.isDue(sessionId)) return;
    const review = store.review(sessionId)!;
    const { slug, number, head, baseRefName, following, hostData } = review;
    const { reason, at: assessedAt } = following.assessment!;
    const host = reviews.hostOf(review);
    const approval: Approval = {
      reviewId: null,
      head,
      reason,
      assessedAt,
      known: hostData.sentReviews.map(({ id }) => id),
    };
    const update = (change: (following: Following) => Partial<Following>) => {
      const current = store.review(sessionId)!.following;
      store.updateReview(sessionId, { following: { ...current, ...change(current) } });
    };
    let isStored = false;
    const beforeWrite = async () => {
      // The host refuses no approval because of the base branch, so this is the last thing to read.
      const now = await host.pullRequestForReview(slug, number);
      if (
        now?.state !== 'open' ||
        now.headRefOid !== head ||
        now.baseRefName !== baseRefName ||
        now.baseRefOid !== baseTip ||
        // The owner can start to type during that read.
        !this.isDue(sessionId)
      )
        throw new Error(CHANGED);
      // Stored first, so that a daemon that stops here finds out later if the approval went out.
      update(({ approvals }) => ({ approvals: [...approvals, approval] }));
      isStored = true;
    };
    try {
      const reviewId = await host.submitReview({
        slug,
        number,
        commit: head,
        event: 'approve',
        body: '',
        threads: [],
        replies: [],
        beforeWrite,
      });
      update(({ approvals }) => ({
        approvals: approvals.map((each) => (each.reviewId === null ? { ...each, reviewId } : each)),
        refused: null,
      }));
      store.updateReview(sessionId, {
        hostData: {
          ...hostData,
          sentReviews: [
            ...hostData.sentReviews,
            {
              id: reviewId,
              author: { login: hostData.viewer ?? '', bot: false },
              state: 'approved',
              body: '',
              submittedAt: Date.now(),
              commitOid: head,
            },
          ],
          reviewRequest: null,
        },
      });
    } catch (error) {
      const { message } = error as Error;
      if (message === CHANGED) return;
      // The host did not refuse the approval, because it did not get one.
      if (!isStored) throw error;
      // The next read of the host finds out.
      if (message === MAY_HAVE_PUBLISHED_TEXT) throw error;
      const isPending = error instanceof RpcError && error.code === 'pending_review';
      if (isPending) store.updateReview(sessionId, { pendingReview: true });
      update(({ approvals, refused }) => ({
        approvals: approvals.filter(({ reviewId }) => reviewId !== null),
        ...(isPending
          ? {}
          : {
              refused: {
                assessedAt,
                tries: refused?.assessedAt === assessedAt ? refused.tries + 1 : 1,
                error: message,
              },
            }),
      }));
      throw error;
    } finally {
      if (isStored) {
        reviews.countWrite(sessionId);
        notifier.changed('reviews', sessionId);
      }
    }
  }
}
