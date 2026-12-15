import type { Config } from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';
import { githubSlug, remoteUrl, repoRoot, type FetchResult } from '../git/git.ts';
import { run } from '../git/run.ts';
import { changesChanged, overviewChanged, type Notifier } from '../notifier.ts';
import type { Store } from '../store/store.ts';
import {
  buildQuery,
  describeChanges,
  fetchRemainingPages,
  GraphqlError,
  parsePullRequestUrl,
  pullRequestKey,
  toSnapshot,
  type GraphqlRunner,
  type PullRequestRef,
  type PullRequestSnapshot,
  type QueryResult,
} from './pull-requests.ts';

export type { GraphqlRunner } from './pull-requests.ts';

/** Pull requests per GraphQL query, to stay far below GitHub's limit of nodes per query. */
const BATCH = 20;
/** How many base branches the poll fetches at the same time. */
const FETCH_CONCURRENCY = 3;

/** A fetch of one base branch, for the folders and sessions of its pull requests. */
interface BaseFetch {
  slug: string;
  branch: string;
  roots: Set<string>;
  sessionIds: Set<string>;
}

/** Runs a GraphQL request through the gh command line tool and its login. */
export const ghGraphql: GraphqlRunner = async (query, variables = {}) => {
  const args = ['api', 'graphql', '-f', `query=${query}`];
  for (const [key, value] of Object.entries(variables)) args.push('-f', `${key}=${value}`);
  let stdout: string;
  let failure: unknown = null;
  try {
    ({ stdout } = await run('gh', args, { maxBuffer: 32 * 1024 * 1024, timeout: 60_000 }));
  } catch (error) {
    // gh exits 1 when the answer holds errors, also when it holds data for the other parts.
    stdout = (error as { stdout?: string }).stdout ?? '';
    failure = error;
  }
  let parsed: { data?: unknown; errors?: Array<{ message: string }> };
  try {
    parsed = JSON.parse(stdout) as typeof parsed;
  } catch (error) {
    throw failure ?? error;
  }
  if (parsed.errors?.length) {
    throw new GraphqlError(parsed.errors.map((error) => error.message).join('; '), parsed.data);
  }
  if (parsed.data) return parsed.data;
  throw failure ?? new Error('gh returned no data');
};

/** GitHub may date a comment by a clock that is ahead of or behind this machine's. */
const CLOCK_SKEW = 60_000;

const MINUTE = 60_000;

type Tracked = ReturnType<Store['trackedPullRequests']>[number];

export interface GithubServiceOptions {
  store: Store;
  notifier: Notifier;
  config: () => Config;
  graphql?: GraphqlRunner;
  /** Fetches the base branch `branch` of `slug`, with the origin URL of the folder `root`. Without it, the poll fetches nothing. */
  fetchBase?: (root: string, branch: string, slug: string) => Promise<FetchResult>;
}

/**
 * Keeps the status of linked pull requests current and mirrors their review threads
 * into sessionhub threads.
 */
export class GithubService {
  private readonly store: Store;
  private readonly notifier: Notifier;
  private readonly config: () => Config;
  private readonly graphql: GraphqlRunner;
  private readonly fetchBase: (root: string, branch: string, slug: string) => Promise<FetchResult>;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  /** The base fetches that wait for a free slot. */
  private readonly fetchQueue: Array<[string, BaseFetch]> = [];
  /** The keys of the base fetches that wait or run, so that a poll adds no second one. */
  private readonly fetchKeys = new Set<string>();
  /** The base fetches that run now. */
  private readonly fetching = new Set<Promise<void>>();
  /** When GitHub last returned no pull request for an artifact, by artifact id. */
  private readonly missingAt = new Map<number, number>();
  /** Messages whose post to GitHub has not returned yet. */
  private readonly posting = new Set<number>();
  /**
   * Messages whose post failed, which GitHub may still have taken, as after a timeout, with
   * the time the first post started.
   */
  private readonly uncertain = new Map<number, number>();

  constructor(options: GithubServiceOptions) {
    this.store = options.store;
    this.notifier = options.notifier;
    this.config = options.config;
    this.graphql = options.graphql ?? ghGraphql;
    this.fetchBase = options.fetchBase ?? (async () => 'skipped');
  }

  start(): void {
    this.timer = setInterval(() => void this.poll(false), MINUTE);
    void this.poll(false);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Fetches every pull request that is due, or all of them when `force` is true. */
  async poll(force: boolean, sessionId?: string): Promise<void> {
    if (!this.config().github.enabled || this.running) return;
    this.running = true;
    const fetches = new Map<string, BaseFetch>();
    try {
      const now = Date.now();
      const tracked = this.store.trackedPullRequests();
      const ids = new Set(tracked.map((entry) => entry.id));
      for (const id of this.missingAt.keys()) if (!ids.has(id)) this.missingAt.delete(id);
      for (const id of this.uncertain.keys()) {
        if (this.store.getMessage(id)?.postedToGithub !== false) this.uncertain.delete(id);
      }
      const due = tracked.filter((entry) => {
        if (sessionId && entry.sessionId !== sessionId) return false;
        if (parsePullRequestUrl(entry.url) === null) return false;
        if (force) return true;
        if (!entry.pr) {
          const missing = this.missingAt.get(entry.id);
          return (
            missing === undefined ||
            now - missing >= this.config().github.idleIntervalMinutes * MINUTE
          );
        }
        // A pull request from before headRefOid was stored is fetched once more for it: the
        // Worktrees tab matches a worktree to its pull request by that commit.
        if (entry.pr.state === 'merged' || entry.pr.state === 'closed')
          return entry.pr.headRefOid === undefined;
        const session = this.store.getSession(entry.sessionId);
        const live = session && session.state !== 'ended';
        const minutes =
          live || entry.pr.checks.running > 0
            ? this.config().github.liveIntervalMinutes
            : this.config().github.idleIntervalMinutes;
        return now - entry.pr.fetchedAt >= minutes * MINUTE;
      });
      const keyOf = (entry: Tracked) => {
        const ref = parsePullRequestUrl(entry.url);
        return ref ? pullRequestKey(ref) : null;
      };
      const byKey = Map.groupBy(due, (entry) => keyOf(entry)!);
      const keys = [...byKey.keys()];
      for (let start = 0; start < keys.length; start += BATCH) {
        const batch = keys.slice(start, start + BATCH);
        const refs = batch.map((key) => parsePullRequestUrl(byKey.get(key)![0]!.url)!);
        let data: QueryResult;
        try {
          data = (await this.graphql(buildQuery(refs))) as QueryResult;
        } catch (error) {
          if (error instanceof GraphqlError && error.data) {
            data = error.data as QueryResult;
          } else {
            process.stderr.write(`github poll failed: ${(error as Error).message}\n`);
            continue;
          }
        }
        for (const [index, key] of batch.entries()) {
          const node = data[`pr${index}`]?.pullRequest ?? null;
          const entries = byKey.get(key)!;
          const url = entries[0]!.url;
          if (!node) {
            for (const entry of entries) this.missingAt.set(entry.id, now);
            continue;
          }
          try {
            await fetchRemainingPages(node, this.graphql);
            const snapshot = toSnapshot(node, now);
            for (const entry of entries) {
              this.missingAt.delete(entry.id);
              this.apply(entry, refs[index]!, snapshot);
            }
            await this.mirror(
              tracked.filter((entry) => keyOf(entry) === key).map((entry) => entry.sessionId),
              refs[index]!,
              url,
              snapshot,
              fetches,
            );
          } catch (error) {
            process.stderr.write(`github update of ${url} failed: ${(error as Error).message}\n`);
          }
        }
      }
    } catch (error) {
      process.stderr.write(`github poll failed: ${(error as Error).message}\n`);
    } finally {
      this.running = false;
    }
    // The Changes view diffs against the base branch, so keep it current: a merge of an
    // earlier pull request then shows up without a manual fetch.
    this.fetchBases(fetches);
  }

  /** Resolves once no base fetch waits or runs. */
  async baseFetches(): Promise<void> {
    while (this.fetching.size > 0) await Promise.all(this.fetching);
  }

  private apply(tracked: Tracked, ref: PullRequestRef, snapshot: PullRequestSnapshot): void {
    const name = `${ref.repo} #${ref.number}`;
    for (const event of describeChanges(name, tracked.pr, snapshot.status)) {
      this.store.addActivity(tracked.sessionId, event.text, event.tone);
      if (event.attention) {
        const session = this.store.getSession(tracked.sessionId);
        const look = { attention: event.text, attentionKind: 'review' as const };
        if (session?.state === 'idle' && !session.needsReopen)
          this.store.updateSession(session.id, { state: 'needs_you', ...look });
        else if (
          session &&
          session.state !== 'archived' &&
          (session.state === 'ended' || session.needsReopen)
        )
          this.store.updateSession(session.id, look);
      }
    }
    this.store.setPullRequest(tracked.id, `#${ref.number} · ${snapshot.title}`, snapshot.status);
    overviewChanged(this.notifier, this.store, tracked.sessionId);
    changesChanged(this.notifier, this.store, tracked.sessionId);
    this.notifier.changed('sessions');
  }

  /** Finds the folder of the session whose remote is the pull request's repository. */
  private async rootFor(sessionId: string, slug: string): Promise<string | null> {
    const session = this.store.getSession(sessionId);
    if (!session) return null;
    for (const dir of [session.cwd, ...session.workspaces]) {
      const root = await repoRoot(dir);
      if (root && githubSlug(await remoteUrl(root)) === slug) return root;
    }
    return null;
  }

  /**
   * Mirrors the review threads of a pull request into each session that tracks it and has
   * a folder of its repository, and adds a fetch of its base branch to `fetches`.
   */
  private async mirror(
    sessionIds: string[],
    ref: PullRequestRef,
    prUrl: string,
    snapshot: PullRequestSnapshot,
    fetches: Map<string, BaseFetch>,
  ): Promise<void> {
    const slug = `${ref.owner}/${ref.repo}`.toLowerCase();
    const roots = new Set<string>();
    const tracking: string[] = [];
    for (const sessionId of new Set(sessionIds)) {
      const root = await this.rootFor(sessionId, slug);
      if (!root) continue;
      roots.add(root);
      tracking.push(sessionId);
      this.syncThreads(sessionId, root, prUrl, snapshot);
      changesChanged(this.notifier, this.store, sessionId);
    }
    if (!snapshot.status.baseRefName || roots.size === 0) return;
    const key = `${slug}\0${snapshot.status.baseRefName}`;
    const fetch = fetches.get(key) ?? {
      slug,
      branch: snapshot.status.baseRefName,
      roots: new Set<string>(),
      sessionIds: new Set<string>(),
    };
    for (const root of roots) fetch.roots.add(root);
    for (const sessionId of tracking) fetch.sessionIds.add(sessionId);
    fetches.set(key, fetch);
  }

  /**
   * Fetches each base branch into the mirror of its repository, a few at a time, so one
   * slow repository does not hold up the others. One folder that fetches is enough, since
   * all folders of a repository share its mirror.
   */
  private fetchBases(fetches: Map<string, BaseFetch>): void {
    for (const [key, fetch] of fetches) {
      if (this.fetchKeys.has(key)) continue;
      this.fetchKeys.add(key);
      this.fetchQueue.push([key, fetch]);
    }
    while (this.fetching.size < FETCH_CONCURRENCY && this.fetchQueue.length > 0) {
      const [key, fetch] = this.fetchQueue.shift()!;
      const job = this.runBaseFetch(fetch)
        .catch((error: Error) => {
          process.stderr.write(`fetch of ${fetch.slug} ${fetch.branch} failed: ${error.message}\n`);
        })
        .finally(() => {
          this.fetching.delete(job);
          this.fetchKeys.delete(key);
          this.fetchBases(new Map());
        });
      this.fetching.add(job);
    }
  }

  private async runBaseFetch(fetch: BaseFetch): Promise<void> {
    // Only a folder that cannot fetch moves on to the next one: a timeout or a network
    // error would fail the same way in each folder of the repository.
    let result: FetchResult = 'skipped';
    for (const root of fetch.roots) {
      result = await this.fetchBase(root, fetch.branch, fetch.slug);
      if (result !== 'skipped') break;
    }
    if (result !== 'fetched') return;
    for (const sessionId of fetch.sessionIds) changesChanged(this.notifier, this.store, sessionId);
  }

  private syncThreads(
    sessionId: string,
    root: string,
    prUrl: string,
    snapshot: PullRequestSnapshot,
  ): void {
    for (const thread of snapshot.threads) {
      const github = { prUrl, threadId: thread.id, outdated: thread.outdated };
      let threadId = this.store.findGithubThread(sessionId, thread.id);
      const toLine = thread.line;
      const fromLine = thread.startLine ?? thread.line;
      if (threadId === null) {
        threadId = this.store.createThread({
          sessionId,
          root,
          path: thread.path,
          fromLine,
          toLine,
          github,
          resolved: thread.resolved,
        });
      } else {
        this.store.updateThread(threadId, { resolved: thread.resolved, github, fromLine, toLine });
      }
      for (const comment of thread.comments) {
        this.store.addMessage({
          threadId,
          author: 'github',
          authorName: comment.author,
          body: comment.body,
          at: comment.createdAt,
          posted: true,
          githubId: comment.id,
        });
      }
    }
  }

  /**
   * Posts a sessionhub message as a reply in its GitHub review thread. A call for a message
   * that is already posted does nothing. Throws while an earlier post of the same message
   * has not returned. A retry after a failed post can post a second reply if the first post
   * reached GitHub but is no longer among the thread's last 100 comments, or if the daemon
   * restarted in between.
   */
  async postReply(messageId: number): Promise<void> {
    const message = this.store.getMessage(messageId);
    if (!message) throw new RpcError(`no message ${messageId}`, 'not_found');
    const thread = this.store.getThread(message.threadId);
    if (!thread?.github) throw new RpcError('this thread is not a GitHub review thread', 'invalid');
    if (message.postedToGithub) return;
    if (this.posting.has(messageId))
      throw new RpcError('this message is being posted to GitHub already', 'invalid');
    this.posting.add(messageId);
    const firstStart = this.uncertain.get(messageId);
    try {
      const earlier =
        firstStart === undefined
          ? null
          : await this.findReply(thread.github.threadId, message.body, firstStart);
      if (earlier) {
        this.store.markPosted(messageId, earlier);
      } else {
        const data = (await this.graphql(
          `mutation($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { id } } }`,
          { thread: thread.github.threadId, body: message.body },
        )) as { addPullRequestReviewThreadReply: { comment: { id: string } } };
        this.store.markPosted(messageId, data.addPullRequestReviewThreadReply.comment.id);
      }
      this.uncertain.delete(messageId);
    } catch (error) {
      this.uncertain.set(messageId, firstStart ?? Date.now());
      throw error;
    } finally {
      this.posting.delete(messageId);
    }
    changesChanged(this.notifier, this.store, thread.sessionId);
  }

  /**
   * The id of the newest comment in a GitHub review thread with exactly this text, by the
   * gh user, made at `since` or later, that no other posted message here holds.
   */
  private async findReply(threadId: string, body: string, since: number): Promise<string | null> {
    const data = (await this.graphql(
      `query($thread: ID!) { viewer { login } node(id: $thread) { ... on PullRequestReviewThread { comments(last: 100) { nodes { id body createdAt author { login } } } } } }`,
      { thread: threadId },
    )) as {
      viewer: { login: string };
      node: {
        comments: {
          nodes: Array<{
            id: string;
            body: string;
            createdAt: string;
            author: { login: string } | null;
          }>;
        };
      } | null;
    };
    const held = this.store.postedGithubIds(threadId);
    const match = data.node?.comments.nodes.findLast(
      (comment) =>
        !held.has(comment.id) &&
        comment.body === body &&
        comment.author?.login === data.viewer.login &&
        Date.parse(comment.createdAt) >= since - CLOCK_SKEW,
    );
    return match?.id ?? null;
  }

  async setResolved(threadId: number, resolved: boolean): Promise<void> {
    const thread = this.store.getThread(threadId);
    if (!thread?.github) return;
    const mutation = resolved ? 'resolveReviewThread' : 'unresolveReviewThread';
    await this.graphql(
      `mutation($thread: ID!) { ${mutation}(input: { threadId: $thread }) { thread { id } } }`,
      {
        thread: thread.github.threadId,
      },
    );
  }
}
