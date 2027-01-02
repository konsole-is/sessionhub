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
import {
  afterReview,
  discussion,
  isOwnAutoreview,
  ownApproval,
  reviewsByClosure,
  type Following,
} from './following.ts';
import { authorThreadKeys } from './new-comments.ts';
import { pinnedDiffChanges, reviewedBaseOf, reviewRefs, type Pins } from './pinned-diff.ts';
import { remindersAfter } from './reminder.ts';
import { withRoundPoints } from './points.ts';
import { heardOf, reviewEvents } from './review-events.ts';
import { feedbackAtClosure } from './review-phases.ts';
import { roundsAfter } from './rounds.ts';
import type { ReviewFollower } from './review-follower.ts';
import { REVIEW_FETCH_TIMEOUT_MS, type ReviewSessionService } from './review-session-service.ts';

const MINUTE = 60_000;

// Commit ids of the host go into git command lines.
const commit = (value: string | null | undefined) => (value && isCommitId(value) ? value : null);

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
  private readonly refreshing = new Map<number, Promise<void>>();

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
    return (await this.refreshWithRevision(sessionId))?.baseTip ?? null;
  }

  /** As `refresh`. Call `isCurrent` in the review turn that saves the result. */
  async refreshWithRevision(sessionId: string) {
    const review = this.store.review(sessionId);
    const ref = review && this.hosts.parseUrl(review.url);
    const host = ref && this.hosts.get(ref);
    if (this.stopped || !host || (this.limitedUntil.get(ref.host) ?? 0) > Date.now()) return null;
    const start = { read: ++this.readsStarted, writes: this.reviews.writes(sessionId) };
    const item: ItemRef = { ...ref, kind: 'pr' };
    const read = (await host.fetchItems([item], true)).get(itemKey(item));
    if (read instanceof Error) throw read;
    if (!read || read === 'missing' || read.kind !== 'pr') return null;
    const updating = this.follow(review, read, start, host.viewer());
    this.refreshing.set(start.read, updating);
    await updating.finally(() => this.refreshing.delete(start.read));
    const now = this.store.review(sessionId);
    const { headRefOid, baseRefName, baseRefOid } = read.detail;
    const isCurrent = () =>
      this.takenRead.get(sessionId) === start.read &&
      this.reviews.writes(sessionId) === start.writes;
    if (!now || !isCurrent() || now.head !== headRefOid || now.baseRefName !== baseRefName)
      return null;
    if (!baseRefOid || !isCommitId(baseRefOid)) return null;
    const base = await mergeBase(now.mainCheckout, now.head, baseRefOid);
    return base === now.base ? { baseTip: baseRefOid, isCurrent } : null;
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
    const deferred: Promise<void>[] = [];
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
      }
      for (const { review, ref } of entries) {
        const start = starts.get(review.sessionId)!;
        if (!reads && !this.superseded(review.sessionId, start)) continue;
        const read = reads?.get(itemKey(ref));
        try {
          if (read instanceof RateLimitError) this.limitedUntil.set(hostId, read.until);
          if (read instanceof Error) throw read;
          if (read && read !== 'missing' && read.kind === 'pr')
            await this.follow(review, read, start, host.viewer());
        } catch (error) {
          this.log(`review poll of ${review.url} failed: ${(error as Error).message}`);
          if (!this.superseded(review.sessionId, start)) {
            await this.notify(review);
            continue;
          }
        }
        // A refresh can take over this poll, but only the poll tells the agent about new replies.
        const refresh = this.newerRefresh(review.sessionId, number);
        const delivery = this.finishRead(review, refresh);
        if (refresh) deferred.push(delivery);
        else await delivery;
      }
    }
    await Promise.all(deferred);
  }

  private newerRefresh(sessionId: string, read: number) {
    const latest = this.takenRead.get(sessionId);
    return latest && latest > read && this.refreshing.has(latest) ? latest : undefined;
  }

  private async finishRead(review: ReviewRecord, refresh: number | undefined) {
    while (refresh) {
      try {
        await this.refreshing.get(refresh);
      } catch (error) {
        this.log(`review poll of ${review.url} failed: ${(error as Error).message}`);
      }
      refresh = this.newerRefresh(review.sessionId, refresh);
    }
    try {
      await this.reviews.moveToHead(review.sessionId);
    } catch (error) {
      this.log(`review poll of ${review.url} failed: ${(error as Error).message}`);
    }
    await this.notify(review);
  }

  private async notify(review: ReviewRecord) {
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

  /** A changed target must block approval even while the remote is slow or unreachable. */
  private captureTarget(
    sessionId: string,
    start: ReadStart,
    read: PullRequestSnapshot,
    viewer: string | null,
    head: string | null,
    tip: string | null,
    at: number,
  ) {
    const { state, baseRefName: name, closedAt, threads, viewerReviews = [] } = read.detail;
    return this.reviews.inTurn(sessionId, async () => {
      const current = this.store.review(sessionId);
      if (!current || this.superseded(sessionId, start)) return;
      this.takenRead.set(sessionId, start.read);
      const { hostData, mainCheckout } = current;
      const {
        openTarget,
        baseAtClosure,
        threadResolutionsAtClosure,
        headRefOid: previousHead,
        ...stored
      } = hostData;
      if (state === 'open' || state === 'draft') {
        const headRefOid = head ?? previousHead ?? current.head;
        const changed = headRefOid !== current.head || name !== current.baseRefName;
        if (tip && current.endedAt === null && !changed && openTarget?.mergeBase !== null) {
          const base = await mergeBase(mainCheckout, headRefOid, tip);
          if (base === current.base) return { snapshot: current, checkedBase: base };
        }
        const newest = newestReview(current, viewerReviews);
        const deferredApproval =
          newest?.state === 'approved' &&
          newest.id !== current.following.deferredApproval?.id &&
          hasNewReview(current, read, viewer, viewerReviews, this.store)
            ? { id: newest.id, baseRefName: name, tip }
            : undefined;
        if (
          !deferredApproval &&
          openTarget?.name === name &&
          openTarget.tip === tip &&
          openTarget.mergeBase === null &&
          headRefOid === hostData.headRefOid &&
          current.state === state
        )
          return { snapshot: current };
        this.store.updateReview(sessionId, {
          state,
          endedAt: null,
          ...(deferredApproval && {
            following: { ...this.followingOf(sessionId), deferredApproval },
          }),
          hostData: {
            ...stored,
            headRefOid,
            closedAt: null,
            openTarget: { ...observedTarget(openTarget, name, tip, at), mergeBase: null },
          },
        });
      } else {
        const sameClosure =
          state === current.state &&
          (!closedAt || !hostData.closedAt || hostData.closedAt === closedAt);
        const previous = sameClosure ? baseAtClosure : undefined;
        const saved = sameClosure ? threadResolutionsAtClosure : undefined;
        const unseen = threads.filter(
          ({ id }) => !saved?.[id] && !this.reviews.resolvedSince(sessionId, id, start.writes),
        );
        const headRefOid = head ?? (previous && previousHead);
        const savedHead = previous && (previous.head === undefined ? previousHead : previous.head);
        const ended = closedAt ?? (sameClosure ? hostData.closedAt : null);
        const captured = {
          ...observedTarget(
            previous ?? openTarget,
            previous?.name ?? name,
            previous ? commit(previous.tip) : tip,
            at,
          ),
          head: savedHead ?? head,
          mergeBase: savedHead ? (previous?.mergeBase ?? null) : null,
        };
        if (
          previous &&
          !unseen.length &&
          previous.tip === captured.tip &&
          previous.head === captured.head &&
          headRefOid === previousHead &&
          ended === hostData.closedAt
        )
          return { snapshot: current };
        // GitHub does not say whether a newly reported resolution came before closure.
        const unresolved = new Set<string>();
        for (const { id, resolved } of current.hostThreads) {
          const mark = current.concernMarks[id];
          if (!resolved || (ended != null && mark?.resolved && mark.at > ended)) unresolved.add(id);
        }
        this.store.updateReview(sessionId, {
          state,
          endedAt: sameClosure ? (current.endedAt ?? Date.now()) : Date.now(),
          hostData: {
            ...stored,
            ...(headRefOid && { headRefOid }),
            closedAt: ended,
            baseAtClosure: captured,
            threadResolutionsAtClosure: {
              ...saved,
              ...Object.fromEntries(
                unseen.map(({ id, resolved, resolvedBy }) => [
                  id,
                  unresolved.has(id)
                    ? { resolved: false, resolvedBy: null }
                    : { resolved, resolvedBy },
                ]),
              ),
            },
          },
        });
      }
      this.notifier.changed('reviews', sessionId);
      if (state !== current.state) this.notifier.changed('sessions');
      return { snapshot: this.store.review(sessionId) };
    });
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
    const { sessionId } = review;
    const open = detail.state === 'open' || detail.state === 'draft';
    const baseTip = commit(detail.baseRefOid);
    const merge = detail.state === 'merged' ? commit(read.status.mergeCommitOid) : null;
    const reportedHead = commit(detail.headRefOid);
    const at = Date.now();
    const captured = await this.captureTarget(
      sessionId,
      start,
      read,
      viewer,
      reportedHead,
      baseTip,
      at,
    );
    if (!captured?.snapshot) return;
    const { snapshot, checkedBase } = captured;
    const sentReviews = detail.viewerReviews ?? [];
    const listed = reviewsByClosure(snapshot, sentReviews);
    const approved = listed.findLast(({ state }) => state === 'approved');
    const closure = open ? undefined : snapshot.hostData.baseAtClosure;
    const head = closure ? commit(closure.head) : reportedHead;
    const tip = closure ? commit(closure.tip) : baseTip;
    const baseRefName = closure?.name ?? detail.baseRefName;
    const observed = observedTarget(closure ?? snapshot.hostData.openTarget, baseRefName, tip, at);
    const newest = newestReview(snapshot, listed);
    const reviewed = commit(newest?.commitOid);
    const newReview = reviewed !== null && hasNewReview(snapshot, read, viewer, listed, this.store);
    // After a merge, the base branch holds the pull request, so its tip gives no merge base.
    const reviewTip = newReview && detail.state !== 'merged' ? tip : null;
    // Neither the last poll nor the head's parent proves the target just before a fast-forward.
    const fastForward = merge !== null && merge === head;
    const checkApproval =
      closure &&
      !fastForward &&
      !closure.mergeBase &&
      !snapshot.isOwn &&
      head &&
      [...listed, ...reviewsByClosure(snapshot)].some(({ state }) => state === 'approved');
    const closingTarget = detail.state === 'merged' ? merge : tip;
    const wanted = checkApproval ? closingTarget : open && head === snapshot.head ? tip : reviewTip;
    const commits = wanted && !checkedBase ? [wanted] : [];
    if (checkApproval && head && wanted && head !== wanted) commits.push(head);
    const waits =
      commits.length > 0 &&
      !(await fetchCommits(snapshot.mainCheckout, commits, this.fetchTimeoutMs));
    if (waits)
      this.log(
        `could not fetch ${commits.join(' and ')} for ${review.url}; the next poll tries again`,
      );
    const fetched =
      newReview &&
      !waits &&
      (commits.includes(reviewed) || (await this.reviews.ensureCommit(snapshot, reviewed)));
    const savedBase = fastForward ? null : closure?.mergeBase;
    const closingBase =
      !waits && head && wanted && checkApproval
        ? await mergeBase(snapshot.mainCheckout, head, merge ? `${merge}^1` : wanted)
        : null;
    const deferred = snapshot.following.deferredApproval;
    const retrying =
      newReview && !waits && deferred && deferred.id === approved?.id && deferred.id === newest?.id;
    const branchChanged = retrying && deferred.baseRefName !== baseRefName;
    const originalBase =
      retrying && !branchChanged && (!deferred.tip || deferred.tip !== reviewTip)
        ? deferred.tip && (await mergeBase(snapshot.mainCheckout, reviewed, deferred.tip))
        : undefined;
    const nextBase = await this.reviews.inTurn(sessionId, async () => {
      const current = this.store.review(sessionId);
      if (!current || this.superseded(sessionId, start)) return;
      if (
        closure &&
        (current.state !== snapshot.state ||
          current.hostData.closedAt !== snapshot.hostData.closedAt ||
          current.hostData.baseAtClosure?.head !== closure.head ||
          current.hostData.baseAtClosure?.name !== closure.name ||
          current.hostData.baseAtClosure.tip !== closure.tip)
      )
        return;
      const sameHead = reportedHead === current.head;
      const openBase =
        open && sameHead && tip && !waits
          ? (checkedBase ?? (await mergeBase(current.mainCheckout, reportedHead, tip)))
          : null;
      if (open && sameHead && tip && !waits && !openBase)
        this.log(`the head ${head} of ${review.url} has no commit in common with its base`);
      // A write after the read stored something that the read does not have.
      const readIsNewer = this.reviews.writes(sessionId) === start.writes;
      const sameBranch = baseRefName === current.baseRefName;
      const openTarget =
        sameBranch && openBase === current.base
          ? { name: baseRefName, mergeBase: openBase }
          : { ...observed, mergeBase: openBase };
      const target = closure
        ? {
            threadResolutionsAtClosure: snapshot.hostData.threadResolutionsAtClosure,
            baseAtClosure: {
              ...closure,
              mergeBase: savedBase ?? (readIsNewer ? closingBase : null),
            },
          }
        : { openTarget };
      const patch: Partial<ReviewRecord> = {};
      if (read.title !== current.title) patch.title = read.title;
      if (detail.state !== current.state) patch.state = detail.state;
      if (open !== (current.endedAt === null)) patch.endedAt = open ? null : Date.now();
      if (readIsNewer && !open) this.endedReads.set(sessionId, Date.now());
      else this.endedReads.delete(sessionId);
      const headRefOid =
        reportedHead ?? current.hostData.headRefOid ?? (open ? current.head : null);
      const hostData: ReviewHostData = {
        viewer: viewer ?? current.hostData.viewer,
        ...(headRefOid && { headRefOid }),
        ...target,
        comments: detail.comments,
        reviews: detail.reviews.filter(
          ({ author, state }) => author.login !== viewer && state !== 'pending',
        ),
        sentReviews,
        ...(approved && { confirmedApprovalId: approved.id }),
        ...(current.isOwn && read.verdictOrder?.length && { verdictOrder: read.verdictOrder }),
        ...(current.isOwn &&
          read.textlessVerdicts?.length && { textlessVerdicts: read.textlessVerdicts }),
        ...(current.isOwn &&
          detail.reviewDecision === 'changes_requested' && { changesRequested: true }),
        reviewRequest: detail.viewerReviewRequest ?? null,
        readyAt: detail.readyAt ?? null,
        closedAt: open ? null : snapshot.hostData.closedAt,
        // Without an answer about the last push, a missing review can be the one of the owner.
        headNeedsApproval:
          detail.reviewDecision === 'review_required' && detail.lastPushApproval !== false,
      };
      if (readIsNewer && JSON.stringify(hostData) !== JSON.stringify(current.hostData))
        patch.hostData = hostData;
      else if (!readIsNewer) {
        const { baseAtClosure: _closed, openTarget: previous, ...stored } = current.hostData;
        const alreadyChecked =
          previous?.name === baseRefName && previous.mergeBase === current.base;
        const incoming = { ...review, hostData, hostThreads: detail.threads };
        const knownThreads = new Set(authorThreadKeys(review));
        const knownReviews = new Set(review.hostData.sentReviews.map(({ id }) => id));
        const needsDiscussion =
          open &&
          (!alreadyChecked ||
            sentReviews.some(({ id }) => !knownReviews.has(id)) ||
            authorThreadKeys(incoming).some((key) => !knownThreads.has(key)) ||
            reviewEvents(heardOf(review), incoming).length > 0);
        patch.hostData = {
          ...stored,
          ...(needsDiscussion && { discussionPending: true }),
          ...(headRefOid && { headRefOid }),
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
        const following = this.followingOf(sessionId);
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
      if (readIsNewer && current.isOwn && (patch.hostData || patch.hostThreads)) {
        const following = patch.following ?? this.followingOf(sessionId);
        const { heard } = following;
        if (
          heard &&
          (!heard.externalComments || (heard.changeRequests && !heard.changeRequests.versions))
        ) {
          const previous = heardOf(current);
          const requests = heard.changeRequests;
          patch.following = {
            ...following,
            heard: {
              ...heard,
              externalComments: heard.externalComments ?? previous.externalComments,
              changeRequests:
                requests && !requests.versions
                  ? { ...requests, versions: previous.changeRequests?.versions }
                  : requests,
            },
          };
        }
      }
      const pending = detail.viewerHasPendingReview ?? current.pendingReview;
      if (readIsNewer && pending !== current.pendingReview) patch.pendingReview = pending;
      const isNew =
        readIsNewer &&
        newReview &&
        !waits &&
        hasNewReview(current, read, viewer, listed, this.store);
      if (isNew && reviewed !== current.reviewedHead) patch.reviewedHead = reviewed;
      if (isNew && fetched)
        await this.reviews
          .pinNow(current, reviewRefs(current.sessionId).reviewed, reviewed)
          .catch(() => {});
      const waitsForMerge =
        detail.state === 'merged' &&
        approved?.commitOid === reviewed &&
        !hostData.baseAtClosure?.mergeBase;
      const covered = isNew ? (waitsForMerge ? null : newest!.id) : coveredBy(current, viewer);
      if (readIsNewer && covered !== current.coveredReview) patch.coveredReview = covered;
      let reviewedBase: string | null;
      let verifiedBase: string | null = null;
      let baseMoved = !sameBranch;
      // An earlier read can have seen this target but failed to fetch it.
      const approvedDuringFetch =
        observed.observedAt < at &&
        approved &&
        approved.id === newest?.id &&
        approved.commitOid === head &&
        approved.submittedAt > observed.observedAt;
      if (isNew && reviewTip && (sameBranch || approvedDuringFetch)) {
        verifiedBase =
          reviewed === head && openBase
            ? openBase
            : await mergeBase(current.mainCheckout, reviewed, reviewTip);
        reviewedBase = verifiedBase ?? reviewTip;
        // The base branch took commits that the pull request had at the pinned head.
        if (approvedDuringFetch) baseMoved = !verifiedBase;
        else if (openBase) baseMoved = openBase !== current.base;
        else baseMoved = await mergeBaseMoved(current, reviewTip);
      } else {
        const reviewOfRead = isNew
          ? { ...current, reviewedHead: reviewed, reviewedBase: null }
          : current;
        const sameDiff =
          openBase &&
          reviewOfRead.reviewedHead === head &&
          (reviewOfRead.reviewedBase ?? current.base) === openBase;
        reviewedBase = sameDiff
          ? openBase
          : ((await reviewedBaseOf(reviewOfRead)) ?? reviewOfRead.reviewedBase);
        if (isNew && detail.state === 'merged' && reviewed === head) {
          verifiedBase = hostData.baseAtClosure?.mergeBase ?? null;
          if (verifiedBase && verifiedBase !== reviewedBase) baseMoved = true;
        }
      }
      if (branchChanged) baseMoved = true;
      // Nothing says which base the owner saw. Without a difference to its base, the review
      // covers no file, so each file of the pull request counts as changed.
      if (isNew && baseMoved) reviewedBase = reviewed;
      if (reviewedBase !== current.reviewedBase) patch.reviewedBase = reviewedBase;
      if (isNew) {
        const following = patch.following ?? this.followingOf(sessionId);
        const reviewedCode = reviewed === current.head ? following.code : reviewed;
        const unverifiedApproval =
          approved &&
          (branchChanged ||
            (originalBase !== undefined && originalBase !== verifiedBase) ||
            (following.retargetedAt !== undefined &&
              approved.submittedAt <= following.retargetedAt));
        const needsCheck = unverifiedApproval && newest?.id === approved.id;
        const reviewedBaseRef = verifiedBase && !baseMoved && !needsCheck ? baseRefName : null;
        patch.following = afterReview(following, { reviewedCode, reviewedBaseRef });
        if (!waitsForMerge) delete patch.following.deferredApproval;
        if (needsCheck) {
          const { assessment } = following;
          if (
            assessment?.head === current.head &&
            assessment.base === current.base &&
            assessment.baseRefName === current.baseRefName
          )
            patch.following.assessment = assessment;
          else patch.following.owedSince ??= Date.now();
        }
        if (
          approved &&
          !unverifiedApproval &&
          approved.commitOid === reviewed &&
          verifiedBase &&
          !baseMoved &&
          approved.id !== following.approvedDiff?.reviewId &&
          (newest?.id === approved.id ||
            !current.hostData.sentReviews.some(({ id }) => id === approved.id))
        )
          patch.following.approvedDiff = {
            reviewId: approved.id,
            head: reviewed,
            base: verifiedBase,
            baseRefName,
          };
      } else if (readIsNewer && coversOnlyReply(current, read, this.store)) {
        patch.coveredReview = null;
        patch.reviewedHead = null;
        patch.reviewedBase = null;
        patch.following = {
          ...(patch.following ?? this.followingOf(sessionId)),
          reviewedBaseRef: null,
          reviewedCode: '',
        };
      } else if (
        readIsNewer &&
        covered &&
        current.following.emptyReviewId !== covered &&
        !sentReviews.some(({ id }) => id === covered) &&
        knownDiffReview(current, read, this.store)
      ) {
        patch.following = {
          ...(patch.following ?? this.followingOf(sessionId)),
          emptyReviewId: covered,
        };
      }
      const { approvals, reminders, rounds } = current.following;
      const automatic = [...approvals, ...reminders, ...rounds];
      if (readIsNewer && automatic.some(({ reviewId }) => reviewId === null)) {
        const following = patch.following ?? this.followingOf(sessionId);
        const confirmed = automaticReviews(current, listed);
        patch.following = withRoundPoints({ ...following, ...confirmed });
        const recovered =
          approved && confirmed.approvals.find(({ reviewId }) => reviewId === approved.id);
        if (
          recovered?.reviewId &&
          recovered.base &&
          recovered.baseRefName &&
          !approvals.some(({ reviewId }) => reviewId === recovered.reviewId)
        ) {
          const { reviewId, head, base, baseRefName } = recovered;
          patch.following.approvedDiff = { reviewId, head, base, baseRefName };
        }
      }
      if (patch.hostData && current.following.sentUpdates.length > 0) {
        const following = patch.following ?? this.followingOf(sessionId);
        patch.following = withFoundUpdates(following, patch.hostData);
      }
      const { submitted, approvedDiff } = patch.following ?? current.following;
      const listsApproval = (reviewId: string | null) =>
        listed.some(({ id, state }) => id === reviewId && state === 'approved');
      if (readIsNewer && approvedDiff?.unconfirmed) {
        const verdict = listed.find(({ id }) => id === approvedDiff.reviewId)?.state;
        if (verdict === 'dismissed' || verdict === 'approved') {
          patch.following = { ...(patch.following ?? this.followingOf(sessionId)) };
          if (verdict === 'dismissed') delete patch.following.approvedDiff;
          else {
            const { unconfirmed: _, ...confirmed } = approvedDiff;
            patch.following.approvedDiff = confirmed;
          }
        }
      }
      if (
        readIsNewer &&
        submitted &&
        (isNew ||
          covered === null ||
          this.submissionVisible(sessionId, submitted, read, listed) ||
          (patch.following ?? current.following).approvals.some(
            ({ reviewId, supersedes }) => supersedes === submitted.id && listsApproval(reviewId),
          ))
      ) {
        patch.following = { ...(patch.following ?? this.followingOf(sessionId)) };
        delete patch.following.submitted;
      }
      if (readIsNewer && (!open || current.following.atClosure)) {
        const { seenComments } = this.store.review(sessionId)!;
        const atClosure = open
          ? undefined
          : feedbackAtClosure(current, { ...current, ...patch, seenComments }, read.clearedReviews);
        if (atClosure !== current.following.atClosure) {
          patch.following = { ...(patch.following ?? this.followingOf(sessionId)) };
          if (atClosure) patch.following.atClosure = atClosure;
          else delete patch.following.atClosure;
        }
      }
      if (Object.keys(patch).length > 0) this.saveRead(current, patch);
      this.reviews.closeRounds(sessionId);
      const tied = this.reviews.tieDiscussionsNow(sessionId);
      if (Object.keys(patch).length === 0 && !tied) return openBase;
      this.notifier.changed('reviews', sessionId);
      if (patch.title !== undefined || patch.state !== undefined) this.notifier.changed('sessions');
      return openBase;
    });
    // The pins still tell the next poll that the base moved before the review.
    if (waits || nextBase === undefined) return;
    if (open && head && head !== snapshot.head)
      await this.repin(snapshot, head, baseTip, detail.baseRefName, detail.threads, start);
    else if (nextBase) await this.retarget(snapshot, nextBase, detail.baseRefName, start);
  }

  private saveRead(current: ReviewRecord, patch: Partial<ReviewRecord>): void {
    const { sessionId } = current;
    if (patch.hostData || patch.hostThreads) {
      const before = new Map(discussion(current).map(({ id, body }) => [id, body]));
      const next = { ...current, ...patch };
      const approval = ownApproval(next);
      if (
        approval &&
        approval.id !== next.following.approvalThreads?.reviewId &&
        approval.id !== ownApproval(current)?.id
      ) {
        patch.following = {
          ...(patch.following ?? this.followingOf(sessionId)),
          approvalThreads: { reviewId: approval.id, known: authorThreadKeys(current) },
        };
      }
      const edited = new Set<string>();
      for (const { id, author, body } of discussion(next)) {
        if (author.login !== next.hostData.viewer && before.has(id) && before.get(id) !== body)
          edited.add(id);
      }
      if (edited.size) {
        const { seenComments } = this.store.review(sessionId)!;
        patch.seenComments = seenComments.filter((id) => !edited.has(id));
      }
    }
    this.store.updateReview(sessionId, patch);
  }

  private submissionVisible(
    sessionId: string,
    submitted: NonNullable<Following['submitted']>,
    read: PullRequestSnapshot,
    listed: HostReview[],
  ): boolean {
    if (listed.some(({ id }) => id === submitted.id)) return true;
    if (submitted.event !== 'comment' || !read.viewerReviewIds.includes(submitted.id)) return false;
    if (read.emptyViewerReviewIds?.includes(submitted.id)) return true;
    // GitHub can list the review ID before it returns the threads that the review started.
    return !hasInlineComment(this.store, sessionId, submitted.id);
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
      const following = {
        ...this.followingOf(sessionId),
        ...codeAfter(changed, { base, head }),
        retargetedAt: current.hostData.openTarget?.observedAt ?? Date.now(),
      };
      this.store.updateReview(sessionId, {
        base,
        baseRefName,
        following,
        hostData: {
          ...current.hostData,
          openTarget: {
            name: baseRefName,
            mergeBase: current.hostData.openTarget?.mergeBase ?? null,
          },
        },
      });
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
    const retargeted =
      baseTip && (baseRefName !== review.baseRefName || (await mergeBaseMoved(review, baseTip)));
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
      if (retargeted)
        following.retargetedAt = current.hostData.openTarget?.observedAt ?? following.headAt;
      // The owner can review a new head on the host before sessionhub pins it.
      if (current.reviewedHead === head) following.reviewedCode = following.code;
      const readIsNewer = this.reviews.writes(sessionId) === start.writes;
      const threads = readIsNewer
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
      this.saveRead(current, {
        head,
        base,
        hostData: {
          ...current.hostData,
          openTarget: { name: baseRefName, mergeBase: baseTip ? base : null },
        },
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

function observedTarget(
  previous: ReviewHostData['openTarget'],
  name: string,
  tip: string | null,
  at: number,
) {
  const same = previous?.name === name && previous.tip === tip;
  return { name, tip, observedAt: same ? (previous.observedAt ?? at) : at };
}

async function mergeBaseMoved({ mainCheckout, head, base }: ReviewRecord, tip: string) {
  return (await mergeBase(mainCheckout, head, tip)) !== base;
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

function hasInlineComment(store: Store, sessionId: string, reviewId: string): boolean {
  return store
    .reviewComments(sessionId)
    .some(({ hostReviewId, replyTo }) => hostReviewId === reviewId && replyTo === null);
}

function knownDiffReview(
  { sessionId, coveredReview, following, hostData }: ReviewRecord,
  read: PullRequestSnapshot,
  store: Store,
): boolean {
  return (
    following.submitted?.id === coveredReview ||
    following.emptyReviewId === coveredReview ||
    hostData.sentReviews.some(({ id }) => id === coveredReview) ||
    read.clearedReviews?.some(({ id }) => id === coveredReview) ||
    (coveredReview !== null && hasInlineComment(store, sessionId, coveredReview))
  );
}

/** Older sessions counted replies. An ID missing from both lists may still be pending. */
function coversOnlyReply(review: ReviewRecord, read: PullRequestSnapshot, store: Store): boolean {
  const { coveredReview } = review;
  const { viewerReviews } = read.detail;
  return (
    coveredReview !== null &&
    viewerReviews !== undefined &&
    read.viewerReviewIds.includes(coveredReview) &&
    !viewerReviews.some(({ id }) => id === coveredReview) &&
    !knownDiffReview(review, read, store)
  );
}

/** What sessionhub sent for the owner in `review`, after the host listed the reviews `listed`. */
const automaticReviews = ({ following }: ReviewRecord, listed: HostReview[]) => ({
  approvals: approvalsAfter(following.approvals, listed),
  reminders: remindersAfter(following.reminders, listed),
  rounds: roundsAfter(following.rounds, listed),
});

/** The newest review the owner sent manually. */
function newestReview(review: ReviewRecord, listed: HostReview[]) {
  if (isOwnAutoreview(review)) return undefined;
  const { approvals, reminders, rounds } = automaticReviews(review, listed);
  const automatic = new Set(
    [...approvals, ...reminders, ...rounds].map(({ reviewId }) => reviewId),
  );
  return listed.findLast(({ id }) => !automatic.has(id));
}

/**
 * True when the host shows that the owner reviewed the diff after the last known review.
 * A reply alone never counts as a review of the diff.
 */
function hasNewReview(
  review: ReviewRecord,
  read: PullRequestSnapshot,
  viewer: string | null,
  listed: HostReview[],
  store: Store,
): boolean {
  const newest = newestReview(review, listed);
  if (!newest) return false;
  const covered = coveredBy(review, viewer);
  if (covered === null || coversOnlyReply(review, read, store)) return true;
  const order = read.viewerReviewIds;
  const previous = order.indexOf(covered);
  const latest = order.indexOf(newest.id);
  if (previous >= 0) return latest > previous;
  // GitHub can list a later reply before the review itself. Anything after that reply is newer.
  const { ownReviews = [] } = review.following;
  const sent = ownReviews.indexOf(covered);
  if (sent < 0) return false;
  const reply = ownReviews.slice(sent + 1).find((id) => order.includes(id));
  return reply !== undefined && latest > order.indexOf(reply);
}
