import { isDeepStrictEqual } from 'node:util';
import {
  RpcError,
  type HostReview,
  type HostReviewThread,
  type ReviewEvent,
} from '@sessionhub/protocol';
import {
  itemKey,
  MAY_HAVE_PUBLISHED_TEXT,
  type CodeHost,
  type PullRequestForReview,
  type ReviewTarget,
  type SubmitReviewInput,
} from '../hosts/code-host.ts';
import type { Notifier } from '../notifier.ts';
import type { ReviewRecord, Store } from '../store/store.ts';
import { commentKey, published, type AutomaticReview, type Following } from './following.ts';
import type { ReviewSessionService } from './review-session-service.ts';

export interface AutomaticReviewDeps {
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

const CHANGED = 'the review changed before it went out';

/** A review to send, and how `Following` keeps it. */
export interface Outgoing {
  event: ReviewEvent;
  state: HostReview['state'];
  body: string;
  /** Its comments on lines. */
  threads?: SubmitReviewInput['threads'];
  /** Its replies in threads. */
  replies?: SubmitReviewInput['replies'];
  /** Whether it answers the author, so that it must not go out after a newer comment. */
  answers?: boolean;
  /** Whether the pull request, as the host shows it last, still allows the review. */
  allowedBy?: (now: PullRequestForReview) => boolean;
  /** Adds the review before it goes out, as `kept`. */
  start: (following: Following, kept: AutomaticReview) => Partial<Following>;
  /** Changes it after the host took it as the review `reviewId`. */
  sent: (following: Following, reviewId: string) => Partial<Following>;
  /** Takes it out after the host refused it. `error` is null when a later call can send it. */
  refused: (following: Following, error: string | null) => Partial<Following>;
}

/** Sends one kind of review for the owner when it is due. */
export abstract class AutomaticReviewer {
  protected readonly deps: AutomaticReviewDeps;
  private readonly running = new Map<string, Promise<void>>();
  private stopped = false;

  constructor(deps: AutomaticReviewDeps) {
    this.deps = deps;
  }

  /** Names what it sends, for the log. */
  protected abstract readonly what: string;

  /** The review that is due for `review` now, or null. */
  protected abstract due(review: ReviewRecord): Outgoing | null;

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

  protected log(sessionId: string, error: unknown): void {
    const write = this.deps.log ?? ((line: string) => process.stderr.write(`${line}\n`));
    write(`the ${this.what} of review session ${sessionId} failed: ${(error as Error).message}`);
  }

  protected liveReview(sessionId: string): ReviewRecord | null {
    const { store } = this.deps;
    const review = store.review(sessionId);
    if (!review || review.endedAt !== null) return null;
    return store.getSession(sessionId)?.state === 'archived' ? null : review;
  }

  protected async runNow(sessionId: string): Promise<void> {
    const { reviews, refresh, announce } = this.deps;
    let isHeldBack = true;
    while (isHeldBack && !this.stopped && this.dueNow(sessionId)) {
      const baseTip = await refresh(sessionId);
      if (baseTip === null) return;
      isHeldBack = await reviews.inTurn(sessionId, () => this.send(sessionId, baseTip));
      announce(sessionId);
      if (isHeldBack) await reviews.ownerRequestsEnd(sessionId);
    }
  }

  private dueNow(sessionId: string): Outgoing | null {
    const review = this.liveReview(sessionId);
    return review && this.due(review);
  }

  /**
   * Sends what is due at the pinned head, unless something changed. `baseTip` is the tip of the
   * base branch. Answers whether it sent nothing because a request of the owner waits, so that
   * something can still be due after that request.
   */
  private async send(sessionId: string, baseTip: string): Promise<boolean> {
    const { store, reviews, notifier } = this.deps;
    const outgoing = this.dueNow(sessionId);
    if (!outgoing) return false;
    const review = store.review(sessionId)!;
    const { slug, number, head, baseRefName, hostData } = review;
    const { event, state, body, threads = [], replies = [] } = outgoing;
    const host = reviews.hostOf(review);
    const update = (change: (following: Following) => Partial<Following>) => {
      const current = store.review(sessionId)!.following;
      store.updateReview(sessionId, { following: { ...current, ...change(current) } });
    };
    const known = hostData.sentReviews.map(({ id }) => id);
    let isStored = false;
    let isHeldBack = false;
    /** The review as it was before this one was stored in it. */
    const withoutThis = (current: ReviewRecord): ReviewRecord => ({
      ...current,
      pendingReview: false,
      following: { ...current.following, ...outgoing.refused(current.following, null) },
    });
    function checkTargetAndOwnerRequests(now: ReviewTarget | null): asserts now {
      isHeldBack = reviews.isHeldBack(sessionId);
      if (
        isHeldBack ||
        now?.state !== review.state ||
        now.headRefOid !== head ||
        now.baseRefName !== baseRefName ||
        now.baseRefOid !== baseTip
      )
        throw new Error(CHANGED);
    }
    const stopIfChanged = async () => {
      const isSameTalk = !outgoing.answers || (await isTalkRead(host, review));
      // The host does not reject a review when only the base branch changes.
      const now = await host.pullRequestForReview(slug, number);
      checkTargetAndOwnerRequests(now);
      const current = this.liveReview(sessionId);
      const due = current && this.due(isStored ? withoutThis(current) : current);
      if (
        !isSameTalk ||
        outgoing.allowedBy?.(now) === false ||
        // The owner can start to type, or to discuss a comment, during that read.
        due?.body !== body ||
        due.event !== event ||
        !isDeepStrictEqual(due.threads ?? [], threads) ||
        !isDeepStrictEqual(due.replies ?? [], replies)
      )
        throw new Error(CHANGED);
    };
    const beforeWrite = async () => {
      await stopIfChanged();
      // Stored first, so that a daemon that stops here finds out later if the review went out.
      update((following) => outgoing.start(following, { reviewId: null, head, known }));
      isStored = true;
    };
    try {
      const reviewId = await host.submitReview({
        slug,
        number,
        commit: head,
        event,
        body,
        threads,
        replies,
        beforeWrite,
        beforePublish: stopIfChanged,
        checkPendingTarget: (target) => {
          checkTargetAndOwnerRequests(target);
        },
      });
      update((following) => outgoing.sent(following, reviewId));
      store.updateReview(sessionId, {
        hostData: {
          ...hostData,
          sentReviews: [
            ...hostData.sentReviews,
            {
              id: reviewId,
              author: { login: hostData.viewer ?? '', bot: false },
              state,
              body,
              submittedAt: Date.now(),
              commitOid: head,
              commentCount: threads.length + replies.length,
            },
          ],
          reviewRequest: null,
        },
      });
    } catch (error) {
      const { message } = error as Error;
      if (message === CHANGED) {
        if (isStored) update((following) => outgoing.refused(following, null));
        return isHeldBack;
      }
      // The host did not refuse the review, because it did not get one.
      if (!isStored) throw error;
      // The next read of the host finds out.
      if (message === MAY_HAVE_PUBLISHED_TEXT) throw error;
      const isPending = error instanceof RpcError && error.code === 'pending_review';
      if (isPending) store.updateReview(sessionId, { pendingReview: true });
      update((following) => outgoing.refused(following, isPending ? null : message));
      throw error;
    } finally {
      if (isStored) {
        reviews.countWrite(sessionId);
        notifier.changed('reviews', sessionId);
      }
    }
    return false;
  }
}

/** Whether the host has only the comments and the resolved threads that `review` has. */
async function isTalkRead(host: CodeHost, review: ReviewRecord): Promise<boolean> {
  const ref = { ...host.parseUrl(review.url)!, kind: 'pr' as const };
  const read = (await host.fetchItems([ref], true)).get(itemKey(ref));
  if (read instanceof Error) throw read;
  if (!read || read === 'missing' || read.kind !== 'pr') return false;
  const talkOf = (
    threads: HostReviewThread[],
    {
      comments,
      reviews,
      sentReviews,
    }: Pick<ReviewRecord['hostData'], 'comments' | 'reviews' | 'sentReviews'>,
  ) => [
    threads
      // The new threads of the review that goes out are on the host already, unpublished.
      .filter((thread) => published(thread).length > 0)
      .map((thread) => [thread.id, thread.resolved, published(thread).map(commentKey)]),
    [
      ...comments,
      ...reviews.filter(({ author }) => author.login === review.author),
      ...(review.author === review.hostData.viewer ? sentReviews : []),
    ].map(commentKey),
  ];
  const { threads, comments, reviews, viewerReviews = [] } = read.detail;
  const submitted = reviews.filter(
    ({ author, state }) => author.login !== review.hostData.viewer && state !== 'pending',
  );
  return isDeepStrictEqual(
    talkOf(threads, { comments, reviews: submitted, sentReviews: viewerReviews }),
    talkOf(review.hostThreads, review.hostData),
  );
}

/** `all` with the id `reviewId` for the review that waits for the answer of the host. */
export const answered = <T extends AutomaticReview>(all: T[], reviewId: string): T[] =>
  all.map((each) => (each.reviewId === null ? { ...each, reviewId } : each));

/** `all` without the review that waits for the answer of the host. */
export const withoutOpen = <T extends AutomaticReview>(all: T[]): T[] =>
  all.filter(({ reviewId }) => reviewId !== null);
