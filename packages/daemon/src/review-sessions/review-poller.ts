import type { Config, HostReview, HostReviewThread, ReviewHostData } from '@sessionhub/protocol';
import { fetchCommits, isCommitId, mergeBase } from '../git/git.ts';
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
import { approvalsAfter } from './approval.ts';
import type { AutomaticReviewer } from './automatic-review.ts';
import { marksAfterRead, resolvedThreadsAfter, withReopened } from './concerns.ts';
import { withFoundUpdates } from './author-update.ts';
import { afterReview, isOwnAutoreview, type Following } from './following.ts';
import { pinnedDiffChanges, reviewedBaseOf, reviewRefs, type Pins } from './pinned-diff.ts';
import { remindersAfter } from './reminder.ts';
import { withRoundPoints } from './points.ts';
import { roundsAfter } from './rounds.ts';
import type { ReviewFollower } from './review-follower.ts';
import { REVIEW_FETCH_TIMEOUT_MS, type ReviewSessionService } from './review-session-service.ts';

const MINUTE = 60_000;

/** The number of a read, and how many writes of the review had ended when it began. */
interface ReadStart {
  read: number;
  writes: number;
}

export interface ReviewPollerDeps {
  store: Store;
  sessions: SessionService;
  notifier: Notifier;
  hosts: HostRegistry;
  reviews: ReviewSessionService;
  config: () => Config;
  follower: ReviewFollower;
  /** What sends reviews for the owner. */
  senders: AutomaticReviewer[];
  fetchTimeoutMs?: number;
  /** How long `read` waits for the host at most. */
  readWaitMs?: number;
  /** Where a failure of the poll goes. */
  log?: (line: string) => void;
}

/**
 * Follows the pull request of each review session that is not archived: its state, title,
 * host threads, comments and reviews, the owner's pending review, and new commits.
 */
export class ReviewPoller {
  private readonly store: Store;
  private readonly sessions: SessionService;
  private readonly notifier: Notifier;
  private readonly hosts: HostRegistry;
  private readonly reviews: ReviewSessionService;
  private readonly config: () => Config;
  private readonly follower: ReviewFollower;
  private readonly senders: AutomaticReviewer[];
  private readonly fetchTimeoutMs: number;
  private readonly readWaitMs: number;
  private readonly log: (line: string) => void;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private readonly reading = new Set<Promise<void>>();
  private stopped = false;
  private lastPoll = 0;
  /** When each host takes requests again after its rate limit, by host id. */
  private readonly limitedUntil = new Map<string, number>();
  /** When this daemon run last read each merged or closed pull request, by session id. */
  private readonly endedReads = new Map<string, number>();
  private readsStarted = 0;
  /** The number of the newest read that each review took, by session id. */
  private readonly takenRead = new Map<string, number>();

  constructor(options: ReviewPollerDeps) {
    this.store = options.store;
    this.sessions = options.sessions;
    this.notifier = options.notifier;
    this.hosts = options.hosts;
    this.reviews = options.reviews;
    this.config = options.config;
    this.follower = options.follower;
    this.senders = options.senders;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? REVIEW_FETCH_TIMEOUT_MS;
    this.readWaitMs = options.readWaitMs ?? READ_WAIT_MS;
    this.log = options.log ?? ((line) => process.stderr.write(`${line}\n`));
  }

  /** While GitHub is on, polls at its live interval, and ended pull requests at its idle one. */
  start(): void {
    this.timer = setInterval(() => {
      const github = this.config().hosts.github;
      if (!github.enabled) return;
      const isLive = Date.now() - this.lastPoll >= github.liveIntervalMinutes * MINUTE;
      void this.run(isLive ? 'all' : 'ended');
    }, MINUTE);
    this.timer.unref();
  }

  /** Stops the polls, and resolves when each poll and read that runs ends. A later one does nothing. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.all([this.running, ...this.reading]);
  }

  /**
   * Reads the pull request of each review session that is not archived, and brings its review
   * up to date. A merged or closed one is read at the idle interval, and not after seven days.
   * On a new head, it pins the new head and its merge base, keeps the old head pinned, clears the
   * reviewed marks of the files whose diff changed, moves the comments, and tells the review
   * session once. A failed fetch keeps the old pins until the next poll. A failure of one host or
   * one pull request does not stop the others, and the poll never rejects. A poll that starts
   * while one runs gives that one.
   */
  poll(): Promise<void> {
    return this.run('all');
  }

  private run(which: 'all' | 'ended'): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.running ??= this.pollNow(which).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async pollNow(which: 'all' | 'ended'): Promise<void> {
    if (which === 'all') this.lastPoll = Date.now();
    const due = this.live();
    await this.readAll(which === 'all' ? due : due.filter(({ endedAt }) => endedAt !== null));
  }

  /**
   * Reads the pull request of the review session `sessionId` now, also a merged one. It never
   * rejects, and it can resolve before the review is up to date: the read failed, or the host
   * is slow and the read goes on.
   */
  async read(sessionId: string): Promise<void> {
    const review = this.store.review(sessionId);
    if (this.stopped || !review) return;
    const reading = this.readAll([review]).finally(() => this.reading.delete(reading));
    this.reading.add(reading);
    await atMost(reading, this.readWaitMs);
  }

  /**
   * Reads the pull request of the review session `sessionId` now. Resolves to the tip of its base
   * branch, or to null when the stored review is not up to date with the read. It tells neither
   * the agent nor the owner. Rejects when the host does not answer.
   */
  async refresh(sessionId: string): Promise<string | null> {
    const review = this.store.review(sessionId);
    const ref = review && this.hosts.parseUrl(review.url);
    const host = ref && this.hosts.get(ref);
    if (this.stopped || !host || (this.limitedUntil.get(ref.host) ?? 0) > Date.now()) return null;
    const start = { read: ++this.readsStarted, writes: this.reviews.writes(sessionId) };
    const item: ItemRef = { ...ref, kind: 'pr' };
    const read = (await host.fetchItems([item], true)).get(itemKey(item));
    if (read instanceof Error) throw read;
    if (!read || read === 'missing' || read.kind !== 'pr') return null;
    await this.follow(review, read, start, host.viewer());
    const now = this.store.review(sessionId);
    const { headRefOid, baseRefName, baseRefOid } = read.detail;
    const isTaken =
      this.takenRead.get(sessionId) === start.read &&
      this.reviews.writes(sessionId) === start.writes;
    if (!now || !isTaken || now.head !== headRefOid || now.baseRefName !== baseRefName) return null;
    if (!baseRefOid || !isCommitId(baseRefOid)) return null;
    const base = await mergeBase(now.mainCheckout, now.head, baseRefOid);
    return base === now.base ? baseRefOid : null;
  }

  private live(): ReviewRecord[] {
    return this.store
      .reviews()
      .filter(
        (review) =>
          this.isDue(review) && this.store.getSession(review.sessionId)?.state !== 'archived',
      );
  }

  /** Whether the next poll reads the review. An open one is always due. */
  private isDue({ sessionId, endedAt }: ReviewRecord): boolean {
    if (endedAt === null) return true;
    const idle = this.config().hosts.github.idleIntervalMinutes * MINUTE;
    const now = Date.now();
    return (
      now - endedAt < LATE_COMMENTS_MS &&
      now - (this.endedReads.get(sessionId) ?? -Infinity) >= idle
    );
  }

  private async readAll(live: ReviewRecord[]): Promise<void> {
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
      const number = ++this.readsStarted;
      const starts = new Map(
        entries.map(({ review: { sessionId } }) => [
          sessionId,
          { read: number, writes: this.reviews.writes(sessionId) },
        ]),
      );
      let reads;
      try {
        reads = await host.fetchItems(
          entries.map((entry) => entry.ref),
          true,
        );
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
            await this.follow(review, read, starts.get(review.sessionId)!, host.viewer());
          }
          await this.reviews.moveToHead(review.sessionId);
        } catch (error) {
          this.log(`review poll of ${review.url} failed: ${(error as Error).message}`);
        }
        try {
          // A delivery that takes long must not hold the poll of the other reviews.
          await atMost(this.follower.tell(review.sessionId), TELL_WAIT_MS);
          this.follower.announce(review.sessionId);
          // A review can take long too, and it reads the pull request itself.
          for (const sender of this.senders) void sender.run(review.sessionId);
        } catch (error) {
          this.log(`review poll of ${review.url} failed: ${(error as Error).message}`);
        }
      }
    }
  }

  /**
   * Brings the review `review` up to date with the read `read` of its pull request, which began
   * at `start`, unless the review took a later read. `viewer` is the login of the owner.
   */
  private async follow(
    review: ReviewRecord,
    read: PullRequestSnapshot,
    start: ReadStart,
    viewer: string | null,
  ): Promise<void> {
    const { detail } = read;
    // Commit ids of the host go into git command lines.
    const commit = (value: string | null | undefined) =>
      value && isCommitId(value) ? value : null;
    const listed = detail.viewerReviews ?? [];
    const newest = newestReview(review, read);
    const reviewed = commit(newest?.commitOid);
    const newReview = reviewed !== null && hasNewReview(review, read, viewer);
    const fetched = newReview && (await this.reviews.ensureCommit(review, reviewed));
    const head = commit(detail.headRefOid);
    const open = detail.state === 'open' || detail.state === 'draft';
    const baseTip = commit(detail.baseRefOid);
    const merge = detail.state === 'merged' ? commit(read.status.mergeCommitOid) : null;
    const waitsForBase =
      open &&
      baseTip !== null &&
      (head === review.head || newReview) &&
      !(await fetchCommits(review.mainCheckout, [baseTip], this.fetchTimeoutMs));
    if (waitsForBase)
      this.log(`could not fetch the base ${baseTip} of ${review.url}; the next poll tries again`);
    const nextBase = await this.reviews.inTurn(review.sessionId, async () => {
      const current = this.store.review(review.sessionId);
      if (!current || this.superseded(review.sessionId, start)) return;
      this.takenRead.set(review.sessionId, start.read);
      const previous =
        detail.state === 'closed' &&
        current.state === 'closed' &&
        (!detail.closedAt ||
          !current.hostData.closedAt ||
          current.hostData.closedAt === detail.closedAt)
          ? current.hostData.baseAtClosure
          : undefined;
      const tip = commit(previous?.tip) ?? baseTip;
      const baseRefName = previous?.name ?? detail.baseRefName;
      const sameHead = head === current.head;
      const openBase =
        open && sameHead && tip && !waitsForBase
          ? await mergeBase(current.mainCheckout, head, tip)
          : null;
      if (open && sameHead && tip && !waitsForBase && !openBase)
        this.log(`the head ${head} of ${review.url} has no commit in common with its base`);
      const checkApproval =
        !open &&
        !current.isOwn &&
        [...listed, ...current.hostData.sentReviews].some(({ state }) => state === 'approved');
      const verified = head && head === current.hostData.headRefOid ? previous?.mergeBase : null;
      const openTarget =
        tip || baseRefName !== current.baseRefName
          ? { name: baseRefName, mergeBase: openBase }
          : current.hostData.openTarget;
      const target = open
        ? openTarget
          ? { openTarget }
          : {}
        : {
            baseAtClosure: {
              name: baseRefName,
              tip,
              mergeBase:
                verified ??
                (checkApproval ? await this.closingBase(current, head, tip, merge) : null),
            },
          };
      // After a merge, the base branch holds the pull request, so its tip gives no merge base.
      const reviewTip = newReview && detail.state !== 'merged' ? tip : null;
      const waits = open
        ? waitsForBase
        : reviewTip &&
          !(await fetchCommits(current.mainCheckout, [reviewTip], this.fetchTimeoutMs));
      const sameBranch = baseRefName === current.baseRefName;
      const patch: Partial<ReviewRecord> = {};
      if (read.title !== current.title) patch.title = read.title;
      if (detail.state !== current.state) patch.state = detail.state;
      if (open !== (current.endedAt === null)) patch.endedAt = open ? null : Date.now();
      // A write after the read stored something that the read does not have.
      const readIsNewer = this.reviews.writes(review.sessionId) === start.writes;
      if (readIsNewer && !open) this.endedReads.set(review.sessionId, Date.now());
      else this.endedReads.delete(review.sessionId);
      const hostData: ReviewHostData = {
        viewer: viewer ?? current.hostData.viewer,
        headRefOid: head ?? current.hostData.headRefOid ?? current.head,
        ...target,
        comments: detail.comments,
        reviews: detail.reviews.filter(
          ({ author, state }) => author.login !== viewer && state !== 'pending',
        ),
        sentReviews: listed,
        reviewRequest: detail.viewerReviewRequest ?? null,
        readyAt: detail.readyAt ?? null,
        closedAt: detail.closedAt ?? null,
        // Without an answer about the last push, a missing review can be the one of the owner.
        headNeedsApproval:
          detail.reviewDecision === 'review_required' && detail.lastPushApproval !== false,
      };
      if (readIsNewer && JSON.stringify(hostData) !== JSON.stringify(current.hostData))
        patch.hostData = hostData;
      else if (!readIsNewer) {
        const { baseAtClosure: _closed, openTarget: _open, ...stored } = current.hostData;
        patch.hostData = {
          ...stored,
          headRefOid: head ?? stored.headRefOid ?? current.head,
          ...target,
        };
      }
      // The lines of the host threads are at the head of the read; the repin stores them. No
      // repin follows once the pull request is merged or closed.
      const threads = sameHead ? detail.threads : atPinnedLines(detail.threads, current);
      if (
        readIsNewer &&
        (sameHead || !open) &&
        JSON.stringify(threads) !== JSON.stringify(current.hostThreads)
      ) {
        patch.hostThreads = threads;
        patch.concernMarks = marksAfterRead(current, threads);
        const following = this.followingOf(review.sessionId);
        const concerns = withReopened(following.concerns, threads);
        const resolvedThreads = resolvedThreadsAfter(
          following.resolvedThreads,
          threads,
          hostData.viewer,
        );
        if (concerns !== following.concerns || resolvedThreads !== following.resolvedThreads)
          patch.following = {
            ...following,
            concerns,
            ...(resolvedThreads ? { resolvedThreads } : {}),
          };
      }
      const pending = detail.viewerHasPendingReview ?? current.pendingReview;
      if (readIsNewer && pending !== current.pendingReview) patch.pendingReview = pending;
      const isNew = readIsNewer && newReview && !waits && hasNewReview(current, read, viewer);
      if (isNew && reviewed !== current.reviewedHead) patch.reviewedHead = reviewed;
      if (isNew && fetched)
        await this.reviews
          .pinNow(current, reviewRefs(current.sessionId).reviewed, reviewed)
          .catch(() => {});
      const covered = isNew ? newest!.id : coveredBy(current, viewer);
      if (readIsNewer && covered !== current.coveredReview) patch.coveredReview = covered;
      const reviewOfRead = isNew
        ? { ...current, reviewedHead: reviewed, reviewedBase: null }
        : current;
      let reviewedBase = (await reviewedBaseOf(reviewOfRead)) ?? reviewOfRead.reviewedBase;
      let baseMoved = !sameBranch;
      if (isNew && reviewTip && sameBranch) {
        const { mainCheckout, base } = current;
        reviewedBase = (await mergeBase(mainCheckout, reviewed, reviewTip)) ?? reviewTip;
        // The base branch took commits that the pull request had at the pinned head.
        baseMoved = (await mergeBase(mainCheckout, current.head, reviewTip)) !== base;
      }
      // Nothing says which base the owner saw. Without a difference to its base, the review
      // covers no file, so each file of the pull request counts as changed.
      if (isNew && baseMoved) reviewedBase = reviewed;
      if (reviewedBase !== current.reviewedBase) patch.reviewedBase = reviewedBase;
      if (isNew) {
        const following = patch.following ?? this.followingOf(review.sessionId);
        const reviewedCode = reviewed === current.head ? following.code : reviewed;
        const reviewedBaseRef = sameBranch ? current.baseRefName : null;
        patch.following = afterReview(following, { reviewedCode, reviewedBaseRef });
      }
      const { approvals, reminders, rounds } = current.following;
      const automatic = [...approvals, ...reminders, ...rounds];
      if (readIsNewer && automatic.some(({ reviewId }) => reviewId === null)) {
        const following = patch.following ?? this.followingOf(review.sessionId);
        patch.following = withRoundPoints({
          ...following,
          ...automaticReviews(current, listed),
        });
      }
      if (patch.hostData && current.following.sentUpdates.length > 0) {
        const following = patch.following ?? this.followingOf(review.sessionId);
        patch.following = withFoundUpdates(following, patch.hostData);
      }
      const { submitted } = current.following;
      if (
        readIsNewer &&
        submitted &&
        (isNew ||
          covered === null ||
          read.viewerReviewIds.includes(submitted.id) ||
          (patch.following ?? current.following).approvals.some(
            ({ reviewId, supersedes }) =>
              supersedes === submitted.id &&
              listed.some(({ id, state }) => id === reviewId && state === 'approved'),
          ))
      ) {
        patch.following = { ...(patch.following ?? this.followingOf(review.sessionId)) };
        delete patch.following.submitted;
      }
      if (Object.keys(patch).length > 0) this.store.updateReview(review.sessionId, patch);
      this.reviews.closeRounds(review.sessionId);
      const tied = this.reviews.tieDiscussionsNow(review.sessionId);
      if (Object.keys(patch).length === 0 && !tied) return openBase;
      this.notifier.changed('reviews', review.sessionId);
      if (patch.title !== undefined || patch.state !== undefined) this.notifier.changed('sessions');
      return openBase;
    });
    // The pins still tell the next poll that the base moved before the review.
    if (waitsForBase || nextBase === undefined) return;
    if (open && head && head !== review.head)
      await this.repin(review, head, baseTip, detail.baseRefName, detail.threads, start);
    else if (nextBase) await this.retarget(review, nextBase, detail.baseRefName, start);
  }

  private async closingBase(
    review: ReviewRecord,
    head: string | null,
    baseTip: string | null,
    merge: string | null,
  ) {
    const tip = merge ?? baseTip;
    if (!head || !tip) return null;
    const { mainCheckout } = review;
    if (!(await fetchCommits(mainCheckout, [tip], this.fetchTimeoutMs))) return null;
    // The first parent is the target just before the pull request landed.
    return mergeBase(mainCheckout, head, merge ? `${merge}^1` : tip);
  }

  /** What the store has now: the agent and a notification can change it during a turn. */
  private followingOf(sessionId: string): Following {
    return this.store.review(sessionId)!.following;
  }

  private superseded(sessionId: string, start: ReadStart): boolean {
    return (this.takenRead.get(sessionId) ?? 0) > start.read;
  }

  /**
   * Pins the merge base `base` when the target branch or merge base changed. Drafts and
   * proposals whose lines left the diff turn outdated.
   */
  private async retarget(
    review: ReviewRecord,
    base: string,
    baseRefName: string,
    start: ReadStart,
  ) {
    const { sessionId, mainCheckout, head } = review;
    if (base === review.base && baseRefName === review.baseRefName) return;
    const changed = await pinnedDiffChanges(
      mainCheckout,
      { base: review.base, head },
      { base, head },
    );
    const moved = await this.reviews.inTurn(sessionId, async () => {
      const current = this.store.review(sessionId);
      // Another read moved the pins first, or knows more.
      if (!current || current.head !== head || current.base !== review.base) return false;
      if (this.superseded(sessionId, start)) return false;
      // An archived session pins nothing.
      if (!(await this.reviews.pinNow(current, reviewRefs(sessionId).base, base))) return false;
      const following = { ...this.followingOf(sessionId), ...codeAfter(changed, { base, head }) };
      this.store.updateReview(sessionId, { base, baseRefName, following });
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
   * host threads at that head, from the read that began at `start`.
   */
  private async repin(
    review: ReviewRecord,
    head: string,
    baseTip: string | null,
    baseRefName: string,
    hostThreads: HostReviewThread[],
    start: ReadStart,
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
      // Another read moved the pins first, or knows more.
      if (!current || current.head !== review.head) return false;
      if (this.superseded(sessionId, start)) return false;
      const refs = reviewRefs(sessionId);
      // An archived session pins nothing.
      if (!(await this.reviews.pinNow(current, `${refs.seen}${current.head}`, current.head)))
        return false;
      await this.reviews.pinNow(current, refs.base, base);
      await this.reviews.pinNow(current, refs.head, head);
      const following = {
        ...this.followingOf(sessionId),
        ...codeAfter(changed, { base, head }),
        headAt: Date.now(),
      };
      // The owner can review a new head on the host before sessionhub pins it.
      if (current.reviewedHead === head) following.reviewedCode = following.code;
      const threads =
        this.reviews.writes(sessionId) === start.writes
          ? hostThreads
          : withStoredWrites(hostThreads, current, (threadId) =>
              this.reviews.resolvedSince(sessionId, threadId, start.writes),
            );
      const concerns = withReopened(following.concerns, threads);
      const resolvedThreads = resolvedThreadsAfter(
        following.resolvedThreads,
        threads,
        current.hostData.viewer,
      );
      this.store.updateReview(sessionId, {
        head,
        base,
        hostData: { ...current.hostData, openTarget: { name: baseRefName, mergeBase: base } },
        following: {
          ...following,
          concerns,
          ...(resolvedThreads ? { resolvedThreads } : {}),
        },
        hostThreads: threads,
        concernMarks: marksAfterRead(current, threads),
        ...(baseTip ? { baseRefName } : {}),
      });
      this.reviews.tieDiscussionsNow(sessionId);
      this.clearReviewed(sessionId, changed);
      return true;
    });
    if (!moved) return;
    await this.reviews.moveToHead(sessionId);
    this.notifier.changed('reviews', sessionId);
  }
}

/** How long the poller waits for the delivery of a message to the agent. */
const TELL_WAIT_MS = 2000;

const READ_WAIT_MS = 5000;

/** How long the poller reads a merged or closed pull request for late comments. */
const LATE_COMMENTS_MS = 7 * 24 * 60 * MINUTE;

/** Resolves when `work` ends, or after `ms` milliseconds while `work` goes on. */
async function atMost(work: Promise<void>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  await Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** `Following.code` after the pins moved to `pins`, or nothing when no file of `changed` did. */
const codeAfter = (changed: Set<string>, { base, head }: Pins) =>
  changed.size > 0 ? { code: `${base}..${head}` } : {};

/** The threads of a read at another head, with the lines that they have at the pinned one. */
function atPinnedLines(threads: HostReviewThread[], pinned: ReviewRecord): HostReviewThread[] {
  const stored = new Map(pinned.hostThreads.map((thread) => [thread.id, thread]));
  return threads.map((thread) => {
    const { line, startLine, outdated } = stored.get(thread.id) ?? {
      line: null,
      startLine: null,
      outdated: true,
    };
    return { ...thread, line, startLine, outdated };
  });
}

/** `threads` of a read with the stored replies, and with the stored state where `isWritten`. */
function withStoredWrites(
  threads: HostReviewThread[],
  stored: ReviewRecord,
  isWritten: (threadId: string) => boolean,
) {
  const byId = new Map(stored.hostThreads.map((thread) => [thread.id, thread]));
  return threads.map((thread) => {
    const kept = byId.get(thread.id);
    if (!kept) return thread;
    const has = new Set(thread.comments.map(({ id }) => id));
    const missing = kept.comments.filter(({ id }) => !has.has(id));
    const { resolved, resolvedBy = null } = isWritten(thread.id) ? kept : thread;
    return { ...thread, resolved, resolvedBy, comments: [...thread.comments, ...missing] };
  });
}

/** `coveredReview` of `review`, or null when the owner now has another account, `viewer`. */
function coveredBy({ coveredReview, hostData }: ReviewRecord, viewer: string | null) {
  const before = hostData.viewer;
  return before !== null && viewer !== null && before !== viewer ? null : coveredReview;
}

/** What sessionhub sent for the owner in `review`, after the host listed the reviews `listed`. */
const automaticReviews = ({ following }: ReviewRecord, listed: HostReview[]) => ({
  approvals: approvalsAfter(following.approvals, listed),
  reminders: remindersAfter(following.reminders, listed),
  rounds: roundsAfter(following.rounds, listed),
});

/** The newest review in the read `read` that the owner sent, and not sessionhub on its own. */
function newestReview(review: ReviewRecord, { detail }: PullRequestSnapshot) {
  if (isOwnAutoreview(review)) return undefined;
  const listed = detail.viewerReviews ?? [];
  const { approvals, reminders, rounds } = automaticReviews(review, listed);
  const automatic = new Set(
    [...approvals, ...reminders, ...rounds].map(({ reviewId }) => reviewId),
  );
  return listed.findLast(({ id }) => !automatic.has(id));
}

/**
 * True when the newest review of the owner, `viewer`, in the read `read` of the host is newer than
 * the one that the review `review` covers. False for a read that is older than the last Submit.
 */
function hasNewReview(
  review: ReviewRecord,
  read: PullRequestSnapshot,
  viewer: string | null,
): boolean {
  const newest = newestReview(review, read);
  if (!newest) return false;
  const covered = coveredBy(review, viewer);
  if (covered === null) return true;
  const order = read.viewerReviewIds;
  return order.includes(covered) && order.indexOf(newest.id) > order.indexOf(covered);
}
