import type { Config } from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';
import { remoteUrl, repoRoot, type FetchResult } from '../git/git.ts';
import {
  pullRequestKey,
  slugOf,
  type CodeHost,
  type PullRequestRef,
  type PullRequestSnapshot,
} from '../hosts/code-host.ts';
import { repoKey } from '../hosts/links.ts';
import type { HostRegistry } from '../hosts/registry.ts';
import { describeChanges } from './describe-changes.ts';
import { changesChanged, overviewChanged, type Notifier } from '../notifier.ts';
import type { Store } from '../store/store.ts';

/** How many base branches the poll fetches at the same time. */
const FETCH_CONCURRENCY = 3;

/** A fetch of one base branch, for the folders and sessions of its pull requests. */
interface BaseFetch {
  slug: string;
  branch: string;
  roots: Set<string>;
  sessionIds: Set<string>;
}

const MINUTE = 60_000;

type Tracked = ReturnType<Store['trackedPullRequests']>[number];

export interface ReviewServiceOptions {
  store: Store;
  notifier: Notifier;
  config: () => Config;
  /** The code hosts that hold the pull requests. */
  hosts: HostRegistry;
  /** Fetches the base branch `branch` of `slug`, with the origin URL of the folder `root`. Without it, the poll fetches nothing. */
  fetchBase?: (root: string, branch: string, slug: string) => Promise<FetchResult>;
}

/**
 * Keeps the status of linked pull requests current and mirrors their review threads
 * into sessionhub threads.
 */
export class ReviewService {
  private readonly store: Store;
  private readonly notifier: Notifier;
  private readonly config: () => Config;
  private readonly hosts: HostRegistry;
  private readonly fetchBase: (root: string, branch: string, slug: string) => Promise<FetchResult>;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  /** The base fetches that wait for a free slot. */
  private readonly fetchQueue: Array<[string, BaseFetch]> = [];
  /** The keys of the base fetches that wait or run, so that a poll adds no second one. */
  private readonly fetchKeys = new Set<string>();
  /** The base fetches that run now. */
  private readonly fetching = new Set<Promise<void>>();
  /** When the code host last returned no pull request for an artifact, by artifact id. */
  private readonly missingAt = new Map<number, number>();
  /** Messages whose post to the code host has not returned yet. */
  private readonly posting = new Set<number>();
  /**
   * Messages whose post failed, which the code host may still have taken, as after a timeout, with
   * the time the first post started.
   */
  private readonly uncertain = new Map<number, number>();

  constructor(options: ReviewServiceOptions) {
    this.store = options.store;
    this.notifier = options.notifier;
    this.config = options.config;
    this.hosts = options.hosts;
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
    if (!this.config().hosts.github.enabled || this.running) return;
    this.running = true;
    const fetches = new Map<string, BaseFetch>();
    try {
      const now = Date.now();
      const tracked = this.store.trackedPullRequests();
      const ids = new Set(tracked.map((entry) => entry.id));
      for (const id of this.missingAt.keys()) if (!ids.has(id)) this.missingAt.delete(id);
      for (const id of this.uncertain.keys()) {
        if (this.store.getMessage(id)?.postedToHost !== false) this.uncertain.delete(id);
      }
      const due = tracked.filter((entry) => {
        if (sessionId && entry.sessionId !== sessionId) return false;
        if (this.hosts.parseUrl(entry.url) === null) return false;
        if (force) return true;
        if (!entry.pr) {
          const missing = this.missingAt.get(entry.id);
          return (
            missing === undefined ||
            now - missing >= this.config().hosts.github.idleIntervalMinutes * MINUTE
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
            ? this.config().hosts.github.liveIntervalMinutes
            : this.config().hosts.github.idleIntervalMinutes;
        return now - entry.pr.fetchedAt >= minutes * MINUTE;
      });
      const keyOf = (entry: Tracked) => {
        const ref = this.hosts.parseUrl(entry.url);
        return ref ? pullRequestKey(ref) : null;
      };
      const byKey = Map.groupBy(due, (entry) => keyOf(entry)!);
      const refs = [...byKey.values()].map((entries) => this.hosts.parseUrl(entries[0]!.url)!);
      for (const [hostId, hostRefs] of Map.groupBy(refs, (ref) => ref.host)) {
        const host = this.hosts.get(hostId)!;
        let reads;
        try {
          reads = await host.fetchPullRequests(hostRefs);
        } catch (error) {
          process.stderr.write(`${host.displayName} poll failed: ${(error as Error).message}\n`);
          continue;
        }
        for (const ref of hostRefs) {
          const key = pullRequestKey(ref);
          const entries = byKey.get(key)!;
          const url = entries[0]!.url;
          const read = reads.get(key);
          if (read === 'missing') {
            for (const entry of entries) this.missingAt.set(entry.id, now);
            continue;
          }
          try {
            if (read === undefined || read instanceof Error) throw read ?? new Error('no answer');
            for (const entry of entries) {
              this.missingAt.delete(entry.id);
              this.apply(entry, ref, read);
            }
            await this.mirror(
              tracked.filter((entry) => keyOf(entry) === key).map((entry) => entry.sessionId),
              ref,
              url,
              read,
              fetches,
            );
          } catch (error) {
            process.stderr.write(
              `${host.displayName} update of ${url} failed: ${(error as Error).message}\n`,
            );
          }
        }
      }
    } catch (error) {
      process.stderr.write(`pull request poll failed: ${(error as Error).message}\n`);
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
  private async rootFor(sessionId: string, ref: PullRequestRef): Promise<string | null> {
    const session = this.store.getSession(sessionId);
    if (!session) return null;
    const wanted = repoKey({ host: ref.host, slug: slugOf(ref) });
    for (const dir of [session.cwd, ...session.workspaces]) {
      const root = await repoRoot(dir);
      const repo = root ? this.hosts.matchRemote(await remoteUrl(root)) : null;
      if (repo && repoKey(repo) === wanted) return root;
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
    const slug = slugOf(ref);
    const roots = new Set<string>();
    const tracking: string[] = [];
    for (const sessionId of new Set(sessionIds)) {
      const root = await this.rootFor(sessionId, ref);
      if (!root) continue;
      roots.add(root);
      tracking.push(sessionId);
      this.syncThreads(sessionId, root, ref, prUrl, snapshot);
      changesChanged(this.notifier, this.store, sessionId);
    }
    if (!snapshot.status.baseRefName || roots.size === 0) return;
    const key = `${ref.host}:${slug}\0${snapshot.status.baseRefName}`;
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
    ref: PullRequestRef,
    prUrl: string,
    snapshot: PullRequestSnapshot,
  ): void {
    for (const thread of snapshot.threads) {
      const host = {
        host: ref.host,
        hostName: this.hosts.get(ref)?.displayName ?? ref.host,
        prUrl,
        threadId: thread.id,
        outdated: thread.outdated,
      };
      let threadId = this.store.findHostThread(sessionId, thread.id);
      const toLine = thread.line;
      const fromLine = thread.startLine ?? thread.line;
      if (threadId === null) {
        threadId = this.store.createThread({
          sessionId,
          root,
          path: thread.path,
          fromLine,
          toLine,
          host,
          resolved: thread.resolved,
        });
      } else {
        this.store.updateThread(threadId, { resolved: thread.resolved, host, fromLine, toLine });
      }
      for (const comment of thread.comments) {
        this.store.addMessage({
          threadId,
          author: 'host',
          authorName: comment.author,
          body: comment.body,
          at: comment.createdAt,
          posted: true,
          hostId: comment.id,
        });
      }
    }
  }

  /** The code host of a review thread, or null for an owner's own thread or an unreachable host. */
  private hostOf(thread: { host: { prUrl: string } | null } | null): CodeHost | null {
    const ref = thread?.host ? this.hosts.parseUrl(thread.host.prUrl) : null;
    return ref ? this.hosts.get(ref) : null;
  }

  /**
   * Posts a sessionhub message as a reply in its review thread on the code host. A call for
   * a message that is already posted does nothing. Throws while an earlier post of the same
   * message has not returned. A retry after a failed post can post a second reply if the
   * first post reached the host but is no longer among the thread's last 100 comments, or if
   * the daemon restarted in between.
   */
  async postReply(messageId: number): Promise<void> {
    const message = this.store.getMessage(messageId);
    if (!message) throw new RpcError(`no message ${messageId}`, 'not_found');
    const thread = this.store.getThread(message.threadId);
    const host = this.hostOf(thread);
    if (!thread?.host || !host)
      throw new RpcError('this thread is not a review thread of a code host', 'invalid');
    if (message.postedToHost) return;
    if (this.posting.has(messageId))
      throw new RpcError(`this message is being posted to ${host.displayName} already`, 'invalid');
    this.posting.add(messageId);
    const firstStart = this.uncertain.get(messageId);
    try {
      const earlier =
        firstStart === undefined
          ? null
          : await host.findOwnReply(
              thread.host.threadId,
              message.body,
              firstStart,
              this.store.postedHostIds(thread.host.threadId),
            );
      this.store.markPosted(
        messageId,
        earlier ?? (await host.reply(thread.host.threadId, message.body)),
      );
      this.uncertain.delete(messageId);
    } catch (error) {
      this.uncertain.set(messageId, firstStart ?? Date.now());
      throw error;
    } finally {
      this.posting.delete(messageId);
    }
    changesChanged(this.notifier, this.store, thread.sessionId);
  }

  async setResolved(threadId: number, resolved: boolean): Promise<void> {
    const thread = this.store.getThread(threadId);
    const host = this.hostOf(thread);
    if (!thread?.host || !host) return;
    await host.setResolved(thread.host.threadId, resolved);
  }
}
