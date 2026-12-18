import { reviewNewHeadMessage } from '@sessionhub/protocol';
import type { Config, HostReviewThread } from '@sessionhub/protocol';
import { fetchCommits, isCommitId, mergeBase, tryGit } from '../git/git.ts';
import {
  itemKey,
  RateLimitError,
  type ItemRef,
  type PullRequestSnapshot,
} from '../hosts/code-host.ts';
import type { HostRegistry } from '../hosts/registry.ts';
import type { Notifier } from '../notifier.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { ReviewRecord, Store } from '../store/store.ts';
import { pinnedDiffChanges, reviewRefs } from './pinned-diff.ts';
import {
  pullRequestOf,
  REVIEW_FETCH_TIMEOUT_MS,
  type ReviewSessionService,
} from './review-session-service.ts';

const MINUTE = 60_000;

export interface ReviewPollerDeps {
  store: Store;
  sessions: SessionService;
  notifier: Notifier;
  hosts: HostRegistry;
  reviews: ReviewSessionService;
  config: () => Config;
  fetchTimeoutMs?: number;
  /** Where a failure of the poll goes. */
  log?: (line: string) => void;
}

/**
 * Follows the pull request of each review session that is not archived: its state, title,
 * host threads, the owner's pending review and newest review, and new commits.
 */
export class ReviewPoller {
  private readonly store: Store;
  private readonly sessions: SessionService;
  private readonly notifier: Notifier;
  private readonly hosts: HostRegistry;
  private readonly reviews: ReviewSessionService;
  private readonly config: () => Config;
  private readonly fetchTimeoutMs: number;
  private readonly log: (line: string) => void;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;
  private lastPoll = 0;
  /** When each host takes requests again after its rate limit, by host id. */
  private readonly limitedUntil = new Map<string, number>();
  /** The review sessions whose pull request a read of this daemon run found merged. */
  private readonly readMerged = new Set<string>();
  /** The review sessions that a new-head message is on its way to. */
  private readonly telling = new Set<string>();

  constructor(options: ReviewPollerDeps) {
    this.store = options.store;
    this.sessions = options.sessions;
    this.notifier = options.notifier;
    this.hosts = options.hosts;
    this.reviews = options.reviews;
    this.config = options.config;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? REVIEW_FETCH_TIMEOUT_MS;
    this.log = options.log ?? ((line) => process.stderr.write(`${line}\n`));
  }

  /** Polls at the live interval of GitHub, while GitHub is turned on. */
  start(): void {
    this.timer = setInterval(() => {
      const github = this.config().hosts.github;
      if (github.enabled && Date.now() - this.lastPoll >= github.liveIntervalMinutes * MINUTE)
        void this.poll();
    }, MINUTE);
    this.timer.unref();
  }

  /** Stops the polls, and resolves when the poll that runs ends. A later poll does nothing. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  /**
   * Reads the pull request of each review session that is not archived, and brings its review
   * up to date. On a new head, it pins the new head and its merge base, keeps the old head
   * pinned, clears the reviewed marks of the files whose diff changed, moves the comments,
   * and tells the review session once. A failed fetch keeps the old pins until
   * the next poll. A failure of one host or one pull request does not stop the others, and
   * the poll never rejects. A poll that starts while one runs gives that one.
   */
  poll(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.running ??= this.pollNow().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async pollNow(): Promise<void> {
    this.lastPoll = Date.now();
    const live = this.store
      .reviews()
      .filter(
        (review) =>
          !this.readMerged.has(review.sessionId) &&
          this.store.getSession(review.sessionId)?.state !== 'archived',
      );
    const byHost = new Map<string, Array<{ review: ReviewRecord; ref: ItemRef }>>();
    for (const review of live) {
      const parsed = this.hosts.parseUrl(review.url);
      if (!parsed) continue;
      const entries = byHost.get(parsed.host) ?? [];
      entries.push({ review, ref: { ...parsed, kind: 'pr' } });
      byHost.set(parsed.host, entries);
    }
    for (const [hostId, entries] of byHost) {
      const host = this.hosts.get(hostId);
      if (!host || (this.limitedUntil.get(hostId) ?? 0) > Date.now()) continue;
      const submits = new Map(
        entries.map(({ review }) => [review.sessionId, this.reviews.submits(review.sessionId)]),
      );
      let reads;
      try {
        reads = await host.fetchItems(entries.map((entry) => entry.ref));
      } catch (error) {
        if (error instanceof RateLimitError) this.limitedUntil.set(hostId, error.until);
        this.log(`review poll of ${host.displayName} failed: ${(error as Error).message}`);
        continue;
      }
      for (const { review, ref } of entries) {
        const read = reads.get(itemKey(ref));
        try {
          if (read instanceof RateLimitError) this.limitedUntil.set(hostId, read.until);
          if (read instanceof Error) throw read;
          if (read && read !== 'missing' && read.kind === 'pr') {
            await this.follow(review, read, submits.get(review.sessionId) ?? 0);
            if (read.detail.state === 'merged') this.readMerged.add(review.sessionId);
          }
          await this.reviews.moveToHead(review.sessionId);
        } catch (error) {
          this.log(`review poll of ${review.url} failed: ${(error as Error).message}`);
        }
        try {
          await this.tellNewHead(review.sessionId);
        } catch (error) {
          this.log(`review poll of ${review.url} failed: ${(error as Error).message}`);
        }
      }
    }
  }

  /**
   * Brings the review `review` up to date with the read `read` of its pull request, taken when
   * `submits` Submits of the review had ended.
   */
  private async follow(
    review: ReviewRecord,
    read: PullRequestSnapshot,
    submits: number,
  ): Promise<void> {
    const { detail } = read;
    // Commit ids of the host go into git command lines.
    const commit = (value: string | null | undefined) =>
      value && isCommitId(value) ? value : null;
    const reviewed = commit(detail.viewerReviewCommit);
    const newReview =
      reviewed !== null &&
      reviewed !== review.reviewedHead &&
      !(
        review.reviewedHead &&
        (await isAncestor(review.mainCheckout, reviewed, review.reviewedHead))
      );
    const fetched = newReview && (await this.reviews.ensureCommit(review, reviewed));
    const head = commit(detail.headRefOid);
    await this.reviews.inTurn(review.sessionId, async () => {
      const current = this.store.review(review.sessionId);
      if (!current) return;
      const patch: Partial<ReviewRecord> = {};
      if (read.title !== current.title) patch.title = read.title;
      if (detail.state !== current.state) patch.state = detail.state;
      // The lines of the host threads are at the head of the read; the repin stores them.
      const sameHead = head === current.head;
      if (sameHead && JSON.stringify(detail.threads) !== JSON.stringify(current.hostThreads))
        patch.hostThreads = detail.threads;
      // A Submit after the read stored a newer pending review and review commit.
      const readIsNewer = this.reviews.submits(review.sessionId) === submits;
      const pending = detail.viewerHasPendingReview ?? current.pendingReview;
      if (readIsNewer && pending !== current.pendingReview) patch.pendingReview = pending;
      if (readIsNewer && newReview && current.reviewedHead === review.reviewedHead) {
        patch.reviewedHead = reviewed;
        if (fetched)
          await this.reviews
            .pinNow(current, reviewRefs(current.sessionId).reviewed, reviewed)
            .catch(() => {});
      }
      if (Object.keys(patch).length === 0) return;
      this.store.updateReview(review.sessionId, patch);
      this.notifier.changed('reviews', review.sessionId);
      if (patch.title !== undefined) this.notifier.changed('sessions');
    });
    const open = detail.state === 'open' || detail.state === 'draft';
    const baseTip = commit(detail.baseRefOid);
    if (open && head && head !== review.head)
      await this.repin(review, head, baseTip, detail.baseRefName, detail.threads);
    else if (open && head === review.head && baseTip)
      await this.retarget(review, baseTip, detail.baseRefName);
  }

  /**
   * Pins the merge base of the pinned head with `baseTip`, the tip of the base branch
   * `baseRefName`, when the base branch or that merge base changed. The drafts and proposals
   * whose lines left the diff turn outdated.
   */
  private async retarget(review: ReviewRecord, baseTip: string, baseRefName: string) {
    const { sessionId, mainCheckout, head } = review;
    if (!(await fetchCommits(mainCheckout, [baseTip], this.fetchTimeoutMs))) {
      this.log(`could not fetch the base ${baseTip} of ${review.url}; the next poll tries again`);
      return;
    }
    const base = await mergeBase(mainCheckout, head, baseTip);
    if (!base) {
      this.log(`the head ${head} of ${review.url} has no commit in common with its base`);
      return;
    }
    if (base === review.base && baseRefName === review.baseRefName) return;
    const changed = await pinnedDiffChanges(
      mainCheckout,
      { base: review.base, head },
      { base, head },
    );
    const moved = await this.reviews.inTurn(sessionId, async () => {
      const current = this.store.review(sessionId);
      // Another poll moved the pins first.
      if (!current || current.head !== head || current.base !== review.base) return false;
      // An archived session pins nothing.
      if (!(await this.reviews.pinNow(current, reviewRefs(sessionId).base, base))) return false;
      this.store.updateReview(sessionId, { base, baseRefName });
      this.clearReviewed(sessionId, changed);
      await this.reviews.outdateOutsideDiffNow(sessionId);
      return true;
    });
    if (moved) this.notifier.changed('reviews', sessionId);
  }

  private clearReviewed(sessionId: string, paths: Iterable<string>): void {
    const root = this.store.getSession(sessionId)?.cwd;
    if (root) for (const path of paths) this.store.setReviewed(sessionId, root, path, false);
  }

  /**
   * Pins `head` as the new head of the review `review`, with its merge base with `baseTip`, or
   * with the pinned merge base when the host gave no base tip, and stores `hostThreads`, the
   * host threads at that head.
   */
  private async repin(
    review: ReviewRecord,
    head: string,
    baseTip: string | null,
    baseRefName: string,
    hostThreads: HostReviewThread[],
  ): Promise<void> {
    const { sessionId, mainCheckout } = review;
    const wanted = baseTip ? [head, baseTip] : [head];
    if (!(await fetchCommits(mainCheckout, wanted, this.fetchTimeoutMs))) {
      this.log(`could not fetch the new head ${head} of ${review.url}; the next poll tries again`);
      return;
    }
    const base = await mergeBase(mainCheckout, head, baseTip ?? review.base);
    if (!base) {
      this.log(`the new head ${head} of ${review.url} has no commit in common with its base`);
      return;
    }
    const changed = await pinnedDiffChanges(mainCheckout, review, { base, head });
    const moved = await this.reviews.inTurn(sessionId, async () => {
      const current = this.store.review(sessionId);
      // Another poll moved the pins first.
      if (!current || current.head !== review.head) return false;
      const refs = reviewRefs(sessionId);
      // An archived session pins nothing.
      if (!(await this.reviews.pinNow(current, `${refs.seen}${current.head}`, current.head)))
        return false;
      await this.reviews.pinNow(current, refs.base, base);
      await this.reviews.pinNow(current, refs.head, head);
      this.store.updateReview(sessionId, {
        head,
        base,
        hostThreads,
        ...(baseTip ? { baseRefName } : {}),
      });
      this.clearReviewed(sessionId, changed);
      return true;
    });
    if (!moved) return;
    await this.reviews.moveToHead(sessionId);
    this.notifier.changed('reviews', sessionId);
  }

  /**
   * Tells the review session of the session `sessionId` that the pinned head moved, unless it
   * heard of that head. When its agent does not take the message, a later poll tries again.
   */
  private async tellNewHead(sessionId: string): Promise<void> {
    const review = this.store.review(sessionId);
    if (!review || review.notifiedHead === review.head) return;
    if (review.state === 'merged' || review.state === 'closed') return;
    if (this.store.getSession(sessionId)?.state === 'archived') return;
    if (this.telling.has(sessionId)) return;
    await this.sessions.refreshAgents();
    if (!this.sessions.takesMessage(sessionId, NEW_HEAD_PURPOSE)) return;
    const { head } = review;
    const message = reviewNewHeadMessage(pullRequestOf(review), review.notifiedHead, head);
    this.telling.add(sessionId);
    const told = this.sessions
      .deliverToAgent(sessionId, message, {
        label: { from: 'sessionhub', purpose: NEW_HEAD_PURPOSE },
        ready: () => {
          const now = this.store.review(sessionId);
          const open = now?.state !== 'merged' && now?.state !== 'closed';
          return open && now?.head === head && now.notifiedHead !== head;
        },
      })
      .then((sent) => {
        if (sent && this.store.review(sessionId))
          this.store.updateReview(sessionId, { notifiedHead: head });
      })
      .finally(() => this.telling.delete(sessionId));
    // A delivery that takes long must not hold the poll of the other reviews.
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, NEW_HEAD_WAIT_MS);
    });
    await Promise.race([told, late]);
    clearTimeout(timer);
  }
}

const NEW_HEAD_PURPOSE = 'a new commit on the pull request';

/** How long the poller waits for the delivery of a new-head message. */
const NEW_HEAD_WAIT_MS = 2000;

/** True when the commit `ancestor` is an ancestor of the commit `of`, or the same commit. */
async function isAncestor(root: string, ancestor: string, of: string): Promise<boolean> {
  return (await tryGit(root, ['merge-base', '--is-ancestor', ancestor, of])) !== null;
}
