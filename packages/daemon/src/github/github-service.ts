import type { Config } from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';
import { fetchBranch, githubSlug, remoteUrl, repoRoot } from '../git/git.ts';
import { run } from '../git/run.ts';
import type { Notifier } from '../notifier.ts';
import type { Store } from '../store/store.ts';
import {
  buildQuery,
  describeChanges,
  fetchRemainingPages,
  parsePullRequestUrl,
  toSnapshot,
  type GraphqlRunner,
  type PullRequestRef,
  type PullRequestSnapshot,
  type QueryResult,
} from './pull-requests.ts';

export type { GraphqlRunner } from './pull-requests.ts';

/** Pull requests per GraphQL query, to stay far below GitHub's limit of nodes per query. */
const BATCH = 20;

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
  if (parsed.data) return parsed.data;
  throw new Error(parsed.errors?.map((error) => error.message).join('; ') || 'gh returned no data');
};

const MINUTE = 60_000;

type Tracked = ReturnType<Store['trackedPullRequests']>[number];

export interface GithubServiceOptions {
  store: Store;
  notifier: Notifier;
  config: () => Config;
  graphql?: GraphqlRunner;
  /** Updates `origin/<branch>` in a folder. Tests pass a fake. */
  fetchBase?: (root: string, branch: string) => Promise<boolean>;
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
  private readonly fetchBase: (root: string, branch: string) => Promise<boolean>;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  /** When GitHub last returned no pull request for an artifact, by artifact id. */
  private readonly missingAt = new Map<number, number>();
  /** Messages whose post to GitHub has not returned yet. */
  private readonly posting = new Set<number>();
  /** Messages whose post failed, which GitHub may still have taken, as after a timeout. */
  private readonly uncertain = new Set<number>();

  constructor(options: GithubServiceOptions) {
    this.store = options.store;
    this.notifier = options.notifier;
    this.config = options.config;
    this.graphql = options.graphql ?? ghGraphql;
    this.fetchBase = options.fetchBase ?? fetchBranch;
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
    try {
      const now = Date.now();
      const tracked = this.store.trackedPullRequests();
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
        if (entry.pr.state === 'merged' || entry.pr.state === 'closed') return false;
        const session = this.store.getSession(entry.sessionId);
        const live = session && session.state !== 'ended';
        const minutes =
          live || entry.pr.checks.running > 0
            ? this.config().github.liveIntervalMinutes
            : this.config().github.idleIntervalMinutes;
        return now - entry.pr.fetchedAt >= minutes * MINUTE;
      });
      const byUrl = Map.groupBy(due, (entry) => entry.url);
      const urls = [...byUrl.keys()];
      for (let start = 0; start < urls.length; start += BATCH) {
        const batch = urls.slice(start, start + BATCH);
        const refs = batch.map((url) => parsePullRequestUrl(url)!);
        let data: QueryResult;
        try {
          data = (await this.graphql(buildQuery(refs))) as QueryResult;
        } catch (error) {
          process.stderr.write(`github poll failed: ${(error as Error).message}\n`);
          continue;
        }
        for (const [index, url] of batch.entries()) {
          const node = data[`pr${index}`]?.pullRequest ?? null;
          const entries = byUrl.get(url)!;
          if (!node) {
            for (const entry of entries) this.missingAt.set(entry.id, now);
            continue;
          }
          try {
            await fetchRemainingPages(node, this.graphql);
            const snapshot = toSnapshot(node, now);
            for (const entry of entries) {
              this.missingAt.delete(entry.id);
              await this.apply(entry, refs[index]!, snapshot);
            }
            await this.syncThreads(
              tracked.filter((entry) => entry.url === url).map((entry) => entry.sessionId),
              refs[index]!,
              url,
              snapshot,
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
  }

  /** True when `ancestorId` is the parent of `sessionId`, or a parent of a parent. */
  private isAncestor(ancestorId: string, sessionId: string): boolean {
    let current = this.store.getSession(sessionId)?.parentId ?? null;
    for (let depth = 0; current !== null && depth < 50; depth++) {
      if (current === ancestorId) return true;
      current = this.store.getSession(current)?.parentId ?? null;
    }
    return false;
  }

  private async apply(
    tracked: Tracked,
    ref: PullRequestRef,
    snapshot: PullRequestSnapshot,
  ): Promise<void> {
    const name = `${ref.repo} #${ref.number}`;
    for (const event of describeChanges(name, tracked.pr, snapshot.status)) {
      this.store.addActivity(tracked.sessionId, event.text, event.tone);
      if (event.attention) {
        const session = this.store.getSession(tracked.sessionId);
        if (session && (session.state === 'idle' || session.state === 'ended')) {
          this.store.updateSession(session.id, { state: 'needs_you', attention: event.text });
        }
      }
    }
    this.store.setPullRequest(tracked.id, `#${ref.number} · ${snapshot.title}`, snapshot.status);
    const root = await this.rootFor(tracked.sessionId, `${ref.owner}/${ref.repo}`.toLowerCase());
    if (root) {
      // The Changes view diffs against the base branch, so keep it current: a merge of
      // an earlier pull request then leaves this view without a manual fetch.
      if (snapshot.status.baseRefName) await this.fetchBase(root, snapshot.status.baseRefName);
    }
    this.notifier.changed('overview', tracked.sessionId);
    this.notifier.changed('changes', tracked.sessionId);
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
   * Mirrors the review threads of a pull request into one session each. A thread stays in
   * the session that already has it. A new thread goes to a session that tracks the pull
   * request and has no descendant that tracks it too, because a session's view also shows
   * the threads of its descendants.
   */
  private async syncThreads(
    sessionIds: string[],
    ref: PullRequestRef,
    prUrl: string,
    snapshot: PullRequestSnapshot,
  ): Promise<void> {
    const owner =
      sessionIds.find((id) => !sessionIds.some((other) => this.isAncestor(id, other))) ??
      sessionIds[0];
    if (!owner) return;
    const root = await this.rootFor(owner, `${ref.owner}/${ref.repo}`.toLowerCase());
    for (const thread of snapshot.threads) {
      const github = { prUrl, threadId: thread.id, outdated: thread.outdated };
      const toLine = thread.line;
      const fromLine = thread.startLine ?? thread.line;
      let threadId: number | null = null;
      for (const id of sessionIds) {
        threadId = this.store.findGithubThread(id, thread.id);
        if (threadId !== null) break;
      }
      if (threadId === null) {
        if (!root) continue;
        threadId = this.store.createThread({
          sessionId: owner,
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
   * Posts a sessionhub message as a reply in its GitHub review thread, once. Throws while
   * an earlier post of the same message has not returned. After a failed post, it first
   * looks for a reply with the same text in the thread, which GitHub may have taken.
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
    try {
      const earlier = this.uncertain.has(messageId)
        ? await this.findReply(thread.github.threadId, message.body)
        : null;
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
      this.uncertain.add(messageId);
      throw error;
    } finally {
      this.posting.delete(messageId);
    }
    this.notifier.changed('changes', thread.sessionId);
  }

  /** The id of the newest comment in a GitHub review thread with exactly this text. */
  private async findReply(threadId: string, body: string): Promise<string | null> {
    const data = (await this.graphql(
      `query($thread: ID!) { node(id: $thread) { ... on PullRequestReviewThread { comments(last: 100) { nodes { id body } } } } }`,
      { thread: threadId },
    )) as { node: { comments: { nodes: Array<{ id: string; body: string }> } } | null };
    return data.node?.comments.nodes.findLast((comment) => comment.body === body)?.id ?? null;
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
