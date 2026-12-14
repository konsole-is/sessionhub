import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Config } from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';
import { fetchBranch, githubSlug, remoteUrl, repoRoot } from '../git/git.ts';
import type { Notifier } from '../notifier.ts';
import type { Store } from '../store/store.ts';
import {
  buildQuery,
  describeChanges,
  parsePullRequestUrl,
  parseQueryResult,
  type PullRequestSnapshot,
} from './pull-requests.ts';

const run = promisify(execFile);

/** Runs a GraphQL request through the gh command line tool and its login. */
export type GraphqlRunner = (query: string, variables?: Record<string, string>) => Promise<unknown>;

export const ghGraphql: GraphqlRunner = async (query, variables = {}) => {
  const args = ['api', 'graphql', '-f', `query=${query}`];
  for (const [key, value] of Object.entries(variables)) args.push('-f', `${key}=${value}`);
  const { stdout } = await run('gh', args, { maxBuffer: 32 * 1024 * 1024 });
  const parsed = JSON.parse(stdout) as { data?: unknown; errors?: Array<{ message: string }> };
  if (parsed.errors?.length && !parsed.data)
    throw new Error(parsed.errors.map((error) => error.message).join('; '));
  return parsed.data;
};

const MINUTE = 60_000;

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
      const due = this.store.trackedPullRequests().filter((tracked) => {
        if (sessionId && tracked.sessionId !== sessionId) return false;
        if (force || !tracked.pr) return true;
        if (tracked.pr.state === 'merged' || tracked.pr.state === 'closed') return false;
        const session = this.store.getSession(tracked.sessionId);
        const live = session && session.state !== 'ended';
        const minutes =
          live || tracked.pr.checks.running > 0
            ? this.config().github.liveIntervalMinutes
            : this.config().github.idleIntervalMinutes;
        return now - tracked.pr.fetchedAt >= minutes * MINUTE;
      });
      const refs = due.map((tracked) => parsePullRequestUrl(tracked.url));
      const valid = due.filter((_, index) => refs[index] !== null);
      if (valid.length === 0) return;
      const data = (await this.graphql(
        buildQuery(refs.filter((ref) => ref !== null)),
      )) as Parameters<typeof parseQueryResult>[0];
      const snapshots = parseQueryResult(data, valid.length, now);
      for (let index = 0; index < valid.length; index++) {
        const snapshot = snapshots[index];
        if (snapshot) await this.apply(valid[index]!, snapshot);
      }
    } catch (error) {
      process.stderr.write(`github poll failed: ${(error as Error).message}\n`);
    } finally {
      this.running = false;
    }
  }

  private async apply(
    tracked: ReturnType<Store['trackedPullRequests']>[number],
    snapshot: PullRequestSnapshot,
  ): Promise<void> {
    const ref = parsePullRequestUrl(tracked.url)!;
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
      await this.syncThreads(tracked.sessionId, root, tracked.url, snapshot);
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

  private async syncThreads(
    sessionId: string,
    root: string,
    prUrl: string,
    snapshot: PullRequestSnapshot,
  ): Promise<void> {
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

  /** Posts a sessionhub message as a reply in its GitHub review thread. */
  async postReply(messageId: number): Promise<void> {
    const message = this.store.getMessage(messageId);
    if (!message) throw new RpcError(`no message ${messageId}`, 'not_found');
    const thread = this.store.getThread(message.threadId);
    if (!thread?.github) throw new RpcError('this thread is not a GitHub review thread', 'invalid');
    if (message.postedToGithub) return;
    const data = (await this.graphql(
      `mutation($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { id } } }`,
      { thread: thread.github.threadId, body: message.body },
    )) as { addPullRequestReviewThreadReply: { comment: { id: string } } };
    this.store.markPosted(messageId, data.addPullRequestReviewThreadReply.comment.id);
    this.notifier.changed('changes', thread.sessionId);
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
