import { realpathSync } from 'node:fs';
import { basename } from 'node:path';
import type {
  DiffFile,
  ParamsOf,
  RepositoryRow,
  ResultOf,
  ReviewComment,
  ReviewPullRequest,
  Session,
  Workspace,
} from '@sessionhub/protocol';
import { RpcError, reviewStartPrompt } from '@sessionhub/protocol';
import { groupChanges } from '../changes/changes-service.ts';
import { fileMoves, importCandidates } from '../git/classify.ts';
import {
  currentBranch,
  fetchPullRequest,
  isSeparateMainCheckout,
  filesAt,
  generatedByAttributes,
  mergeBase,
  pinCommit,
  remoteUrl,
  repository,
  showFilePrefix,
  tryGit,
  unpinCommits,
} from '../git/git.ts';
import type { RepoRef } from '../hosts/code-host.ts';
import type { HostRegistry } from '../hosts/registry.ts';
import type { Notifier } from '../notifier.ts';
import { publicSession, type SessionService } from '../sessions/session-service.ts';
import type { ReviewCommentRecord, ReviewRecord, Store } from '../store/store.ts';
import { reviewCandidates } from './candidates.ts';
import { fileAt, pinnedDiff, reviewRefs } from './pinned-diff.ts';

/** How long the fetch of a pull request may take before its start fails. */
export const REVIEW_FETCH_TIMEOUT_MS = 60_000;

/** The start of a file that the classification of the file reads, as the Changes tab reads it. */
const HEAD_BYTES = 2000;

export interface ReviewSessionDeps {
  store: Store;
  sessions: SessionService;
  notifier: Notifier;
  hosts: HostRegistry;
  /** The main checkouts of `repositories.list`. */
  repositories: () => Promise<RepositoryRow[]>;
  fetchTimeoutMs?: number;
}

/**
 * The review sessions: one session per pull request that the owner reviews. Each method
 * answers one `reviews.*` request. A method that is not built yet fails with the code
 * `unavailable`.
 */
export class ReviewSessionService {
  private readonly store: Store;
  private readonly sessions: SessionService;
  private readonly notifier: Notifier;
  private readonly hosts: HostRegistry;
  private readonly repositories: () => Promise<RepositoryRow[]>;
  private readonly fetchTimeoutMs: number;
  /** The starts that run now, by "slug#number". */
  private readonly starting = new Map<string, Promise<Session>>();

  constructor(options: ReviewSessionDeps) {
    this.store = options.store;
    this.sessions = options.sessions;
    this.notifier = options.notifier;
    this.hosts = options.hosts;
    this.repositories = options.repositories;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? REVIEW_FETCH_TIMEOUT_MS;
  }

  async candidates(): Promise<ResultOf<'reviews.candidates'>> {
    const host = this.hosts.get('github');
    if (!host)
      return { repositories: [], pullRequests: [], error: 'sessionhub cannot reach GitHub.' };
    return reviewCandidates(host, await this.repositories(), remoteUrl);
  }

  /**
   * Starts a review session for the pull request `number` of the repository whose main
   * checkout is `repo`, in a new session worktree at the head of the pull request. Gives the
   * review session of the same pull request that is not archived, if one exists or starts now.
   * Rejects with `not_cloned` when `repo` is not a main checkout of `repositories.list`,
   * `invalid` when its origin is on no code host that sessionhub reaches, `not_found` when the
   * host has no such pull request, and `unavailable` when the fetch fails.
   */
  async start({ repo, number }: ParamsOf<'reviews.start'>): Promise<ResultOf<'reviews.start'>> {
    const mainCheckout = await this.mainCheckoutOf(repo);
    const repoRef = await this.repoOf(mainCheckout);
    const live = this.liveReview(repoRef.slug, number);
    if (live) return publicSession(this.sessions.get(live));
    const key = `${repoRef.slug}#${number}`;
    const running = this.starting.get(key);
    if (running) return running;
    const start = this.startNow(mainCheckout, repoRef, number);
    this.starting.set(key, start);
    try {
      return await start;
    } finally {
      this.starting.delete(key);
    }
  }

  private async startNow(mainCheckout: string, repo: RepoRef, number: number): Promise<Session> {
    const host = this.hosts.get(repo);
    if (!host) throw new RpcError(`sessionhub cannot reach ${repo.host}`, 'unavailable');
    const found = await host.pullRequestForReview(repo.slug, number).catch((error: unknown) => {
      throw new RpcError(
        `could not read pull request #${number} of ${repo.slug}: ${(error as Error).message}`,
        'unavailable',
      );
    });
    if (!found) throw new RpcError(`${repo.slug} has no pull request #${number}`, 'not_found');
    const fetched = await fetchPullRequest(
      mainCheckout,
      number,
      found.baseRefName,
      this.fetchTimeoutMs,
    );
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
    const session = await this.sessions.create(
      {
        cwd: mainCheckout,
        prompt: reviewStartPrompt(pr),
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
              base,
              reviewedHead: null,
              proposedOnce: false,
              pendingReview: false,
              hostThreads: [],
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

  /** The real path of the main checkout `repo` of `repositories.list`, else `not_cloned`. */
  private async mainCheckoutOf(repo: string): Promise<string> {
    const notCloned = new RpcError(`${repo} is not a repository on this machine`, 'not_cloned');
    let real: string;
    try {
      real = realpathSync(repo);
    } catch {
      throw notCloned;
    }
    const listed = (await this.repositories()).some((row) => row.path === real);
    const found = listed ? await repository(real) : null;
    // git calls a main checkout whose git folder is elsewhere a worktree.
    const separate = !!found?.worktree && (await isSeparateMainCheckout(found.worktree));
    const main = separate ? found!.worktree : found?.worktree === null ? found.main : null;
    if (!main || realpathSync(main) !== real) throw notCloned;
    return real;
  }

  /** The repository of the origin of `mainCheckout` on a code host that sessionhub reaches. */
  private async repoOf(mainCheckout: string): Promise<RepoRef> {
    // The URL as configured, before an insteadOf rewrite, and the first one, as git fetches from it.
    const url = (await tryGit(mainCheckout, ['config', '--get-all', 'remote.origin.url']))?.split(
      '\n',
    )[0];
    for (const host of url ? this.hosts.all() : []) {
      const found = host.matchFetchUrl(url!);
      if (found) return found;
    }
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
   * Rejects with `invalid` for a session that is no review session.
   */
  async get(sessionId: string): Promise<ResultOf<'reviews.get'>> {
    const review = this.reviewOf(sessionId);
    const root = this.sessions.get(sessionId).cwd;
    const files = await pinnedDiff(review.mainCheckout, review.base, review.head);
    return {
      sessionId,
      pullRequest: pullRequestOf(review),
      head: review.head,
      base: review.base,
      reviewedHead: review.reviewedHead,
      changedSinceReview: null,
      workspace: await this.workspace(sessionId, root, review, files),
      threads: this.store
        .threadsOf(sessionId)
        .filter((thread) => thread.host === null && thread.root === root),
      hostThreads: review.hostThreads,
      comments: this.store
        .reviewComments(sessionId)
        .filter((comment) => comment.state !== 'rejected')
        .map(publicComment),
      proposedOnce: review.proposedOnce,
      pendingReview: review.pendingReview,
    };
  }

  /** The workspace of the review worktree `root`, with the files of the pinned diff. */
  private async workspace(
    sessionId: string,
    root: string,
    review: ReviewRecord,
    files: DiffFile[],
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
      reviewed: this.store.reviewedOf(sessionId, root),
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

  addDraft(_params: ParamsOf<'reviews.addDraft'>): Promise<ResultOf<'reviews.addDraft'>> {
    return notBuilt();
  }

  updateComment(
    _params: ParamsOf<'reviews.updateComment'>,
  ): Promise<ResultOf<'reviews.updateComment'>> {
    return notBuilt();
  }

  propose(_sessionId: string): Promise<ResultOf<'reviews.propose'>> {
    return notBuilt();
  }

  submit(_params: ParamsOf<'reviews.submit'>): Promise<ResultOf<'reviews.submit'>> {
    return notBuilt();
  }

  private reviewOf(sessionId: string): ReviewRecord {
    const review = this.store.review(sessionId);
    if (!review) throw new RpcError(`session ${sessionId} is no review session`, 'invalid');
    return review;
  }
}

function pullRequestOf(review: ReviewRecord): ReviewPullRequest {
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

function publicComment(record: ReviewCommentRecord): ReviewComment {
  const { sessionId: _sessionId, writtenAt: _writtenAt, ...comment } = record;
  return comment;
}

function notBuilt(): Promise<never> {
  return Promise.reject(new RpcError('reviews are not built yet', 'unavailable'));
}
