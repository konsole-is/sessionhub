import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  Config,
  DiffFile,
  HostComment,
  ParamsOf,
  Phase,
  ProposedReview,
  RepositoryRow,
  ResultOf,
  ReviewApproval,
  ReviewComment,
  ReviewPermission,
  ReviewPullRequest,
  ReviewTurn,
  Session,
  SuggestionRequest,
  Thread,
  ThreadAbout,
  Workspace,
  HostReviewThread,
} from '@sessionhub/protocol';
import {
  RpcError,
  asksForProposals,
  asksForUpdate,
  reviewProposeMessage,
  reviewUpdateMessage,
  reviewStartPrompt,
} from '@sessionhub/protocol';
import { omitSourceLinks } from '../agents/phase-links.ts';
import { groupChanges } from '../changes/changes-service.ts';
import { fileMoves, importCandidates } from '../git/classify.ts';
import {
  configuredOrigin,
  currentBranch,
  fetchCommits,
  fetchPullRequest,
  hasCommit,
  isCommitId,
  isSeparateMainCheckout,
  filesAt,
  generatedByAttributes,
  mergeBase,
  pinCommit,
  repository,
  showFilePrefix,
  unpinCommits,
} from '../git/git.ts';
import {
  slugOf,
  type CodeHost,
  type PullRequestForReview,
  type RepoRef,
  type ReviewTarget,
  PENDING_REVIEW_TEXT,
} from '../hosts/code-host.ts';
import type { HostRegistry } from '../hosts/registry.ts';
import { overviewChanged, type Notifier } from '../notifier.ts';
import type { ProjectService } from '../projects/project-service.ts';
import { linkedStepIds, linkPhases, withoutStepLinks } from '../projects/step-links.ts';
import { quoteStart } from '../review/review-service.ts';
import { publicSession, type SessionService } from '../sessions/session-service.ts';
import { textId } from '../sessions/text-id.ts';
import {
  NO_HOST_DATA,
  type ReviewCommentRecord,
  type ReviewRecord,
  type Store,
} from '../store/store.ts';
import { authorThreadKeys, endOf, newComments } from './new-comments.ts';
import { localClones, withClones, type Clone } from './candidates.ts';
import { afterSubmit, permissionOf } from './approval.ts';
import { adviceOf, adviceText, attentionOf, commentsForOwner } from './attention.ts';
import { withMatches } from './assessed-points.ts';
import {
  concernsForUpdate,
  currentDraft,
  draftOf,
  publicUpdate,
  textAtOf,
  unanswered,
  updateBasis,
  withSent,
  withTry,
  withUpdate,
  type UpdateEntry,
} from './author-update.ts';
import {
  concernsOf,
  isConcern,
  markOf,
  markOfPoint,
  withReopened,
  type ConcernMark,
} from './concerns.ts';
import {
  afterReview,
  isAutoreview,
  isFollowed,
  isSubmittedReview,
  NO_ROUND,
  NOT_FOLLOWED,
  stateOfThread,
  type Following,
  type Point,
} from './following.ts';
import { allConcerns, followed } from './followed-concerns.ts';
import { mapPlace, oldSideFile } from './line-map.ts';
import {
  openPoints,
  ownerComments,
  pointsOf,
  publicPoint,
  unreadComments,
  withPoint,
} from './points.ts';
import type { ProposalRow } from './proposals.ts';
import { heardOf } from './review-events.ts';
import { dueRound, roundWait, takesProposals, type UnsentRound } from './rounds.ts';
import {
  approvalStatus,
  needsTargetCheck,
  reviewProgress,
  reviewTurn,
  type ReviewMoment,
} from './review-phases.ts';
import {
  diffLinesRefusal,
  fileAt,
  matchesReviewDiff,
  pinnedDiff,
  pinnedDiffChanges,
  reviewedBaseOf,
  reviewRefs,
} from './pinned-diff.ts';
import { realPath } from '../fs/folders.ts';

/** How long the fetch of a pull request may take before its start fails. */
export const REVIEW_FETCH_TIMEOUT_MS = 60_000;

/** The longest comment body that GitHub takes, in characters. */
export const MAX_BODY = 65_536;

/** How long a commit that a fetch did not find counts as gone before the next fetch of it. */
const MISSING_COMMIT_MS = 5 * 60_000;

/** How long `reviews.setWriting` holds an approval back. */
const WRITING_MS = 3 * 60_000;

/** The start of a file that the classification of the file reads, as the Changes tab reads it. */
const HEAD_BYTES = 2000;

export interface ReviewSessionDeps {
  store: Store;
  sessions: SessionService;
  notifier: Notifier;
  hosts: HostRegistry;
  /** The main checkouts of `repositories.list`. */
  repositories: () => Promise<RepositoryRow[]>;
  /** The settings of Reviews, as the configuration has them now. */
  settings: () => Config['reviews'];
  fetchTimeoutMs?: number;
}

/** The result of a read of `host`. A read that fails rejects with the code `unavailable`. */
function reading<T>(host: CodeHost, read: Promise<T>): Promise<T> {
  return read.catch((error: unknown) => {
    throw new RpcError(
      `could not read ${host.displayName}: ${(error as Error).message}`,
      'unavailable',
    );
  });
}

export class ReviewTargetChanged extends RpcError {
  constructor() {
    super('Refresh the review to verify the current pull request diff.', 'outdated');
  }
}

function checkedTargetTip(review: ReviewRecord, live: ReviewTarget | null): string {
  if (
    !live ||
    (live.state !== 'open' && live.state !== 'draft') ||
    live.headRefOid !== review.head ||
    live.baseRefName !== review.baseRefName ||
    !isCommitId(live.baseRefOid)
  )
    throw new ReviewTargetChanged();
  return live.baseRefOid;
}

function selfReviewFeedback({ hostData, hostThreads }: ReviewRecord): string | undefined {
  const { viewer, comments, reviews, changesRequested } = hostData;
  const external = (entries: HostComment[]) =>
    entries
      .filter(({ author, pending }) => !pending && author.login !== viewer)
      .map(({ id, body, editedAt }) => [id, body, editedAt]);
  const feedback = [
    ...external(comments),
    ...reviews.map(({ id, state, body, editedAt }) => [id, state, body, editedAt]),
    ...(hostData.textlessVerdicts ?? []).map(({ id, state }) => [id, state]),
    ...hostThreads.flatMap(({ id, resolved, comments }) =>
      external(comments).map((comment) => [id, resolved, comment]),
    ),
  ];
  return changesRequested || feedback.length
    ? textId(JSON.stringify([changesRequested, feedback]))
    : undefined;
}

/**
 * The review sessions: one session per pull request that the owner reviews. Each method
 * answers one `reviews.*` request.
 */
export class ReviewSessionService {
  private readonly store: Store;
  private readonly sessions: SessionService;
  private readonly notifier: Notifier;
  private readonly hosts: HostRegistry;
  private readonly repositories: () => Promise<RepositoryRow[]>;
  private readonly settings: () => Config['reviews'];
  private readonly fetchTimeoutMs: number;
  /** The review sessions whose Submit runs now. */
  private readonly submitting = new Set<string>();
  /** The last change of the comments of each review session, by session id, to queue the next. */
  private readonly turns = new Map<string, Promise<unknown>>();
  /** The starts that run now, by "slug#number". */
  private readonly starting = new Map<string, Promise<Session>>();
  /** When a fetch of a commit of a review last failed, by "session id commit". */
  private readonly missing = new Map<string, number>();
  /** The last answer of `changedSinceReview`, by session id, with the commits that it compared. */
  private readonly sinceReview = new Map<string, { commits: string; files: string[] }>();
  /** The first post of each public reply whose answer from the host is unknown. */
  private readonly unsure = new Map<string, FirstPost>();
  /** The requests of the owner that `holdBack` started and that did not end yet, by session. */
  private readonly ownerRequests = new Map<string, Set<Promise<void>>>();
  private readonly finishedWrites = new Map<string, number>();
  /** The number of the last write that resolved or reopened a thread, by session and thread id. */
  private readonly resolveWrites = new Map<string, number>();
  /** What the apps last heard that each session waits for, by session id. */
  private readonly shownWaiting = new Map<string, string>();
  /** Until when the owner counts as typing in each review session, by the editor. */
  private readonly writingUntil = new Map<string, Map<string, number>>();

  constructor(options: ReviewSessionDeps) {
    this.store = options.store;
    this.sessions = options.sessions;
    this.notifier = options.notifier;
    this.hosts = options.hosts;
    this.repositories = options.repositories;
    this.settings = options.settings;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? REVIEW_FETCH_TIMEOUT_MS;
  }

  async localRepositories(): Promise<ResultOf<'reviews.repositories'>> {
    return (await this.clones()).map(({ slug, name, path }) => ({ slug, name, path }));
  }

  /**
   * Rejects with `not_cloned` when `repo` is not a main checkout of `repositories.list`,
   * `invalid` when its origin is on no code host that sessionhub reaches, and `unavailable` when
   * the host gives no data for the repository.
   */
  async openPullRequests({
    repo,
  }: ParamsOf<'reviews.openPullRequests'>): Promise<ResultOf<'reviews.openPullRequests'>> {
    const path = await this.mainCheckoutOf(repo);
    const { host: hostId, slug } = await this.repoOf(path);
    const host = this.hosts.get(hostId)!;
    const read = (await reading(host, host.openPullRequests([slug]))).get(slug);
    if (!read)
      throw new RpcError(
        `${host.displayName} gives no data for ${slug}. Make sure that the repository exists and that you can see it.`,
        'unavailable',
      );
    return read.pullRequests.map((row) => ({ ...row, repoPath: path }));
  }

  async requested(): Promise<ResultOf<'reviews.requested'>> {
    const clones = await this.clones();
    const perHost = await Promise.all(
      this.hosts.all().map(async (host) => {
        const { rows, incomplete } = await reading(host, host.reviewRequested());
        return { pullRequests: await reading(host, withClones(host, rows, clones)), incomplete };
      }),
    );
    return {
      pullRequests: perHost.flatMap(({ pullRequests }) => pullRequests),
      incomplete: perHost.flatMap(({ incomplete }) => incomplete ?? []).join('; ') || null,
    };
  }

  async resolveLink({
    url,
  }: ParamsOf<'reviews.resolveLink'>): Promise<ResultOf<'reviews.resolveLink'>> {
    const ref = this.hosts.parseUrl(url.trim());
    const host = ref && this.hosts.get(ref);
    if (!host)
      throw new RpcError(
        'This is not a link to a pull request that sessionhub can read.',
        'invalid',
      );
    const found = await reading(host, host.pullRequestForReview(slugOf(ref), ref.number));
    if (!found) return null;
    // The host gives the current name of the repository, which a link can have from before a rename.
    const current = host.parseUrl(found.url) ?? ref;
    const { title, author, headRefName, baseRefName, state, reviewRequested, viewerIsAuthor } =
      found;
    const row = {
      slug: slugOf(current),
      number: ref.number,
      url: found.url,
      title,
      author,
      headRefName,
      baseRefName,
      state,
      reviewRequested,
      ...(viewerIsAuthor ? { isOwn: true } : {}),
    };
    const [candidate] = await reading(host, withClones(host, [row], await this.clones()));
    return candidate!;
  }

  private async clones(): Promise<Clone[]> {
    return localClones(this.hosts, await this.repositories(), configuredOrigin);
  }

  /**
   * Starts a review session for the pull request `number` of the repository whose main
   * checkout is `repo`, in a new session worktree at the head of the pull request. Gives the
   * review session of the same pull request that is not archived, if one exists or starts now.
   * Rejects with `not_cloned` when `repo` is not a main checkout of `repositories.list`,
   * `invalid` when its origin is on no code host that sessionhub reaches, `not_found` when the
   * host has no such pull request, and `unavailable` when the fetch fails.
   */
  async start({
    repo,
    number,
    approveWithoutReview = false,
    autoreview = false,
  }: ParamsOf<'reviews.start'>): Promise<ResultOf<'reviews.start'>> {
    const mainCheckout = await this.mainCheckoutOf(repo);
    const repoRef = await this.repoOf(mainCheckout);
    const live = this.liveReview(repoRef.slug, number);
    if (live) return publicSession(this.sessions.get(live));
    const key = `${repoRef.slug}#${number}`;
    const running = this.starting.get(key);
    if (running) return running;
    const permission = autoreview ? 'autoreview' : approveWithoutReview ? 'without_review' : null;
    const start = this.startNow(mainCheckout, repoRef, number, permission);
    this.starting.set(key, start);
    try {
      return await start;
    } finally {
      this.starting.delete(key);
    }
  }

  private async startNow(
    mainCheckout: string,
    repo: RepoRef,
    number: number,
    chosen: ReviewPermission | null,
  ): Promise<Session> {
    const host = this.hosts.get(repo);
    if (!host) throw new RpcError(`sessionhub cannot reach ${repo.host}`, 'unavailable');
    const found = await host.pullRequestForReview(repo.slug, number).catch((error: unknown) => {
      throw new RpcError(
        `could not read pull request #${number} of ${repo.slug}: ${(error as Error).message}`,
        'unavailable',
      );
    });
    if (!found) throw new RpcError(`${repo.slug} has no pull request #${number}`, 'not_found');
    const fetched = await this.fetchForReview(mainCheckout, number, found);
    if (!fetched)
      throw new RpcError(
        `could not fetch pull request #${number} and ${found.baseRefName} from the origin of ${mainCheckout}`,
        'unavailable',
      );
    const base = await mergeBase(mainCheckout, fetched.head, fetched.baseTip);
    if (!base)
      throw new RpcError(
        `pull request #${number} has no commit in common with ${found.baseRefName}`,
        'invalid',
      );
    const pr: ReviewPullRequest = {
      slug: repo.slug,
      number,
      url: found.url,
      title: found.title,
      author: found.author,
      baseRefName: found.baseRefName,
      headRefName: found.headRefName,
      state: found.state,
      isOwn: found.viewerIsAuthor,
    };
    const permission = chosen;
    const session = await this.sessions.create(
      {
        cwd: mainCheckout,
        prompt: reviewStartPrompt(
          pr,
          this.settings().startInstructions,
          permission === 'autoreview',
        ),
        // A session title must hold no control character.
        title: `#${number} ${found.title}`.replace(/\p{Cc}/gu, ' '),
      },
      'owner',
      {
        worktreeAt: fetched.head,
        alwaysWorktree: true,
        untrustedCode: true,
        // The review exists before the agent runs, so that from its first turn on nothing
        // takes the pull request for the session's own work.
        beforeLaunch: async (record) => {
          const refs = reviewRefs(record.id);
          try {
            await pinCommit(mainCheckout, refs.head, fetched.head);
            await pinCommit(mainCheckout, refs.base, base);
            this.store.insertReview({
              sessionId: record.id,
              ...pr,
              mainCheckout,
              head: fetched.head,
              notifiedHead: fetched.head,
              base,
              reviewedHead: null,
              reviewedBase: null,
              coveredReview: null,
              proposedOnce: false,
              pendingReview: false,
              proposedReview: null,
              overall: null,
              suggestions: null,
              hostThreads: [],
              hostData: NO_HOST_DATA,
              newSince: Date.now(),
              seenComments: [],
              notifiedComments: [],
              endedAt: pr.state === 'merged' || pr.state === 'closed' ? Date.now() : null,
              concernMarks: {},
              following: { ...NOT_FOLLOWED, permission },
              createdAt: Date.now(),
            });
          } catch (error) {
            // The archive that follows unpins only the commits of a stored review.
            await unpinCommits(mainCheckout, refs.prefix).catch(() => {});
            throw error;
          }
        },
      },
    );
    this.notifier.changed('sessions');
    this.notifier.changed('reviews', session.id);
    return session;
  }

  /** Fetches the head of a pull request and the commit that its diff starts from, or null. */
  private async fetchForReview(mainCheckout: string, number: number, found: PullRequestForReview) {
    if (found.state === 'open' || found.state === 'draft')
      return fetchPullRequest(mainCheckout, number, found.baseRefName, this.fetchTimeoutMs);
    // The base branch can be gone by now. After a merge it can hold the head, so the diff is empty.
    const { headRefOid: head, baseRefOid: baseTip } = found;
    const fetched = await fetchCommits(mainCheckout, [head, baseTip], this.fetchTimeoutMs);
    return fetched ? { head, baseTip } : null;
  }

  /** The real path of the main checkout `repo` of `repositories.list`, else `not_cloned`. */
  private async mainCheckoutOf(repo: string): Promise<string> {
    const notCloned = new RpcError(`${repo} is not a repository on this machine`, 'not_cloned');
    let real: string;
    try {
      real = realPath(repo);
    } catch {
      throw notCloned;
    }
    const listed = (await this.repositories()).some((row) => row.path === real);
    const found = listed ? await repository(real) : null;
    // git calls a main checkout whose git folder is elsewhere a worktree.
    const separate = !!found?.worktree && (await isSeparateMainCheckout(found.worktree));
    const main = separate ? found!.worktree : found?.worktree === null ? found.main : null;
    if (!main || realPath(main) !== real) throw notCloned;
    return real;
  }

  /** The repository of the origin of `mainCheckout` on a code host that sessionhub reaches. */
  private async repoOf(mainCheckout: string): Promise<RepoRef> {
    const url = await configuredOrigin(mainCheckout);
    const found = url && this.hosts.matchFetchUrl(url);
    if (found) return found;
    throw new RpcError(
      `the origin of ${mainCheckout} is on no code host that sessionhub reaches`,
      'invalid',
    );
  }

  /** The id of the review session of the pull request that is not archived, or null. */
  private liveReview(slug: string, number: number): string | null {
    const review = this.store
      .reviews()
      .find(
        (row) =>
          row.slug === slug &&
          row.number === number &&
          this.store.getSession(row.sessionId)?.state !== 'archived',
      );
    return review?.sessionId ?? null;
  }

  /**
   * What the review view of the review session shows. Its diff reads only the pinned commits.
   * The code and the comments come from one state of the review. When the commit of the
   * owner's review cannot be read, every file shows as not reviewed, and the stored marks
   * stay. Rejects with `invalid` for a session that is no review session.
   */
  async get(sessionId: string): Promise<ResultOf<'reviews.get'>> {
    const before = this.reviewOf(sessionId);
    // A fetch of the commit takes long, so it runs before the turn.
    if (before.reviewedHead !== null && before.reviewedHead !== before.head)
      await this.ensureCommit(before, before.reviewedHead);
    return this.inTurn(sessionId, () => this.getNow(sessionId));
  }

  private async getNow(sessionId: string): Promise<ResultOf<'reviews.get'>> {
    let review = this.reviewOf(sessionId);
    if (this.behindHead(review)) {
      await this.moveNow(review);
      review = this.reviewOf(sessionId);
    }
    const root = this.sessions.get(sessionId).cwd;
    const files = await pinnedDiff(review.mainCheckout, review.base, review.head);
    const changedSinceReview = await this.changedSinceReview(review);
    const unknown = review.reviewedHead !== null && changedSinceReview === null;
    const unseen = newComments(review);
    return {
      sessionId,
      pullRequest: pullRequestOf(review),
      head: review.head,
      base: review.base,
      reviewedHead: review.reviewedHead,
      ...(review.endedAt === null && needsTargetCheck(review) && { verifyingTarget: true }),
      ...(this.canFinishSelfReview(review) && {
        canFinishSelfReview: true,
        selfReviewFeedback: selfReviewFeedback(review),
      }),
      changedSinceReview,
      workspace: await this.workspace(sessionId, root, review, files, unknown),
      threads: this.privateThreads(sessionId, root),
      hostThreads: review.hostThreads,
      comments: this.store
        .reviewComments(sessionId)
        .filter((comment) => comment.state !== 'rejected' || comment.rejectedFrom !== null)
        .map(publicComment),
      proposedOnce: review.proposedOnce,
      pendingReview: review.pendingReview,
      proposedReview: this.proposedNow(review),
      overall:
        review.overall?.event && !matchesReviewDiff(review.overall, review)
          ? { ...review.overall, event: null }
          : review.overall,
      discussions: true,
      discards: true,
      settlesReplies: true,
      savesSuggestions: true,
      suggestions: this.sessions.agentRunning(sessionId)
        ? review.suggestions
        : stoppedRequest(review.suggestions),
      host: review.hostData,
      newComments: unseen.map(({ id }) => id),
      newCommentVersions: Object.fromEntries(unseen.map(({ id, body }) => [id, textId(body)])),
      concerns: concernsOf(review, { agentRuns: this.sessions.agentRunning(sessionId) }),
      points: pointsOf(review).map((point) => publicPoint(point, review)),
      unreadComments: unreadComments(review).map(({ id }) => id),
      advice: adviceOf(review, this.momentOf(sessionId)),
      approval: this.approvalOf(review),
      update: publicUpdate(review, this.momentOf(sessionId)),
      reminder: {
        on: review.following.remind ?? false,
        onSubmit: review.following.remind ?? this.settings().follow.remind,
        sent: review.following.reminders.flatMap(({ reviewId }) => reviewId ?? []),
      },
    };
  }

  private approvalOf(review: ReviewRecord): ReviewApproval {
    const { following, sessionId } = review;
    const permission = permissionOf(following);
    return {
      permission,
      onSubmit:
        following.permission === null ? this.settings().follow.approve : permission !== 'ask',
      waitsOn: approvalStatus(review, this.momentOf(sessionId)),
      sent: following.approvals.flatMap(({ reviewId, reason }) =>
        reviewId === null ? [] : { reviewId, reason },
      ),
    };
  }

  /** Changes what sessionhub can do on its own, as `reviews.setPermission` says. */
  setPermission({
    sessionId,
    permission,
  }: ParamsOf<'reviews.setPermission'>): Promise<ResultOf<'reviews.setPermission'>> {
    return this.inOwnerTurn(sessionId, async () => {
      if (!['ask', 'after_review', 'without_review', 'autoreview'].includes(permission))
        throw new RpcError(`unknown permission ${String(permission)}`, 'invalid');
      const review = this.reviewOf(sessionId);
      const { following } = review;
      const isHandover = permission === 'autoreview' && !isAutoreview(following);
      const patch = isHandover
        ? this.handedOver(review)
        : permission === 'autoreview'
          ? {}
          : { round: NO_ROUND };
      const resetOwn =
        isHandover &&
        review.isOwn &&
        (review.coveredReview === null || !isSubmittedReview(review.coveredReview, review));
      const next = {
        ...following,
        ...patch,
        ...(resetOwn ? { reviewedCode: following.code, reviewedBaseRef: null } : {}),
        permission,
      };
      if (review.isOwn && isAutoreview(following) && !isAutoreview(next) && following.heard) {
        const { externalComments } = heardOf({ ...review, following: next });
        next.heard = { ...following.heard, externalComments };
      }
      this.store.updateReview(sessionId, {
        ...(resetOwn ? { reviewedHead: null, reviewedBase: null, coveredReview: null } : {}),
        following: next,
      });
      this.notifier.changed('reviews', sessionId);
      return null;
    });
  }

  /** What changes in `Following` when the agent takes over the review `review`. */
  private handedOver({ sessionId, following, overall }: ReviewRecord): Partial<Following> {
    const comments = this.store
      .reviewComments(sessionId)
      .filter(
        ({ state, origin, replyTo }) => state === 'proposed' && origin === 'agent' && !replyTo,
      )
      .map(({ id }) => id);
    return {
      // The next message gives them back to the agent, which proposes again what still holds.
      round: { comments, overall: !overall?.body, assessedAt: null },
      // The agent hears of the pull request as in a first message, also when nothing happened.
      heard: null,
      owedSince: Date.now(),
      askedAt: null,
      // An answer to the message before this one is about another task.
      message: following.message + 1,
    };
  }

  /** What the agent of `review` proposed for its next review, without what the owner took. */
  unsentRound({ sessionId, following, proposedReview, overall }: ReviewRecord): UnsentRound {
    const { round, rounds, editedSuggestions } = following;
    if (!isAutoreview(following)) return { comments: [], overall: null };
    const ids = new Set(round.comments);
    const taken = new Set([...editedSuggestions, ...rounds.flatMap(({ comments }) => comments)]);
    const isDiscussed = (about: ThreadAbout) =>
      this.store.discussionAbout(sessionId, about) !== null;
    const comments = this.store
      .reviewComments(sessionId)
      .filter(
        ({ id, state }) =>
          state === 'proposed' &&
          ids.has(id) &&
          !taken.has(id) &&
          !isDiscussed({ kind: 'comment', id }),
      );
    const isOpen =
      round.overall &&
      proposedReview !== null &&
      !overall?.body &&
      !rounds.some(({ overallAt }) => overallAt === proposedReview.at) &&
      !isDiscussed({ kind: 'overall' });
    return { comments, overall: isOpen ? proposedReview : null };
  }

  /**
   * Takes the comments of `unsent` out of the review, because the agent proposes them again. What
   * the owner changed or started to discuss since then stays.
   */
  dropRound(sessionId: string, unsent: UnsentRound): void {
    const now = this.unsentRound(this.reviewOf(sessionId));
    const told = new Set(unsent.comments.map(({ id }) => id));
    for (const { id } of now.comments) if (told.has(id)) this.store.deleteReviewComment(id);
    if (unsent.overall && now.overall?.at === unsent.overall.at)
      this.store.updateReview(sessionId, { proposedReview: null });
  }

  /** Whether a review of the agent went to the host, and no answer or read says that it arrived. */
  hasOpenRound(sessionId: string): boolean {
    return this.reviewOf(sessionId).following.rounds.some(({ reviewId }) => reviewId === null);
  }

  /** Whether a review of the agent goes out now or can have arrived, so that all else waits. */
  sendsRound(review: ReviewRecord): boolean {
    return (
      review.following.rounds.some(({ reviewId }) => reviewId === null) ||
      dueRound(review, this.unsentRound(review)) !== null
    );
  }

  /**
   * As `sendsRound`, but also true while the review of the agent cannot go out, because the host
   * refused it too often or a review of the owner there holds it back.
   */
  owesRound(review: ReviewRecord): boolean {
    const following = { ...review.following, roundRefused: null };
    return this.sendsRound({ ...review, pendingReview: false, following });
  }

  /** Marks as submitted what went out in the reviews of the agent that the host has. */
  closeRounds(sessionId: string): void {
    const { following, proposedReview, overall: accepted } = this.reviewOf(sessionId);
    const { round } = following;
    const sent = following.rounds.filter(({ reviewId }) => reviewId !== null);
    let changed = false;
    for (const { reviewId, comments } of sent)
      for (const id of comments) {
        const state = this.store.reviewComment(id)?.state;
        // The owner can accept a comment while the answer of the host is missing.
        if (state !== 'proposed' && state !== 'draft') continue;
        // The host has the text from before the edit.
        if (following.editedSuggestions.includes(id)) continue;
        this.store.updateReviewComment(id, { state: 'submitted', hostReviewId: reviewId });
        changed = true;
      }
    const ids = new Set(sent.flatMap(({ comments }) => comments));
    const comments = round.comments.filter((id) => !ids.has(id));
    const isSent = (text: { at: number } | null) =>
      text !== null && sent.some(({ overallAt }) => overallAt === text.at);
    const overall = isSent(proposedReview) ? null : proposedReview;
    if (isSent(accepted)) {
      this.store.updateReview(sessionId, { overall: null });
      changed = true;
    }
    const isOverallOpen = round.overall && overall !== null;
    if (
      overall !== proposedReview ||
      comments.length !== round.comments.length ||
      isOverallOpen !== round.overall
    ) {
      this.store.updateReview(sessionId, {
        proposedReview: overall,
        following: { ...following, round: { ...round, comments, overall: isOverallOpen } },
      });
      changed = true;
    }
    if (changed) this.notifier.changed('reviews', sessionId);
  }

  /** Changes whether the author gets reminders, as `reviews.setReminder` says. */
  setReminder({
    sessionId,
    on,
  }: ParamsOf<'reviews.setReminder'>): Promise<ResultOf<'reviews.setReminder'>> {
    return this.inOwnerTurn(sessionId, async () => {
      const { following } = this.reviewOf(sessionId);
      this.store.updateReview(sessionId, { following: { ...following, remind: on === true } });
      this.notifier.changed('reviews', sessionId);
      return null;
    });
  }

  /** Holds an approval back while the owner types, as `reviews.setWriting` says. */
  setWriting({
    sessionId,
    editor,
    writing,
  }: ParamsOf<'reviews.setWriting'>): ResultOf<'reviews.setWriting'> {
    this.reviewOf(sessionId);
    const before = this.isWriting(sessionId);
    const editors = this.writingUntil.get(sessionId) ?? new Map<string, number>();
    if (writing) editors.set(editor, Date.now() + WRITING_MS);
    else editors.delete(editor);
    this.writingUntil.set(sessionId, editors);
    if (before !== this.isWriting(sessionId)) this.notifier.changed('reviews', sessionId);
    return null;
  }

  private isWriting(sessionId: string): boolean {
    const editors = this.writingUntil.get(sessionId);
    if (!editors) return false;
    if ([...editors.values()].some((until) => until > Date.now())) return true;
    this.writingUntil.delete(sessionId);
    if (editors.size > 0) this.notifier.changed('reviews', sessionId);
    return false;
  }

  /** The proposed overall comment, unless it reviewed another diff than the pinned one. */
  private proposedNow(review: ReviewRecord): ProposedReview | null {
    const { proposedReview } = review;
    return proposedReview && matchesReviewDiff(proposedReview, review) ? proposedReview : null;
  }

  /**
   * Keeps the owner's overall comment of the review, or removes it when `body` is blank. The
   * proposal `proposal`, by its time, is the text that the owner changed, so it goes away.
   */
  setOverall({
    sessionId,
    body,
    head,
    base,
    proposal,
    replaces,
    proposed,
  }: ParamsOf<'reviews.setOverall'>): Promise<ResultOf<'reviews.setOverall'>> {
    return this.inOwnerTurn(sessionId, async () => {
      const review = this.reviewOf(sessionId);
      const text = body.trim() === '' ? null : checkedBody(body);
      const changed = proposal !== undefined && review.proposedReview?.at === proposal;
      // A Submit clears the proposal, and a save of its text would then write it again.
      if (review.overall?.body || !review.proposedReview || proposal === undefined)
        checkReplaces(replaces, review.overall?.body ?? '');
      const at = { head: head ?? review.head, base: base ?? review.base };
      const known = [review.overall, review.overall?.previous].find((each) => each?.body === text);
      const by = known?.by ?? 'you';
      const before = changed ? review.proposedReview : review.overall;
      // A verdict on another diff does not carry over to this text.
      const event =
        before?.head === at.head && before.base === at.base && matchesReviewDiff(before, review)
          ? before.event
          : null;
      // Without a text of the owner, a proposal that waits would go out in its place.
      const waits = !changed && this.proposedNow(review) !== null;
      const isIn = !!review.overall?.body && !review.overall.proposed;
      this.store.updateReview(sessionId, {
        overall:
          text === null && !waits
            ? null
            : {
                body: text ?? '',
                event,
                by,
                at: Date.now(),
                ...at,
                baseRefName: review.baseRefName,
                ...(proposed && text !== null && !isIn ? { proposed: true as const } : {}),
              },
        ...(changed ? { proposedReview: null } : {}),
      });
      this.notifier.changed('reviews', sessionId);
      return null;
    });
  }

  /** Puts the proposed overall comment in place of the owner's, as `reviews.useProposedOverall` says. */
  useProposedOverall({
    sessionId,
    proposal,
    replaces,
  }: ParamsOf<'reviews.useProposedOverall'>): Promise<ResultOf<'reviews.useProposedOverall'>> {
    return this.inOwnerTurn(sessionId, async () => {
      const review = this.reviewOf(sessionId);
      const proposed = this.proposedNow(review);
      if (!proposed || proposed.at !== proposal)
        throw new RpcError('the proposed overall comment changed', 'outdated');
      checkReplaces(replaces, review.overall?.body ?? '');
      this.store.updateReview(sessionId, {
        overall: { ...proposed, by: 'agent' },
        proposedReview: null,
      });
      this.notifier.changed('reviews', sessionId);
      return null;
    });
  }

  /**
   * Opens a request of the owner again when `prompt` carries it: a request that arrives in a
   * working turn can wait for the next one, and the end of the first turn closed or removed it.
   */
  promptStarted(sessionId: string, prompt: unknown): void {
    const review = this.store.review(sessionId);
    if (review) this.notifier.changed('reviews', sessionId);
    if (typeof prompt !== 'string') return;
    if (review && asksForUpdate(prompt) && review.following.update?.state !== 'asked')
      this.openUpdate(review);
    if (!asksForProposals(prompt)) return;
    const suggestions = review?.suggestions;
    if (suggestions?.state === 'asked') return;
    this.updateSuggestions(sessionId, { at: Date.now(), found: 0, ...suggestions, state: 'asked' });
  }

  /** Closes each request of the owner when the turn of the agent ends, complete or `stopped`. */
  turnEnded(sessionId: string, stopped: boolean): void {
    const review = this.store.review(sessionId);
    if (review) this.notifier.changed('reviews', sessionId);
    if (review?.following.update?.state === 'asked')
      this.storeUpdate(sessionId, unanswered(review.following.update));
    const suggestions = review?.suggestions;
    if (suggestions?.state !== 'asked') return;
    this.updateSuggestions(
      sessionId,
      stopped ? stoppedRequest(suggestions) : { ...suggestions, state: 'done' },
    );
  }

  private updateSuggestions(sessionId: string, suggestions: SuggestionRequest | null): void {
    this.store.updateReview(sessionId, { suggestions });
    this.notifier.changed('reviews', sessionId);
  }

  /** The review can move on while the agent is idle, even when the sidebar stays the same. */
  reviewChanged(sessionId: string, projects: ProjectService): void {
    const review = this.store.review(sessionId);
    if (!review) return;
    const moment = this.momentOf(sessionId);
    const stored = this.store.getStatus(sessionId)?.phases ?? [];
    const history = this.reviewHistory(sessionId, stored);
    const { turn, calls, phases } = reviewProgress(review, moment, history);
    const waiting = JSON.stringify([this.waitingFor(review, moment, calls), turn]);
    if (waiting === this.shownWaiting.get(sessionId) && isDeepStrictEqual(stored, phases)) return;
    this.shownWaiting.set(sessionId, waiting);
    if (phases.some((phase) => phase.stepId || phase.items?.some((item) => item.stepId)))
      linkPhases(projects, this.store, this.store.getSession(sessionId)!, phases);
    this.store.setStatusPhases(sessionId, phases);
    this.notifier.changed('sessions');
    overviewChanged(this.notifier, this.store, sessionId);
  }

  /** The phases for a new report, including one from before the first review goes out. */
  phasesOf(sessionId: string, reported: Phase[]): Phase[] {
    return reviewProgress(
      this.reviewOf(sessionId),
      this.momentOf(sessionId),
      this.reviewHistory(sessionId),
      reported,
    ).phases;
  }

  private reviewHistory(
    sessionId: string,
    phases = this.store.getStatus(sessionId)?.phases ?? [],
  ): Phase[] {
    const artifactIds = phases
      .flatMap((phase) => [phase, ...(phase.items ?? [])])
      .flatMap((step) => step.links ?? [])
      .flatMap((link) => (link.kind === 'artifact' ? link.artifactId : []));
    omitSourceLinks(phases, this.store.fileArtifactPaths(artifactIds));
    const ids = linkedStepIds(phases);
    if (ids.size === 0) return phases;
    const unheld = this.store.unheldProjectStepIds(sessionId, ids);
    return unheld.size === 0 ? phases : withoutStepLinks(phases, unheld);
  }

  /** How many suggestions the owner must decide on. The next review of the agent has none. */
  private waitingSuggestions(sessionId: string, review: ReviewRecord): number {
    const round = this.unsentRound(review);
    const own = new Set(round.comments.map(({ id }) => id));
    const comments = this.store
      .reviewComments(sessionId)
      .filter(
        ({ id, state, outdated }) => state === 'proposed' && !outdated && !own.has(id),
      ).length;
    const overall = review.overall?.body
      ? review.overall.proposed
      : this.proposedNow(review) !== null && round.overall === null;
    return comments + (overall ? 1 : 0);
  }

  /** What decides, beside the stored review, what the review waits on. */
  momentOf(sessionId: string): ReviewMoment {
    const review = this.reviewOf(sessionId);
    const drafts = this.store.reviewComments(sessionId).filter(({ state }) => state === 'draft');
    const overall = !!review.overall?.body && !review.overall.proposed;
    const hasDraft = overall || drafts.some(({ outdated }) => !outdated);
    const editing = this.isWriting(sessionId);
    const agentRuns = this.sessions.agentRunning(sessionId);
    const session = this.store.getSession(sessionId);
    let handoff: ReviewMoment['handoff'];
    let prompt: ReviewMoment['prompt'];
    if (session?.state === 'needs_you' && !session.needsReopen) {
      if (session.attentionKind === 'permission') prompt = 'permission';
      else if (session.attentionKind === 'question' || session.attentionKind == null)
        prompt = 'question';
    } else if (session && session.state !== 'starting' && !isFollowed(review)) {
      if (session.state === 'ended' || session.needsReopen) handoff = 'restart';
      else if (session.state === 'idle') {
        if (this.store.getReport(sessionId)) handoff = agentRuns ? 'submit' : 'restart';
        else if (!this.sessions.hasPendingPrompt(sessionId))
          handoff = agentRuns ? 'briefing' : 'restart';
      }
    }
    return {
      agentRuns,
      ...(handoff && { handoff }),
      ...(prompt && { prompt }),
      now: Date.now(),
      writing: editing ? 'editing' : hasDraft ? 'draft' : null,
      unsent: {
        // The text can be an edit of a comment that counts already.
        comments: Math.max(drafts.length + Number(overall), editing ? 1 : 0),
        suggestions: this.waitingSuggestions(sessionId, review),
      },
      round: roundWait(review, this.unsentRound(review)),
      sendsRound: this.sendsRound(review),
      owesRound: this.owesRound(review),
    };
  }

  /** Whose turn it is, as `SessionReview.turn` says. */
  private turnOf(sessionId: string): ReviewTurn | undefined {
    const review = this.store.review(sessionId);
    if (!review) return undefined;
    return reviewTurn(review, this.momentOf(sessionId));
  }

  /** What a review session waits for from the owner, in words, or null when nothing waits. */
  private waitingFor(
    review: ReviewRecord,
    at: ReviewMoment,
    calls = attentionOf(review, at),
  ): string | null {
    const comments = commentsForOwner(review, at).length;
    const concerns = calls.filter(({ concern }) => concern).length;
    const advice = calls.find((call) => call.advice)?.advice;
    const isTold = review.endedAt !== null || advice?.outcome === 'finish_review';
    const suggestions = isTold ? 0 : at.unsent.suggestions;
    const parts = [
      ...(advice ? [adviceText(advice.outcome, review.isOwn)] : []),
      ...(concerns > 0
        ? [`${concerns} ${concerns === 1 ? 'concern needs' : 'concerns need'} you`]
        : []),
      ...(suggestions > 0
        ? [`${suggestions} ${suggestions === 1 ? 'suggestion' : 'suggestions'} to decide`]
        : []),
      ...(comments > 0 ? [`${comments} new ${comments === 1 ? 'comment' : 'comments'}`] : []),
    ];
    return parts.length > 0 ? parts.join(', ') : null;
  }

  /** What waits for the owner in each review session of `sessionIds`. */
  newComments(sessionIds: string[]): ResultOf<'reviews.newComments'> {
    return sessionIds.map((sessionId) => {
      const review = this.store.review(sessionId);
      if (!review) return { sessionId, ids: [], concerns: [], advice: null };
      const concerns = concernsOf(review, { agentRuns: this.sessions.agentRunning(sessionId) });
      return {
        sessionId,
        ids: newComments(review).map(({ id }) => id),
        concerns: concerns.filter(({ group }) => group === 'needs_you').map(({ id }) => id),
        advice: adviceOf(review, this.momentOf(sessionId))?.outcome ?? null,
      };
    });
  }

  /** Records that the owner saw the comments `ids` on the host, as `reviews.markSeen` says. */
  markSeen(sessionId: string, ids: string[], versions?: Record<string, string>): null {
    const review = this.reviewOf(sessionId);
    const displayed = new Set(ids);
    const seen = newComments(review)
      .filter(
        ({ id, body }) =>
          displayed.has(id) && (versions === undefined || versions[id] === textId(body)),
      )
      .map(({ id }) => id);
    if (seen.length === 0) return null;
    this.store.updateReview(sessionId, { seenComments: [...review.seenComments, ...seen] });
    this.notifier.changed('reviews', sessionId);
    return null;
  }

  /** Whether what the agent of the review session waits for is over. */
  isOver({ id, state, attention, attentionKind, waitingSince }: Session): boolean {
    const review = this.store.review(id);
    const end = review && endOf(review);
    if (state === 'waiting')
      return this.turnOf(id) === 'approved' || (end !== null && (waitingSince ?? 0) <= end);
    if (state !== 'needs_you' || attentionKind !== 'question' || end === null) return false;
    // The owner can go on with the agent after the end, and it can ask again.
    const { attentionAt } = this.store.activitySummary(id, attention);
    return attentionAt !== null && attentionAt <= end;
  }

  /**
   * Idle and waiting sessions show “Needs you” for review advice, pending suggestions or unread
   * comments that notify the owner, unless the target still needs verification. Approval ends
   * the agent's wait. Closing the pull request ends its wait and earlier questions.
   * The stored state does not change.
   */
  asShown<T extends Session>(sessions: T[]): T[] {
    return sessions.map((stored) => {
      if (!stored.review || stored.needsReopen) return stored;
      const session = this.isOver(stored)
        ? {
            ...stored,
            state: 'idle' as const,
            attention: null,
            attentionKind: null,
            attentionOptions: null,
            waitingSince: null,
          }
        : stored;
      const review = this.store.review(session.id);
      if (!review) return session;
      const moment = this.momentOf(session.id);
      const turn = reviewTurn(review, moment);
      const shown = turn ? { ...session, review: { ...stored.review, turn } } : session;
      if (session.state !== 'waiting' && session.state !== 'idle') return shown;
      if (turn === 'verifying') return shown;
      const attention = this.waitingFor(review, moment);
      if (attention === null) return shown;
      return {
        ...session,
        state: 'needs_you',
        attention,
        attentionKind: 'review',
        attentionOptions: null,
        waitingSince: null,
      };
    });
  }

  /**
   * Gives the comment of the discussion `threadId` the text `body` of the agent, and answers the
   * agent. A line comment is a proposal again. Rejects with `invalid` for a comment that left
   * the review, and with `outdated` when the comment has another text than the one that `readId`
   * names.
   */
  updateDiscussed(
    sessionId: string,
    threadId: number,
    readId: string,
    body: string,
  ): Promise<string> {
    return this.inTurn(sessionId, async () => {
      const review = this.reviewOf(sessionId);
      const text = checkedBody(body);
      const thread = this.store.getThread(threadId);
      if (thread?.sessionId !== sessionId || !thread.about)
        throw new RpcError(
          `${threadId} is no discussion about a comment of this review`,
          'invalid',
        );
      const { about } = thread;
      const comment = about.kind === 'comment' ? this.store.reviewComment(about.id) : null;
      const line = comment?.state === 'draft' || comment?.state === 'proposed' ? comment : null;
      const overall = about.kind === 'overall' && review.overall?.body ? review.overall : null;
      const current = line ?? overall;
      if (!current)
        throw new RpcError(
          comment?.state === 'rejected'
            ? 'The owner rejected this comment, so it keeps its text.'
            : 'This comment is no longer in the review, so it keeps its text.',
          'invalid',
        );
      if (textId(current.body) !== readId)
        throw new RpcError(
          `The comment has another text than the one that you read, so it keeps it. The text now, with text_id ${textId(current.body)}:\n${current.body}\nIf the owner did not ask for a change of this text, ask them with reply_to_comment.`,
          'outdated',
        );
      if (text === current.body) return 'The comment has this text already.';
      if (line)
        this.store.updateReviewComment(line.id, {
          body: text,
          // The words from before the discussion stay, also when the agent updates twice.
          previous: line.state === 'proposed' ? (line.previous ?? line.body) : line.body,
          state: 'proposed',
        });
      if (line) this.keepSuggestion(sessionId, line.id);
      else if (overall)
        this.store.updateReview(sessionId, {
          // The agent can still have the code of the earlier head, so the head stays.
          overall: {
            ...overall,
            body: text,
            previous: overall.previous ?? { body: overall.body, by: overall.by },
            by: 'agent',
            at: Date.now(),
          },
        });
      this.store.updateThread(threadId, { appliedAt: Date.now() });
      this.notifier.changed('reviews', sessionId);
      return `${
        line
          ? 'Updated the comment. The owner accepts it before it goes out.'
          : overall?.proposed
            ? 'Updated the overall comment. The owner adds it to the review before it goes out.'
            : 'Updated the overall comment.'
      } Its text_id is now ${textId(text)}.`;
    });
  }

  private privateThreads(sessionId: string, root: string): Thread[] {
    // Each private thread of a review session has the head of its lines until its code changes.
    const following = this.store.threadsWrittenAt(sessionId);
    return this.store
      .threadsOf(sessionId)
      .filter((thread) => thread.host === null && thread.root === root)
      .map((thread) =>
        following.has(thread.id) || thread.about ? thread : { ...thread, outdated: true },
      );
  }

  /**
   * The files that the pull request changes in another way than at the commit of the owner's
   * newest review. Null before the first review, and when the main checkout lacks the commit.
   * Call it only in a turn of the review.
   */
  private async changedSinceReview(review: ReviewRecord): Promise<string[] | null> {
    const { sessionId, reviewedHead, head, base, mainCheckout } = review;
    if (reviewedHead === null) return null;
    if (!(await hasCommit(mainCheckout, reviewedHead))) return null;
    await this.pinNow(review, reviewRefs(sessionId).reviewed, reviewedHead).catch(() => {});
    const reviewedBase = await reviewedBaseOf(review);
    if (reviewedBase === null) return null;
    const commits = [reviewedBase, reviewedHead, base, head].join(' ');
    const known = this.sinceReview.get(sessionId);
    if (known?.commits === commits) return known.files;
    let sure = true;
    try {
      const files = [
        ...(await pinnedDiffChanges(
          mainCheckout,
          { base: reviewedBase, head: reviewedHead },
          { base, head },
          () => (sure = false),
        )),
      ];
      if (sure) this.sinceReview.set(sessionId, { commits, files });
      return files;
    } catch {
      return null;
    }
  }

  /**
   * Makes sure that the main checkout of the review has the commit `commit`, fetched by its id
   * when it lacks it. Sets no ref: pin the commit in a turn of the review with `pinNow`. False
   * when the fetch fails. After a failed fetch, the commit counts as gone for a few minutes, so
   * that each read does not wait for a fetch.
   */
  async ensureCommit(review: ReviewRecord, commit: string): Promise<boolean> {
    const key = `${review.sessionId} ${commit}`;
    if (!(await hasCommit(review.mainCheckout, commit))) {
      if (Date.now() - (this.missing.get(key) ?? -Infinity) < MISSING_COMMIT_MS) return false;
      if (!(await fetchCommits(review.mainCheckout, [commit], this.fetchTimeoutMs))) {
        this.missing.set(key, Date.now());
        return false;
      }
    }
    this.missing.delete(key);
    return true;
  }

  /**
   * Points the ref `ref` of the review `review` at the commit `commit`, unless its session is
   * archived: the archive deletes the refs of the review in a turn of its own. Call it only in
   * a turn of the review. Rejects when git fails.
   */
  async pinNow(review: ReviewRecord, ref: string, commit: string): Promise<boolean> {
    if (this.store.getSession(review.sessionId)?.state === 'archived') return false;
    await pinCommit(review.mainCheckout, ref, commit);
    return true;
  }

  /** Deletes every ref that pins a commit of the review of the session `sessionId`. */
  unpin(sessionId: string): Promise<void> {
    return this.inTurn(sessionId, async () => {
      const review = this.store.review(sessionId);
      if (review) await unpinCommits(review.mainCheckout, reviewRefs(sessionId).prefix);
      this.sinceReview.delete(sessionId);
    });
  }

  /** The workspace of the review worktree `root`, with the files of the pinned diff. */
  private async workspace(
    sessionId: string,
    root: string,
    review: ReviewRecord,
    files: DiffFile[],
    /** True to show every file as not reviewed. */
    noMarks: boolean,
  ): Promise<Workspace> {
    const { mainCheckout, head, base } = review;
    const heads = new Map<string, string | null>();
    for (const file of files)
      if (file.status !== 'deleted' && !file.binary)
        heads.set(file.path, await showFilePrefix(mainCheckout, head, file.path, HEAD_BYTES));
    const wanted = files.flatMap((file) => importCandidates(file) ?? []);
    const before = [...new Set(wanted.flatMap((paths) => paths.before))];
    const after = [...new Set(wanted.flatMap((paths) => paths.after))];
    const moves = fileMoves(
      files,
      before.length > 0 ? await filesAt(mainCheckout, base, before) : new Set(),
      after.length > 0 ? await filesAt(mainCheckout, head, after) : new Set(),
    );
    const changes = groupChanges({
      root,
      files,
      landed: new Set(),
      landedRef: null,
      generated: await generatedByAttributes(
        root,
        files.map((file) => file.path),
      ),
      moves,
      coverage: null,
      links: this.store.testLinksOf(sessionId, root),
      reviewed: noMarks ? new Set() : this.store.reviewedOf(sessionId, root),
      explanations: this.store.explanationsOf(sessionId, root),
      headOf: (file) => heads.get(file.path) ?? null,
    });
    return {
      sessionId,
      root,
      name: basename(root),
      isGit: true,
      base,
      baseRef: `origin/${review.baseRefName}`,
      branch: await currentBranch(root),
      diff: files,
      changes,
      coverageAt: null,
      coverageStale: false,
      pullRequest: { number: review.number, url: review.url, state: review.state },
    };
  }

  /**
   * The file at `path` at the pinned head, or at the pinned merge base for `side` "base".
   * Rejects with `invalid` for a session that is no review session, and with `outdated` when
   * the commit `at` is given and is not the current pin of that side.
   */
  async readFile(
    sessionId: string,
    path: string,
    side: 'head' | 'base' = 'head',
    at?: string,
  ): Promise<ResultOf<'reviews.readFile'>> {
    const review = this.reviewOf(sessionId);
    const commit = side === 'base' ? review.base : review.head;
    if (at !== undefined && at !== commit)
      throw new RpcError(`the pinned ${side} is ${commit}, not ${at}`, 'outdated');
    return { content: await fileAt(review.mainCheckout, commit, path) };
  }

  /** The file at `path` in the commit of a sent review, as `reviews.readCommitFile` says. */
  async readCommitFile(
    sessionId: string,
    path: string,
    commit: string,
  ): Promise<ResultOf<'reviews.readCommitFile'>> {
    const review = this.reviewOf(sessionId);
    if (!review.hostData.sentReviews.some((sent) => sent.commitOid === commit))
      throw new RpcError(`${commit} is not the commit of a sent review`, 'invalid');
    // A commit id of the host goes into a git command line.
    if (!isCommitId(commit)) return { content: null, gone: true };
    if (!(await this.ensureCommit(review, commit))) {
      const ref = this.hosts.parseUrl(review.url);
      const host = ref ? this.hosts.get(ref) : null;
      const there =
        ref && (await host?.hasCommit({ ...ref, kind: 'pr' }, commit).catch(() => null));
      if (there === false) return { content: null, gone: true };
      // The next read tries the fetch again at once.
      this.missing.delete(`${sessionId} ${commit}`);
      throw new RpcError('sessionhub could not fetch the commit of this review', 'unavailable');
    }
    return { content: await fileAt(review.mainCheckout, commit, path), gone: false };
  }

  /**
   * Posts `text` with `post`. The host can take a comment and lose its answer, so a retry for the
   * same `key` first looks with `find`, then sends the first text. `held` has the known comment ids.
   */
  private async postOnce(
    key: string,
    text: string,
    held: Set<string>,
    find: (first: FirstPost) => Promise<string | null>,
    post: (text: string) => Promise<string>,
  ): Promise<{ id: string; sent: string }> {
    const first = this.unsure.get(key);
    const earlier = first ? await find(first) : null;
    const started = { since: Date.now(), held, sent: text };
    const { sent } = first ?? started;
    try {
      const id = earlier ?? (await post(sent));
      this.unsure.delete(key);
      return { id, sent };
    } catch (error) {
      this.unsure.set(key, first ?? started);
      throw error;
    }
  }

  /** Posts a public reply at once, as `reviews.reply` says, and shows it before the next read. */
  reply({
    sessionId,
    target,
    body,
    settle = false,
  }: ParamsOf<'reviews.reply'>): Promise<ResultOf<'reviews.reply'>> {
    const group = settle ? 'settled' : 'waiting';
    return this.inOwnerTurn(sessionId, async () => {
      const review = this.reviewOf(sessionId);
      const text = checkedBody(body);
      const ref = this.hosts.parseUrl(review.url);
      const host = ref ? this.hosts.get(ref) : null;
      if (!ref || !host)
        throw new RpcError(`sessionhub cannot reach the host of ${review.url}`, 'unavailable');
      const { hostData, hostThreads } = review;
      const posted = ({ id, sent }: { id: string; sent: string }): HostComment => ({
        id,
        author: { login: hostData.viewer ?? host.viewer() ?? '', bot: false },
        body: sent,
        createdAt: Date.now(),
        editedAt: null,
      });
      const once = async (
        sent: string,
        comments: HostComment[],
        find: (first: FirstPost) => Promise<string | null>,
        post: (sent: string) => Promise<string>,
      ) => {
        const held = new Set(comments.map(({ id }) => id));
        const key = JSON.stringify([sessionId, target, text]);
        return posted(await this.postOnce(key, sent, held, find, post));
      };
      try {
        if (target.kind === 'thread') {
          const thread = hostThreads.find((each) => each.id === target.threadId);
          if (!thread)
            throw new RpcError(`the review has no host thread ${target.threadId}`, 'invalid');
          // GitHub adds a thread reply to the pending review of the owner, where nobody else sees it.
          if (review.pendingReview || (await host.hasPendingReview({ ...ref, kind: 'pr' })))
            throw new RpcError(PENDING_REVIEW_TEXT, 'pending_review');
          const comment = await once(
            text,
            thread.comments,
            ({ sent, since, held }) => host.findOwnReply(thread.id, sent, since, held),
            (sent) => host.reply(thread.id, sent),
          );
          // An app can report comments as seen while the reply is on its way.
          const { seenComments, following } = this.reviewOf(sessionId);
          const sentReplies = [...new Set([...(following.sentReplies ?? []), comment.id])];
          const answered = { ...thread, comments: withComment(thread.comments, comment) };
          const next = { ...review, following: { ...following, sentReplies } };
          this.store.updateReview(sessionId, {
            seenComments: [...new Set([...seenComments, ...answered.comments.map(({ id }) => id)])],
            hostThreads: hostThreads.map((each) => (each === thread ? answered : each)),
            following: next.following,
            ...this.marked(next, answered, group),
          });
        } else if (target.kind === 'point') {
          const point = this.pointOf(review, target.id);
          const quoted = `> ${point.quote.replaceAll('\n', '\n> ')}\n\n${text}`;
          const comment = await once(
            quoted.length > MAX_BODY ? quoteStart(hostData.viewer!, point.quote, text) : quoted,
            hostData.comments,
            ({ sent, since, held }) =>
              host.findOwnComment({ ...ref, kind: 'pr' }, sent, since, held),
            (sent) => host.addComment({ ...ref, kind: 'pr' }, sent),
          );
          const { following } = this.reviewOf(sessionId);
          const sentReplies = [...new Set([...(following.sentReplies ?? []), comment.id])];
          const answered = {
            ...review,
            hostData: { ...hostData, comments: withComment(hostData.comments, comment) },
            following: { ...following, sentReplies },
          };
          const since = withMatches(point.since, [{ kind: 'comment', id: comment.id }], answered);
          const marked = this.pointMarked(answered, { ...point, since }, group);
          this.store.updateReview(sessionId, {
            hostData: answered.hostData,
            ...marked,
            following: { ...marked.following!, sentReplies },
          });
        } else {
          const answered =
            target.kind === 'comment'
              ? [...hostData.comments, ...hostData.reviews, ...hostData.sentReviews].find(
                  (each) => each.id === target.commentId,
                )
              : null;
          if (answered === undefined)
            throw new RpcError('the review does not have this comment', 'invalid');
          const item = { ...ref, kind: 'pr' } as const;
          const comment = await once(
            answered ? quoteStart(answered.author.login, answered.body, text) : text,
            hostData.comments,
            ({ sent, since, held }) => host.findOwnComment(item, sent, since, held),
            (sent) => host.addComment(item, sent),
          );
          const current = this.reviewOf(sessionId);
          const sentReplies = [...new Set([...(current.following.sentReplies ?? []), comment.id])];
          this.store.updateReview(sessionId, {
            hostData: { ...hostData, comments: withComment(hostData.comments, comment) },
            following: { ...current.following, sentReplies },
            // The owner can post it without a look at the other comments.
            seenComments: [...current.seenComments, ...(answered ? [answered.id] : []), comment.id],
          });
        }
      } finally {
        this.countWrite(sessionId);
      }
      this.notifier.changed('reviews', sessionId);
      return null;
    });
  }

  /** The change that stores what the owner decided about the concern in `thread`. */
  private marked(
    review: ReviewRecord,
    thread: HostReviewThread,
    group: ConcernMark['group'],
  ): Partial<ReviewRecord> {
    const {
      hostData: { viewer },
      hostThreads,
      concernMarks,
      following,
    } = review;
    if (viewer === null || !isConcern(thread, review)) return {};
    const { id, resolved } = thread;
    const wasResolved = hostThreads.find((each) => each.id === id)?.resolved;
    const reopened = !resolved && (wasResolved || concernMarks[id]?.reopened);
    const mark = {
      ...markOf(thread, review, group, following.code),
      ...(reopened ? { reopened: true as const } : {}),
    };
    return { concernMarks: { ...concernMarks, [id]: mark } };
  }

  /** The point `id` that is a concern. Rejects with `invalid` when the review does not have it. */
  private pointOf(review: ReviewRecord, id: string): Point {
    const point = openPoints(review).find((each) => each.id === id);
    if (!point) throw new RpcError(`the review has no concern ${id}`, 'invalid');
    return point;
  }

  /** The change that stores `point` and what the owner decided about it. */
  private pointMarked(
    review: ReviewRecord,
    point: Point,
    group: ConcernMark['group'],
  ): Partial<ReviewRecord> {
    const { concernMarks } = review;
    const { seenComments, following } = this.reviewOf(review.sessionId);
    const matched = point.since.flatMap((each) => (each.kind === 'comment' ? each.id : []));
    return {
      concernMarks: { ...concernMarks, [point.id]: markOfPoint(review, point, group) },
      seenComments: [...new Set([...seenComments, ...matched])],
      following: withPoint(following, point),
    };
  }

  /** The change that stores `point` as open, for a new decision of the agent. */
  private pointOpened(
    { following, concernMarks }: ReviewRecord,
    point: Point,
  ): Partial<ReviewRecord> {
    const { [point.id]: _, ...concerns } = following.concerns;
    const { [point.id]: mark, ...others } = concernMarks;
    return {
      following: withPoint({ ...following, concerns }, point),
      ...(mark?.group === 'settled' ? { concernMarks: others } : {}),
    };
  }

  /** Changes a point of a comment of the owner, as `reviews.editPoint` says. */
  editPoint({
    sessionId,
    id,
    action,
    commentId,
  }: ParamsOf<'reviews.editPoint'>): Promise<ResultOf<'reviews.editPoint'>> {
    return this.inOwnerTurn(sessionId, async () => {
      const review = this.reviewOf(sessionId);
      const { following } = review;
      const point = pointsOf(review).find((each) => each.id === id);
      if (!point) throw new RpcError(`the review has no point ${id}`, 'invalid');
      const changedAt = Date.now();
      if (action === 'unmatch') {
        const since = point.since.filter((each) => each.kind === 'commit' || each.id !== commentId);
        if (commentId === undefined || since.length === point.since.length)
          throw new RpcError(`the comment ${commentId} is not matched to ${id}`, 'invalid');
        // The agent and the owner decided with the wrong comment in mind.
        const unmatched = [...point.unmatched, commentId];
        const next = { ...point, since, unmatched, changedAt };
        this.store.updateReview(sessionId, this.pointOpened(review, next));
      } else if (action === 'remove') {
        this.store.updateReview(sessionId, {
          following: withPoint(following, { ...point, removed: true, changedAt }),
        });
      } else {
        const next = { ...point, removed: false, changedAt };
        this.store.updateReview(sessionId, this.pointOpened(review, next));
      }
      this.notifier.changed('reviews', sessionId);
      return null;
    });
  }

  /** Makes a concern of a comment of the owner, as `reviews.markConcern` says. */
  markConcern({
    sessionId,
    commentId,
  }: ParamsOf<'reviews.markConcern'>): Promise<ResultOf<'reviews.markConcern'>> {
    return this.inOwnerTurn(sessionId, async () => {
      const review = this.reviewOf(sessionId);
      const comment = ownerComments(review).find(({ id }) => id === commentId);
      if (!comment) throw new RpcError(`the owner has no comment ${commentId}`, 'invalid');
      const marked = pointsOf(review).find(
        (point) => point.commentId === commentId && point.by === 'you',
      );
      if (marked && !marked.removed) return null;
      const point: Point = {
        id: `point-${randomUUID().slice(0, 8)}`,
        commentId,
        text: comment.body,
        quote: comment.body,
        by: 'you',
        since: [],
        unmatched: [],
        ...marked,
        removed: false,
        changedAt: Date.now(),
      };
      this.store.updateReview(sessionId, this.pointOpened(review, point));
      this.notifier.changed('reviews', sessionId);
      return null;
    });
  }

  /** Stores the decision of the owner about `thread`, whose comments they saw. */
  private decided(
    review: ReviewRecord,
    thread: HostReviewThread,
    settled: boolean,
    resolvedOnHost?: boolean,
  ): void {
    const { sessionId, hostThreads } = review;
    const { seenComments, following } = this.reviewOf(sessionId);
    const resolvedThreads =
      resolvedOnHost === undefined
        ? following.resolvedThreads
        : resolvedOnHost
          ? [...new Set([...(following.resolvedThreads ?? []), thread.id])]
          : (following.resolvedThreads ?? []).filter((id) => id !== thread.id);
    const nextFollowing: Following = {
      ...following,
      concerns: withReopened(following.concerns, [thread]),
      ...(resolvedThreads ? { resolvedThreads } : {}),
    };
    this.store.updateReview(sessionId, {
      hostThreads: hostThreads.map((each) => (each.id === thread.id ? thread : each)),
      following: nextFollowing,
      seenComments: [...new Set([...seenComments, ...thread.comments.map(({ id }) => id)])],
      ...this.marked(
        { ...review, following: nextFollowing },
        thread,
        settled ? 'settled' : 'waiting',
      ),
    });
    this.notifier.changed('reviews', sessionId);
  }

  private async setResolved(
    host: CodeHost,
    sessionId: string,
    threadId: string,
    resolved: boolean,
  ): Promise<void> {
    await host.setResolved(threadId, resolved);
    this.resolveWrites.set(`${sessionId} ${threadId}`, this.writes(sessionId) + 1);
  }

  /** Resolves or reopens a thread on the host, as `reviews.resolveThread` says. */
  resolveThread({
    sessionId,
    threadId,
    resolved,
  }: ParamsOf<'reviews.resolveThread'>): Promise<ResultOf<'reviews.resolveThread'>> {
    return this.inOwnerTurn(sessionId, async () => {
      const review = this.reviewOf(sessionId);
      const thread = review.hostThreads.find((each) => each.id === threadId);
      if (!thread) throw new RpcError(`the review has no host thread ${threadId}`, 'invalid');
      const host = this.hostOf(review);
      try {
        await this.setResolved(host, sessionId, threadId, resolved);
        const resolvedBy = resolved ? (review.hostData.viewer ?? host.viewer()) : null;
        this.decided(review, { ...thread, resolved, resolvedBy }, resolved, resolved);
      } finally {
        this.countWrite(sessionId);
      }
      return null;
    });
  }

  /**
   * Resolves the thread `threadId` on the host, where the agent settled it, or reopens it, where
   * the agent still waits for the author. The agent hears nothing of it. Call it in a turn of the
   * review.
   */
  async resolveForAgent(sessionId: string, threadId: string, resolved: boolean): Promise<void> {
    const host = this.hostOf(this.reviewOf(sessionId));
    try {
      await this.setResolved(host, sessionId, threadId, resolved);
      const current = this.reviewOf(sessionId);
      const { hostThreads, hostData, following } = current;
      const viewer = hostData.viewer ?? host.viewer();
      const now = hostThreads.map((thread) =>
        thread.id === threadId
          ? { ...thread, resolved, resolvedBy: resolved ? viewer : null }
          : thread,
      );
      const { concerns, heard } = following;
      const { closed: _, ...found } = { ...concerns[threadId]! };
      const resolvedThreads = following.resolvedThreads?.filter((id) => id !== threadId);
      const state = stateOfThread(
        now.find(({ id }) => id === threadId)!,
        {
          ...current,
          hostData: { ...hostData, viewer },
        },
      );
      this.store.updateReview(sessionId, {
        hostThreads: now,
        following: {
          ...following,
          ...(resolvedThreads ? { resolvedThreads } : {}),
          concerns: {
            ...concerns,
            [threadId]: {
              ...found,
              resolved,
              ...(resolved ? { closed: true as const } : {}),
            },
          },
          heard: heard && { ...heard, threads: { ...heard.threads, [threadId]: state } },
        },
      });
      this.notifier.changed('reviews', sessionId);
    } finally {
      this.countWrite(sessionId);
    }
  }

  /** Settles or opens a concern in sessionhub only, as `reviews.settle` says. */
  settle({
    sessionId,
    id,
    settled,
  }: ParamsOf<'reviews.settle'>): Promise<ResultOf<'reviews.settle'>> {
    return this.inOwnerTurn(sessionId, async () => {
      const review = this.reviewOf(sessionId);
      const thread = review.hostThreads.find((each) => each.id === id);
      if (thread && isConcern(thread, review)) {
        this.decided(review, thread, settled);
        return null;
      }
      const group = settled ? 'settled' : 'waiting';
      this.store.updateReview(sessionId, this.pointMarked(review, this.pointOf(review, id), group));
      this.notifier.changed('reviews', sessionId);
      return null;
    });
  }

  /**
   * Ties each discussion about a comment that went out to its thread on the host. Call it in a
   * turn of the review, after a read of the host threads.
   */
  tieDiscussionsNow(sessionId: string): boolean {
    const review = this.reviewOf(sessionId);
    const plain = (text: string) => text.replace(/\r\n?/g, '\n').trim();
    const taken = new Set<string>();
    let tied = false;
    for (const { id, about } of this.store.threadsOf(sessionId)) {
      if (about?.kind !== 'comment') continue;
      const comment = this.store.reviewComment(about.id);
      if (comment?.state !== 'submitted' || comment.hostReviewId === null) continue;
      const thread = review.hostThreads.find(
        (each) =>
          !taken.has(each.id) &&
          each.path === comment.path &&
          (each.originalLine ?? each.line) === comment.toLine &&
          each.reviewId === comment.hostReviewId &&
          plain(each.comments[0]?.body ?? '') === plain(comment.body),
      );
      if (!thread) continue;
      taken.add(thread.id);
      this.store.updateThread(id, { about: { kind: 'hostThread', id: thread.id } });
      tied = true;
    }
    return tied;
  }

  /**
   * Adds a draft of the owner. A line comment refuses with `outdated` a `head` that is not the
   * pinned head, and with `invalid` lines that are not all on the new side of one hunk of the
   * pinned diff. A reply copies the path and the lines of the host thread `replyTo`, and refuses
   * with `invalid` a thread that the review does not have. Both refuse an empty body with
   * `invalid`, and a session that is no review session.
   */
  addDraft(params: ParamsOf<'reviews.addDraft'>): Promise<ResultOf<'reviews.addDraft'>> {
    return this.inOwnerTurn(params.sessionId, () => this.addDraftNow(params));
  }

  private async addDraftNow(
    params: ParamsOf<'reviews.addDraft'>,
  ): Promise<ResultOf<'reviews.addDraft'>> {
    const review = this.reviewOf(params.sessionId);
    const body = checkedBody(params.body);
    let place: Pick<ReviewComment, 'path' | 'fromLine' | 'toLine' | 'replyTo'>;
    if ('replyTo' in params) {
      const thread = review.hostThreads.find((each) => each.id === params.replyTo);
      if (!thread) throw new RpcError(`the review has no host thread ${params.replyTo}`, 'invalid');
      place = {
        path: thread.path,
        fromLine: thread.line === null ? null : thread.startLine,
        toLine: thread.line,
        replyTo: thread.id,
      };
    } else {
      await this.checkLines(review, params.path, params.fromLine, params.toLine, params.head);
      place = {
        path: params.path,
        fromLine: params.fromLine,
        toLine: params.toLine,
        replyTo: null,
      };
    }
    const comment = this.store.insertReviewComment(params.sessionId, {
      sessionId: params.sessionId,
      ...place,
      body,
      origin: params.origin === 'answer' ? 'answer' : 'you',
      state: 'draft',
      outdated: false,
      writtenAt: review.head,
    });
    this.notifier.changed('reviews', params.sessionId);
    return publicComment(comment);
  }

  /**
   * Acts on the comment `id` of the review. `accept` takes only a proposal, and `delete` only a
   * draft. `reject` and `edit` take both, and an edit leaves a draft. `undo` takes a comment that
   * was rejected since the last Submit, and `restore` one that the agent updated. An edit of
   * the lines refuses a missing `head` with `invalid`, a `head` that is not the pinned head
   * with `outdated`, and lines that are not in one hunk of the pinned diff with `invalid`.
   * Every other refusal has the code `invalid`: a submitted comment, any action that the state
   * of the comment does not take, a comment of another review, and an empty body.
   */
  updateComment(
    params: ParamsOf<'reviews.updateComment'>,
  ): Promise<ResultOf<'reviews.updateComment'>> {
    return this.inOwnerTurn(params.sessionId, () => this.updateCommentNow(params));
  }

  private async updateCommentNow(
    params: ParamsOf<'reviews.updateComment'>,
  ): Promise<ResultOf<'reviews.updateComment'>> {
    const review = this.reviewOf(params.sessionId);
    const comment = this.store
      .reviewComments(params.sessionId)
      .find((each) => each.id === params.id);
    if (!comment) throw new RpcError(`the review has no comment ${params.id}`, 'invalid');
    const refuse = () => {
      throw new RpcError(`a ${comment.state} comment cannot take ${params.action}`, 'invalid');
    };
    let patch: Partial<ReviewCommentRecord>;
    switch (params.action) {
      case 'accept':
        if (comment.state !== 'proposed') refuse();
        checkReplaces(params.replaces, comment.body);
        patch = { state: 'draft' };
        break;
      case 'reject':
        if (comment.state !== 'proposed' && comment.state !== 'draft') refuse();
        checkReplaces(params.replaces, comment.body);
        patch = { state: 'rejected', rejectedFrom: comment.state };
        break;
      case 'undo':
        if (comment.state !== 'rejected' || comment.rejectedFrom === null) refuse();
        patch = { state: comment.rejectedFrom!, rejectedFrom: null };
        break;
      case 'restore':
        if ((comment.state !== 'proposed' && comment.state !== 'draft') || !comment.previous)
          refuse();
        checkReplaces(params.replaces, comment.body);
        patch = { body: comment.previous!, previous: null };
        break;
      case 'delete':
        if (comment.state !== 'draft') refuse();
        checkReplaces(params.replaces, comment.body);
        this.store.deleteReviewComment(comment.id);
        this.notifier.changed('reviews', params.sessionId);
        return null;
      case 'edit': {
        if (comment.state !== 'proposed' && comment.state !== 'draft') refuse();
        patch = { state: params.proposed ? comment.state : 'draft' };
        if (params.body !== undefined) {
          checkReplaces(params.replaces, comment.body);
          Object.assign(patch, { body: checkedBody(params.body), previous: null });
        }
        if (params.toLine !== undefined || params.fromLine !== undefined) {
          if (comment.replyTo !== null)
            throw new RpcError('a reply keeps the lines of its host thread', 'invalid');
          if (params.head === undefined)
            throw new RpcError(
              'an edit of the lines needs the head they were picked at',
              'invalid',
            );
          const fromLine = params.fromLine === undefined ? comment.fromLine : params.fromLine;
          const toLine = params.toLine ?? comment.toLine!;
          await this.checkLines(review, comment.path, fromLine, toLine, params.head);
          Object.assign(patch, { fromLine, toLine, writtenAt: review.head, outdated: false });
        }
        break;
      }
      default:
        throw new RpcError(`unknown action ${String(params.action)}`, 'invalid');
    }
    this.store.updateReviewComment(comment.id, patch);
    if (params.action === 'edit') this.keepSuggestion(params.sessionId, comment.id);
    // The head and the base can have moved while the comment was rejected.
    if (params.action === 'undo') {
      if (this.behindHead(review)) await this.moveNow(review);
      await this.outdateOutsideDiffNow(params.sessionId);
    }
    const updated = this.store.reviewComment(comment.id)!;
    this.notifier.changed('reviews', params.sessionId);
    return publicComment(updated);
  }

  /** Leaves the suggestion `id`, which the owner had a say in, to the owner. */
  private keepSuggestion(sessionId: string, id: number): void {
    const { following } = this.reviewOf(sessionId);
    const editedSuggestions = [...new Set([...following.editedSuggestions, id])];
    this.store.updateReview(sessionId, { following: { ...following, editedSuggestions } });
  }

  /**
   * Asks the review session to propose comments for the whole pull request.
   * Returns false if delivery cannot be confirmed.
   */
  async propose(sessionId: string): Promise<ResultOf<'reviews.propose'>> {
    const review = this.reviewOf(sessionId);
    await this.sessions.refreshAgents();
    const message = reviewProposeMessage(
      pullRequestOf(review),
      review.hostThreads,
      this.store.reviewComments(sessionId),
    );
    const label = { from: 'owner', purpose: 'a request to propose review comments' } as const;
    let previous: SuggestionRequest | null;
    let at: number;
    return this.sessions.deliverToAgent(sessionId, message, {
      label,
      beforeSubmit: () => {
        previous = this.reviewOf(sessionId).suggestions;
        at = Math.max(Date.now(), (previous?.at ?? 0) + 1);
        this.updateSuggestions(sessionId, { state: 'asked', at, found: 0 });
      },
      onInboxRejected: () => {
        const current = this.store.review(sessionId)?.suggestions;
        if (current?.at === at && current.state === 'asked' && current.found === 0)
          this.updateSuggestions(sessionId, previous);
      },
      onSubmitted: () => {
        this.store.updateReview(sessionId, { proposedOnce: true });
        this.notifier.changed('reviews', sessionId);
      },
    });
  }

  /** Asks the review session for an update for the author, as `reviews.askUpdate` says. */
  async askUpdate(sessionId: string): Promise<ResultOf<'reviews.askUpdate'>> {
    await this.sessions.refreshAgents();
    return this.inTurn(sessionId, async () => this.askUpdateNow(sessionId));
  }

  private askUpdateNow(sessionId: string): boolean {
    const review = this.reviewOf(sessionId);
    const { author, owner } = concernsForUpdate(review, this.momentOf(sessionId));
    if (review.endedAt !== null || author.length + owner.length === 0)
      throw new RpcError('No concern is open.', 'invalid');
    if (author.length === 0) {
      this.openUpdate(review);
      this.writeUpdateNow(sessionId, []);
      return true;
    }
    const waiting = new Set(author.map(({ id }) => id));
    const message = reviewUpdateMessage(
      pullRequestOf(review),
      allConcerns(review)
        .filter(({ id }) => waiting.has(id))
        .map((concern) => followed(concern, review)),
    );
    const label = { from: 'owner', purpose: 'a request to write an update' } as const;
    if (!this.sessions.sendToAgent(sessionId, message, { label })) return false;
    this.openUpdate(review);
    return true;
  }

  /** Stores that the agent works on an update from now on, and keeps the text from before. */
  private openUpdate(review: ReviewRecord): void {
    const { sessionId, following } = review;
    const askedBasis = updateBasis(review, this.momentOf(sessionId));
    const { body = '', decisions = null, basis = askedBasis } = following.update ?? {};
    this.storeUpdate(sessionId, {
      state: 'asked',
      at: Date.now(),
      body,
      decisions,
      basis,
      askedBasis,
      ...(following.update ? { textAt: textAtOf(following.update) } : {}),
    });
  }

  private storeUpdate(sessionId: string, update: Following['update']): void {
    const { following } = this.reviewOf(sessionId);
    this.store.updateReview(sessionId, { following: { ...following, update } });
    this.notifier.changed('reviews', sessionId);
  }

  /** Stores what the agent wrote for the update that the owner asked for, and answers the agent. */
  writeUpdate(sessionId: string, entries: UpdateEntry[]): Promise<string> {
    return this.inTurn(sessionId, async () => {
      this.writeUpdateNow(sessionId, entries);
      return 'The owner has the draft. They edit it and post it, or not.';
    });
  }

  private writeUpdateNow(sessionId: string, entries: UpdateEntry[]): void {
    const review = this.store.review(sessionId);
    if (!review) throw new RpcError('This tool works only in a review session.', 'invalid');
    const { update } = review.following;
    if (update?.state !== 'asked')
      throw new RpcError('The owner did not ask for an update.', 'invalid');
    const draft = draftOf(review, this.momentOf(sessionId), entries);
    const { at, basis, askedBasis = basis } = update;
    this.storeUpdate(sessionId, { state: 'ready', at, ...draft, basis: askedBasis });
  }

  /** Posts an update on the pull request, as `reviews.postUpdate` says. */
  postUpdate({
    sessionId,
    draft: shown,
    body,
    decisions,
  }: ParamsOf<'reviews.postUpdate'>): Promise<ResultOf<'reviews.postUpdate'>> {
    return this.inTurn(sessionId, async () => {
      const { hostData, following, url } = this.reviewOf(sessionId);
      const draft = currentDraft(following, this.momentOf(sessionId));
      if (draft?.state !== 'ready' || draft.at !== shown)
        throw new RpcError('The draft changed since you read it.', 'outdated');
      const line = decisions ? draft.decisions : null;
      const text = checkedBody(line ? [body.trimEnd(), line].filter(Boolean).join('\n\n') : body);
      const ref = this.hosts.parseUrl(url);
      const host = ref ? this.hosts.get(ref) : null;
      if (!ref || !host)
        throw new RpcError(`sessionhub cannot reach the host of ${url}`, 'unavailable');
      const item = { ...ref, kind: 'pr' } as const;
      const known = hostData.comments.map(({ id }) => id);
      const key = JSON.stringify([sessionId, 'update', text]);
      // Without an earlier try, or after a read found its comment, the text is a new update.
      const earlier = following.sentUpdates.find((sent) => sent.body === text);
      if (earlier)
        this.unsure.set(key, { sent: text, since: earlier.since, held: new Set(earlier.known) });
      else this.unsure.delete(key);
      // A read can find the comment before the host answers.
      const tryAt = Date.now();
      const update = { draft: textAtOf(draft), since: tryAt, at: tryAt, body: text, known };
      // A comment that a retry finds went out with the earlier try.
      let at = earlier?.at ?? tryAt;
      this.store.updateReview(sessionId, { following: withSent(following, update) });
      try {
        const { id, sent } = await this.postOnce(
          key,
          text,
          new Set(known),
          (first) => host.findOwnComment(item, first.sent, first.since, first.held),
          (sent) => {
            at = tryAt;
            const { following } = this.reviewOf(sessionId);
            this.store.updateReview(sessionId, { following: withTry(following, text, at) });
            return host.addComment(item, sent);
          },
        );
        const now = this.reviewOf(sessionId);
        const comment: HostComment = {
          id,
          author: { login: hostData.viewer ?? host.viewer() ?? '', bot: false },
          body: sent,
          createdAt: at,
          editedAt: null,
        };
        this.store.updateReview(sessionId, {
          hostData: { ...now.hostData, comments: withComment(now.hostData.comments, comment) },
          following: withUpdate(now.following, { ...update, at }, id),
        });
      } finally {
        this.countWrite(sessionId);
      }
      this.notifier.changed('reviews', sessionId);
      return null;
    });
  }

  /** Removes the draft of an update, as `reviews.discardUpdate` says. */
  discardUpdate(sessionId: string): Promise<ResultOf<'reviews.discardUpdate'>> {
    return this.inTurn(sessionId, async () => {
      this.storeUpdate(sessionId, null);
      return null;
    });
  }

  /**
   * Sends one review of the pull request with every draft that is not outdated, and marks
   * those drafts as submitted. A stale head fails with `outdated`. Only replies to existing
   * threads can go out without checking the base and live target. Rejects with `invalid` for
   * approval or change requests on the owner's own PR, any review of a merged or closed PR,
   * or a second Submit while one runs. Rejects with `pending_review` while the owner has a pending
   * review on the host. A failure changes no comment and no field of the review. A draft or a
   * comment action of the review waits until the Submit ends. The proposals `undecided` count as
   * rejected after it.
   */
  async submit(params: ParamsOf<'reviews.submit'>): Promise<ResultOf<'reviews.submit'>> {
    // A second Submit is refused at once: in the queue it would send another review.
    if (this.submitting.has(params.sessionId))
      throw new RpcError('a Submit of this review runs now', 'invalid');
    this.submitting.add(params.sessionId);
    try {
      return await this.inOwnerTurn(params.sessionId, () => this.submitNow(params));
    } finally {
      this.submitting.delete(params.sessionId);
    }
  }

  private canFinishSelfReview(review: ReviewRecord): boolean {
    if (!review.isOwn || review.endedAt !== null || isFollowed(review)) return false;
    const { sessionId } = review;
    return (
      !needsTargetCheck(review) &&
      !review.pendingReview &&
      !review.following.submitted &&
      !review.overall?.body &&
      !this.proposedNow(review) &&
      !this.isWriting(sessionId) &&
      !(review.suggestions?.state === 'asked' && this.sessions.agentRunning(sessionId)) &&
      !this.store
        .reviewComments(sessionId)
        .some(({ state }) => state === 'draft' || state === 'proposed') &&
      unreadComments(review).length === 0 &&
      concernsOf(review).every(({ group }) => group === 'settled')
    );
  }

  finishSelfReview(
    { sessionId, head, base, baseRefName, feedback }: ParamsOf<'reviews.finishSelfReview'>,
    isCurrent: () => boolean,
  ) {
    return this.inOwnerTurn(sessionId, async () => {
      const review = this.reviewOf(sessionId);
      if (
        !isCurrent() ||
        review.head !== head ||
        review.base !== base ||
        review.baseRefName !== baseRefName ||
        !this.canFinishSelfReview(review) ||
        feedback !== selfReviewFeedback(review)
      )
        throw new RpcError(
          'Check the current diff and comments before finishing the self-review.',
          'outdated',
        );
      this.store.updateReview(sessionId, {
        reviewedHead: head,
        reviewedBase: base,
        following: {
          ...afterReview(review.following, {
            reviewedCode: review.following.code,
            reviewedBaseRef: baseRefName,
          }),
          heard: heardOf(review),
        },
      });
      this.notifier.changed('reviews', sessionId);
      return null;
    });
  }

  /** Deletes the review in progress, as `reviews.discard` says. */
  discard(sessionId: string): Promise<ResultOf<'reviews.discard'>> {
    return this.inOwnerTurn(sessionId, async () => {
      const { suggestions } = this.reviewOf(sessionId);
      for (const { id, state } of this.store.reviewComments(sessionId))
        if (state === 'draft' || state === 'proposed') this.store.deleteReviewComment(id);
      this.closeRejections(sessionId);
      const discussion = this.store.discussionAbout(sessionId, { kind: 'overall' });
      if (discussion) this.store.deleteThread(discussion.id);
      this.store.updateReview(sessionId, {
        overall: null,
        proposedReview: null,
        suggestions: suggestions?.state === 'asked' ? suggestions : null,
      });
      this.notifier.changed('reviews', sessionId);
      return null;
    });
  }

  /** Ends the time in which the owner can take a rejection back. */
  private closeRejections(sessionId: string): void {
    for (const comment of this.store.reviewComments(sessionId))
      if (comment.rejectedFrom !== null)
        this.store.updateReviewComment(comment.id, { rejectedFrom: null });
  }

  /** The host of the pull request. Fails with `unavailable` while sessionhub cannot reach it. */
  hostOf(review: ReviewRecord): CodeHost {
    const ref = this.hosts.parseUrl(review.url);
    const host = ref ? this.hosts.get(ref) : null;
    if (!host)
      throw new RpcError(`sessionhub cannot reach the host of ${review.url}`, 'unavailable');
    return host;
  }

  /** Makes the poller drop what a read from before now says. Call it after each write to the host. */
  countWrite(sessionId: string): void {
    this.finishedWrites.set(sessionId, this.writes(sessionId) + 1);
  }

  private async submitNow({
    sessionId,
    event,
    body,
    head,
    base,
    baseRefName,
    overall,
    proposal,
    comments,
    undecided = [],
    approveWhenSettled,
    remindEarly,
  }: ParamsOf<'reviews.submit'>): Promise<ResultOf<'reviews.submit'>> {
    if (this.hasOpenRound(sessionId))
      throw new RpcError(
        "it is not known yet if the agent's last review went out, so try again in a moment",
        'unavailable',
      );
    const review = this.reviewOf(sessionId);
    // A draft written at an earlier head goes out only at the lines of the same code now.
    if (this.behindHead(review)) await this.moveNow(review);
    if (head !== review.head)
      throw new RpcError(`the pinned head is ${review.head}, not ${head}`, 'outdated');
    // The body is the text that the owner saw, and a Submit clears both texts.
    if (
      (overall !== undefined && overall !== (review.overall?.body ?? null)) ||
      (proposal !== undefined && proposal !== (this.proposedNow(review)?.body ?? null))
    )
      throw new RpcError('the overall comment changed since the owner read it', 'outdated');
    if (review.isOwn && event !== 'comment')
      throw new RpcError('on your own pull request, GitHub takes only a Comment review', 'invalid');
    if (review.state === 'merged' || review.state === 'closed')
      throw new RpcError(`pull request #${review.number} is ${review.state}`, 'invalid');
    if (event === 'approve' && review.hostData.discussionPending)
      throw new RpcError(
        'Wait for the latest discussion from GitHub before approving.',
        'unavailable',
      );
    const host = this.hostOf(review);
    // A new base can take the lines of a draft out of the diff before the poller sees it.
    if (await this.outdateOutsideDiffNow(sessionId)) this.notifier.changed('reviews', sessionId);
    const drafts = this.store
      .reviewComments(sessionId)
      .filter((comment) => comment.state === 'draft' && !comment.outdated);
    const seen = comments && new Map(comments.map(({ id, body }) => [id, body]));
    if (
      seen &&
      (seen.size !== drafts.length || !drafts.every((draft) => seen.get(draft.id) === draft.body))
    )
      throw new RpcError('the comments to send changed since the owner read them', 'outdated');
    const threads = drafts.flatMap((draft) =>
      draft.replyTo === null && draft.toLine !== null
        ? [
            {
              path: draft.path,
              line: draft.toLine,
              startLine: draft.fromLine,
              body: draft.body,
            },
          ]
        : [],
    );
    const text = typeof body === 'string' && body.trim() !== '';
    const repliesOnly =
      event === 'comment' && !text && drafts.every((draft) => draft.replyTo !== null);
    if (!repliesOnly && base !== undefined && base !== review.base)
      throw new RpcError(`the pinned base is ${review.base}, not ${base}`, 'outdated');
    const missingTarget =
      review.following.retargetedAt !== undefined &&
      (base === undefined || baseRefName === undefined);
    const changedBranch = baseRefName !== undefined && baseRefName !== review.baseRefName;
    if (!repliesOnly && (missingTarget || changedBranch))
      throw new RpcError(
        'Check the current diff and target branch before submitting your review.',
        'outdated',
      );
    if (!repliesOnly && needsTargetCheck(review))
      throw new RpcError(
        'the pull request target needs verification before submission',
        'outdated',
      );
    const replies = drafts.flatMap((draft) =>
      draft.replyTo === null ? [] : [{ threadId: draft.replyTo, body: draft.body }],
    );
    const readTarget = () => reading(host, host.pullRequestForReview(review.slug, review.number));
    let verifiedTip: string | undefined;
    const checkTarget = (live: ReviewTarget | null): undefined => {
      if (checkedTargetTip(review, live) !== verifiedTip) throw new ReviewTargetChanged();
    };
    const verify = async () => {
      const tip = checkedTargetTip(review, await readTarget());
      if ((await mergeBase(review.mainCheckout, head, tip)) !== review.base)
        throw new ReviewTargetChanged();
      verifiedTip = tip;
      if (replies.length === 0) checkTarget(await readTarget());
    };
    const submission = host.submitReview({
      slug: review.slug,
      number: review.number,
      commit: review.head,
      event,
      body: typeof body === 'string' ? body : '',
      threads,
      replies,
      beforeWrite: repliesOnly ? undefined : verify,
      checkPendingTarget: repliesOnly ? undefined : checkTarget,
    });
    const reviewId = await submission.finally(() => this.countWrite(sessionId));
    // The turn kept every comment as it was read, so these are the bodies that went out.
    for (const draft of drafts)
      this.store.updateReviewComment(draft.id, { state: 'submitted', hostReviewId: reviewId });
    for (const comment of this.store.reviewComments(sessionId))
      if (comment.state === 'proposed' && undecided.includes(comment.id))
        this.store.updateReviewComment(comment.id, { state: 'rejected', rejectedFrom: null });
    this.closeRejections(sessionId);
    const discussion = this.store.discussionAbout(sessionId, { kind: 'overall' });
    // Without a text on the host, no page would show the discussion of it.
    if (discussion && text)
      this.store.updateThread(discussion.id, { about: { kind: 'hostReview', id: reviewId } });
    // A turn of the agent can open or close the request while the host takes the review.
    const { suggestions, following, hostData } = this.reviewOf(sessionId);
    const ownReviews = [...new Set([...(following.ownReviews ?? []), reviewId])];
    // The overall comment went out, as is or as the owner changed it.
    this.store.updateReview(sessionId, {
      ...(!repliesOnly && {
        reviewedHead: review.head,
        reviewedBase: review.base,
        coveredReview: reviewId,
      }),
      ...(event === 'approve' && {
        hostData: {
          ...hostData,
          headRefOid: head,
          openTarget: { name: review.baseRefName, mergeBase: review.base },
        },
      }),
      following: {
        ...(repliesOnly
          ? following
          : afterReview(following, {
              reviewedCode: following.code,
              reviewedBaseRef: review.baseRefName,
            })),
        ...(!repliesOnly && { submitted: { id: reviewId, event, head } }),
        ...(event === 'approve' && {
          approvalThreads: { reviewId, known: authorThreadKeys(review) },
          approvedDiff: { reviewId, head, base: review.base, baseRefName: review.baseRefName },
        }),
        ownReviews,
        permission: afterSubmit(following.permission, approveWhenSettled),
        remind: remindEarly ?? following.remind,
      },
      pendingReview: false,
      proposedReview: null,
      overall: null,
      suggestions: suggestions?.state === 'asked' ? suggestions : null,
    });
    this.notifier.changed('reviews', sessionId);
    return { submitted: drafts.length, reviewId: repliesOnly ? null : reviewId };
  }

  /**
   * Moves each draft, proposal and private thread of the review session that was written at
   * an earlier head to the same code at the pinned head. A comment whose code changed, or
   * whose new lines are not in one hunk of the pinned diff, turns outdated. A private thread
   * whose code changed keeps its old lines. Runs after the changes of the comments that came
   * before it, as `inTurn` says.
   */
  moveToHead(sessionId: string): Promise<void> {
    return this.inTurn(sessionId, async () => {
      const review = this.reviewOf(sessionId);
      if (this.behindHead(review)) await this.moveNow(review);
    });
  }

  /**
   * How many Submits, public replies and changed threads of the review session `sessionId` ended
   * since the daemon started. A read of the host from before this count changed can be older than
   * what they stored.
   */
  writes(sessionId: string): number {
    return this.finishedWrites.get(sessionId) ?? 0;
  }

  /** Whether sessionhub resolved or reopened the thread after `writes` had the value `count`. */
  resolvedSince(sessionId: string, threadId: string, count: number): boolean {
    return (this.resolveWrites.get(`${sessionId} ${threadId}`) ?? 0) > count;
  }

  /**
   * Stores the Reviewed mark of a file. In a review session it waits for the changes of the
   * review that came before it, and rejects with `outdated` when `head` or `base` is given and
   * is not the pinned one.
   */
  setReviewed({ sessionId, root, path, reviewed, head, base }: ParamsOf<'files.setReviewed'>) {
    const store = () => this.store.setReviewed(sessionId, root, path, reviewed);
    if (!this.store.review(sessionId)) return Promise.resolve(store());
    return this.inTurn(sessionId, async () => {
      const review = this.reviewOf(sessionId);
      if (head !== undefined && head !== review.head)
        throw new RpcError(`the pinned head is ${review.head}, not ${head}`, 'outdated');
      if (base !== undefined && base !== review.base)
        throw new RpcError(`the pinned base is ${review.base}, not ${base}`, 'outdated');
      store();
    });
  }

  /**
   * Stores the proposals `rows` of the agent of the review session `sessionId`, and `overall` in
   * place of the proposed overall comment, in a turn of the review, after a Submit that runs.
   * `points` are the points of `overall`, when it is more than one text.
   * Answers whether it kept `overall`: it keeps it only when `overall` reviewed the pinned diff.
   * A proposal written at an earlier pinned head moves to the pinned head in the same turn, or
   * turns outdated, as `moveToHead` says.
   */
  storeProposals(
    sessionId: string,
    rows: ProposalRow[],
    overall: ProposedReview | null = null,
    points?: string[],
  ): Promise<boolean> {
    return this.inTurn(sessionId, async () => {
      const ids = rows.map((row) => this.store.insertReviewComment(sessionId, row).id);
      const before = this.reviewOf(sessionId);
      const kept = overall !== null && matchesReviewDiff(overall, before);
      if (kept) this.store.updateReview(sessionId, { proposedReview: overall });
      const { following } = before;
      const { round } = following;
      const answers = takesProposals(before);
      if (answers || kept)
        this.store.updateReview(sessionId, {
          following: {
            ...following,
            round: {
              ...round,
              comments: answers ? [...round.comments, ...ids] : round.comments,
              // The new overall comment takes the place of the one before it.
              overall: kept ? answers : round.overall,
              ...(kept ? { points } : {}),
            },
          },
        });
      const review = this.reviewOf(sessionId);
      const found = rows.length + (kept ? 1 : 0);
      if (review.suggestions && found > 0)
        this.store.updateReview(sessionId, {
          suggestions: { ...review.suggestions, found: review.suggestions.found + found },
        });
      if (this.behindHead(review)) await this.moveNow(review);
      // The agent checked the lines before this turn, against a diff that can be gone.
      await this.outdateOutsideDiffNow(sessionId);
      this.notifier.changed('reviews', sessionId);
      return kept;
    });
  }

  /**
   * Marks outdated each draft and proposal of the review session `sessionId` whose lines are no
   * longer in one hunk of the pinned diff, and answers how many. Call it only in a turn of the
   * review, after the pins moved.
   */
  async outdateOutsideDiffNow(sessionId: string): Promise<number> {
    const review = this.reviewOf(sessionId);
    const pinned = await pinnedDiff(review.mainCheckout, review.base, review.head);
    let outdated = 0;
    for (const comment of this.store.reviewComments(sessionId))
      if (
        (comment.state === 'draft' || comment.state === 'proposed') &&
        !comment.outdated &&
        comment.replyTo === null &&
        comment.toLine !== null &&
        comment.writtenAt === review.head &&
        diffLinesRefusal(pinned, comment.path, comment.fromLine, comment.toLine) !== null
      ) {
        this.store.updateReviewComment(comment.id, { outdated: true });
        outdated += 1;
      }
    return outdated;
  }

  /** True when a comment or a private thread of the review waits to move to the pinned head. */
  private behindHead(review: ReviewRecord): boolean {
    return (
      this.commentsToMove(review).length > 0 ||
      [...this.store.threadsWrittenAt(review.sessionId).values()].some(
        (commit) => commit !== review.head,
      )
    );
  }

  private commentsToMove(review: ReviewRecord): ReviewCommentRecord[] {
    return this.store
      .reviewComments(review.sessionId)
      .filter(
        (comment) =>
          (comment.state === 'draft' || comment.state === 'proposed') &&
          !comment.outdated &&
          comment.replyTo === null &&
          comment.toLine !== null &&
          comment.writtenAt !== review.head,
      );
  }

  private async moveNow(review: ReviewRecord): Promise<void> {
    const { sessionId, mainCheckout, head } = review;
    const earlier = new Set([
      ...this.commentsToMove(review).map((comment) => comment.writtenAt),
      ...this.store.threadsWrittenAt(sessionId).values(),
    ]);
    earlier.delete(head);
    // Null for a commit whose diff git cannot give: what was written at it turns outdated.
    const diffs = new Map<string, DiffFile[] | null>();
    for (const commit of earlier)
      diffs.set(commit, await pinnedDiff(mainCheckout, commit, head).catch(() => null));
    const pinned = await pinnedDiff(mainCheckout, review.base, head);
    // The rows are read again after the diffs, so that each change of a row is current.
    for (const comment of this.commentsToMove(review)) {
      const files = diffs.get(comment.writtenAt);
      if (files === undefined) continue;
      const place =
        files &&
        mapPlace(files, {
          path: comment.path,
          fromLine: comment.fromLine,
          toLine: comment.toLine!,
        });
      const fits =
        place && diffLinesRefusal(pinned, place.path, place.fromLine, place.toLine) === null;
      this.store.updateReviewComment(
        comment.id,
        fits ? { ...place, writtenAt: head } : { outdated: true },
      );
    }
    const threads = this.store.threadsWrittenAt(sessionId);
    for (const thread of this.store.threadsOf(sessionId)) {
      const files = diffs.get(threads.get(thread.id) ?? head);
      if (files === undefined) continue;
      const place = files && movedThread(files, thread);
      this.store.updateThread(
        thread.id,
        place ? { ...place, writtenAt: head } : { writtenAt: null },
      );
    }
    this.notifier.changed('reviews', sessionId);
  }

  /** Refuses lines picked at another `head` than the pinned one, or lines that take no comment. */
  private async checkLines(
    review: ReviewRecord,
    path: string,
    fromLine: number | null,
    toLine: number,
    head: string,
  ): Promise<void> {
    if (head !== review.head)
      throw new RpcError(`the pinned head is ${review.head}, not ${head}`, 'outdated');
    const files = await pinnedDiff(review.mainCheckout, review.base, review.head);
    const refusal = diffLinesRefusal(files, path, fromLine, toLine);
    if (refusal) throw new RpcError(refusal, 'invalid');
  }

  /**
   * Runs `change` once each change of the comments of the review session that came before it
   * ended, so that no draft changes while a Submit sends it. A change that moves the pins of
   * the review runs here too.
   */
  inTurn<T>(sessionId: string, change: () => Promise<T>): Promise<T> {
    const before = this.turns.get(sessionId) ?? Promise.resolve();
    const turn = before.then(change, change);
    const settled = turn.then(
      () => {},
      () => {},
    );
    this.turns.set(sessionId, settled);
    void settled.then(() => {
      if (this.turns.get(sessionId) === settled) this.turns.delete(sessionId);
    });
    return turn;
  }

  /**
   * As `inTurn`, for a request of the owner that can change what sessionhub sends on its own.
   * What it sends at that moment waits for the request, as `holdBack` says.
   */
  private inOwnerTurn<T>(sessionId: string, change: () => Promise<T>): Promise<T> {
    const end = this.holdBack(sessionId);
    const turn = this.inTurn(sessionId, change);
    void turn.then(end, end);
    return turn;
  }

  /**
   * Keeps sessionhub from sending anything on its own for the session `sessionId` while a
   * request of the owner changes the review. Call the result when the change is stored.
   */
  holdBack(sessionId: string): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    const requests = this.ownerRequests.get(sessionId) ?? new Set();
    this.ownerRequests.set(sessionId, requests.add(promise));
    return () => {
      requests.delete(promise);
      if (requests.size === 0) this.ownerRequests.delete(sessionId);
      resolve();
    };
  }

  /** Whether the owner asked for a change that the review does not have yet. */
  isHeldBack(sessionId: string): boolean {
    return this.ownerRequests.has(sessionId);
  }

  /** Resolves when the changes that the owner asked for until now are stored. */
  async ownerRequestsEnd(sessionId: string): Promise<void> {
    await Promise.all(this.ownerRequests.get(sessionId) ?? []);
  }

  private reviewOf(sessionId: string): ReviewRecord {
    const review = this.store.review(sessionId);
    if (!review) throw new RpcError(`session ${sessionId} is no review session`, 'invalid');
    return review;
  }
}

/** The pull request of the review `review`, as the review view and the messages show it. */
export function pullRequestOf(review: ReviewRecord): ReviewPullRequest {
  return {
    slug: review.slug,
    number: review.number,
    url: review.url,
    title: review.title,
    author: review.author,
    baseRefName: review.baseRefName,
    headRefName: review.headRefName,
    state: review.state,
    isOwn: review.isOwn,
  };
}

/**
 * The path and lines of the private thread `thread` moved through the diff `files`, or null
 * when its code changed. A thread on a whole file moves with a rename, and its file must stay.
 */
function movedThread(
  files: DiffFile[],
  thread: Thread,
): { path: string; fromLine: number | null; toLine: number | null } | null {
  if (thread.toLine === null) {
    const diff = oldSideFile(files, thread.path);
    if (diff?.status === 'deleted') return null;
    return { path: diff?.path ?? thread.path, fromLine: thread.fromLine, toLine: null };
  }
  return mapPlace(files, { path: thread.path, fromLine: thread.fromLine, toLine: thread.toLine });
}

/** A post on the host that can have arrived: its text, its start, and the comments known then. */
interface FirstPost {
  sent: string;
  since: number;
  held: Set<string>;
}

/** `comments` with `comment` at the end, unless a read of the host brought it already. */
function withComment(comments: HostComment[], comment: HostComment): HostComment[] {
  return comments.some(({ id }) => id === comment.id) ? comments : [...comments, comment];
}

function publicComment(record: ReviewCommentRecord): ReviewComment {
  const {
    sessionId: _sessionId,
    writtenAt: _writtenAt,
    rejectedFrom: _rejectedFrom,
    hostReviewId: _hostReviewId,
    ...comment
  } = record;
  return comment;
}

/** The request once the agent stopped. One that it did not finish stays only with suggestions. */
function stoppedRequest(request: SuggestionRequest | null): SuggestionRequest | null {
  if (request?.state === 'done') return request;
  return request && request.found > 0 ? { ...request, state: 'done' } : null;
}

/** Refuses with `outdated` a change that started from another text than `current`. */
function checkReplaces(replaces: string | undefined, current: string): void {
  if (replaces !== undefined && replaces !== current)
    throw new RpcError('The text changed since you read it.', 'outdated');
}

/** The body of a comment, or `invalid` for an empty one or one longer than GitHub takes. */
function checkedBody(body: unknown): string {
  if (typeof body !== 'string' || body.trim() === '')
    throw new RpcError('a comment needs a body', 'invalid');
  if (body.length > MAX_BODY)
    throw new RpcError(`a comment holds at most ${MAX_BODY} characters`, 'invalid');
  return body;
}
