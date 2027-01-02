import { lstatSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Config, PullRequestStatus, Worktree, WorktreeRemoval } from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';
import { fillTemplate } from '../config.ts';
import { git, repoRoot, tryGit, uncommittedFilesOrFail } from '../git/git.ts';
import {
  queryKey,
  type BranchQuery,
  type PullRequestCandidate,
  type RepoRef,
} from '../hosts/code-host.ts';
import { matchRemote } from '../hosts/links.ts';
import type { HostRegistry } from '../hosts/registry.ts';
import {
  changesChanged,
  gitChanged,
  overviewChanged,
  worktreesChanged,
  type Notifier,
} from '../notifier.ts';
import { spawnDetached } from '../sessions/child-process.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { ReviewRecord, SessionRecord, Store } from '../store/store.ts';
import { endDoneForPullRequest } from '../agents/done-check.ts';
import { pickPullRequest } from './detect-pull-requests.ts';
import { isHeldOpen, processFolders } from './folders-in-use.ts';
import { linkedWorktrees, type LinkedWorktree } from './git-worktrees.ts';
import { captureWorktreeDirectories, deleteBranchAt, holdsWorktree } from './remove-unused.ts';
import { captureCheckoutForRemoval } from './session-worktree.ts';
import { isWithin, realPath, realPathOrSame } from '../fs/folders.ts';

export interface WorktreeServiceOptions {
  store: Store;
  notifier: Notifier;
  config: () => Config;
  /** The code hosts to ask. Null: no pull request is looked up or deleted. */
  hosts: HostRegistry | null;
  env: NodeJS.ProcessEnv;
  /** Fetches the state of the session's new pull request artifacts. */
  pollPullRequests: (sessionId: string) => void;
  sessions: Pick<SessionService, 'checkGeminiUse' | 'isWorktreeReserved' | 'holdForRemoval'>;
  /** Lists the current folder of each process, or rejects. Tests replace it. */
  processFolders?: () => Promise<string[]>;
  /** Drops the done choice of the turn of a session whose done report a new pull request ended. */
  dropDone?: (sessionId: string) => void;
}

/** A pull request as the Worktrees tab matches it to a worktree. */
interface FoundPullRequest {
  url: string;
  number: number;
  state: PullRequestStatus['state'];
  headRefOid: string | null;
}

interface Claimed {
  worktree: LinkedWorktree;
  main: string;
  sessionId: string;
}

const MINUTE = 60_000;
const GEMINI_IN_USE = 'Sessionhub cannot confirm that Antigravity stopped using this folder.';
const NESTED_CHECKOUT = 'Sessionhub cannot rule out another checkout inside this folder.';

/**
 * The worktrees that a session and the sessions it started made or work in, with what
 * can happen to each (WorktreeState), and the removal of the ones that are safe to remove.
 */
export class WorktreeService {
  private readonly store: Store;
  private readonly notifier: Notifier;
  private readonly config: () => Config;
  private readonly hosts: HostRegistry | null;
  private readonly env: NodeJS.ProcessEnv;
  private readonly pollPullRequests: (sessionId: string) => void;
  private readonly sessions: WorktreeServiceOptions['sessions'];
  private readonly processFolders: () => Promise<string[]>;
  private readonly dropDone: (sessionId: string) => void;
  /** When a code host was last asked for the pull requests of a branch, by host and queryKey. */
  private readonly askedAt = new Map<string, number>();

  constructor(options: WorktreeServiceOptions) {
    this.store = options.store;
    this.notifier = options.notifier;
    this.config = options.config;
    this.hosts = options.hosts;
    this.env = options.env;
    this.pollPullRequests = options.pollPullRequests;
    this.sessions = options.sessions;
    this.processFolders = options.processFolders ?? processFolders;
    this.dropDone = options.dropDone ?? (() => {});
  }

  async list(session: SessionRecord): Promise<Worktree[]> {
    const claimed = await this.claimed(session);
    await this.detect(claimed);
    const folders = await this.processFolders().catch(() => null);
    return Promise.all(claimed.map((entry) => this.describe(entry, folders, true)));
  }

  /**
   * Adds each worktree that a marker says the session or a session it started made to the
   * declared folders of that session, so that the Changes tab and the end-of-turn reminder
   * see it without the Worktrees tab. With `ownOnly`, it adds only the worktrees that the
   * session itself made.
   */
  async claim(session: SessionRecord, ownOnly = false): Promise<void> {
    await this.claimed(session, ownOnly);
  }

  async openInEditor(session: SessionRecord, path: string): Promise<void> {
    const { worktree } = await this.find(session, path);
    const [command, ...args] = fillTemplate(this.config().editor, {
      file: worktree.path,
      line: '1',
      dir: worktree.path,
    });
    if (!command) throw new RpcError('the editor command is empty', 'invalid');
    await spawnDetached(command, args, worktree.path, this.env);
  }

  async remove(session: SessionRecord, path: string): Promise<WorktreeRemoval> {
    const entry = await this.find(session, path);
    using _cleanup = this.sessions.holdForRemoval(entry.worktree.path);
    const checkout = captureCheckoutForRemoval(entry.worktree.path, entry.worktree.branch);
    const tracked = this.trackedPullRequest(entry);
    const described = await this.describe(entry, await this.processFolders().catch(() => null));
    if (described.state !== 'safe')
      throw new RpcError(`${described.name} is not safe to remove: ${described.reason}`, 'invalid');
    const { worktree, main } = entry;
    const pr = await this.matchedPullRequest(entry);
    await using gemini = await this.sessions.checkGeminiUse(worktree.path, main);
    const folders = await this.processFolders();
    if (gemini.connected) {
      if (!(await gemini.connected())) throw new RpcError(GEMINI_IN_USE, 'invalid');
      if ((await holdsWorktree(worktree.path)) !== false)
        throw new RpcError(NESTED_CHECKOUT, 'invalid');
      folders.push(...(await this.processFolders()));
      if (!(await gemini.connected())) throw new RpcError(GEMINI_IN_USE, 'invalid');
    }
    const unchanged = await captureWorktreeDirectories(worktree.path);
    if (!unchanged) throw new RpcError(NESTED_CHECKOUT, 'invalid');
    const unsaved = await this.unsavedWork(entry, pr);
    if (unsaved)
      throw new RpcError(`${described.name} is not safe to remove: ${unsaved}`, 'invalid');
    const current = (await linkedWorktrees(main))?.worktrees.find(
      (tree) => tree.path === worktree.path,
    );
    const reason = await this.checkFolderUse(worktree.path, gemini.connected);
    if (reason) throw new RpcError(`${described.name} is not safe to remove: ${reason}`, 'invalid');
    if (!unchanged()) throw new RpcError(NESTED_CHECKOUT, 'invalid');
    if (gemini.inUse())
      throw new RpcError(`${described.name} is not safe to remove: ${GEMINI_IN_USE}`, 'invalid');
    if (
      !checkout.unchanged() ||
      !isDeepStrictEqual(worktree, current) ||
      !isDeepStrictEqual(tracked, this.trackedPullRequest(entry))
    )
      throw new RpcError(
        `${described.name} changed while checking whether it was safe to remove`,
        'invalid',
      );
    if (folders.some((dir) => isWithin(worktree.path, dir)) || isHeldOpen(worktree.path))
      throw new RpcError(`${described.name} is not safe to remove: a program uses it`, 'invalid');
    if (gemini.stillIdle && !gemini.stillIdle()) throw new RpcError(GEMINI_IN_USE, 'invalid');
    await git(main, ['worktree', 'remove', worktree.path]);
    const movedSessions = this.moveSessionsOut(worktree.path, basename(worktree.path), main);
    let removal: WorktreeRemoval = { movedSessions, remoteDeleted: false, message: null };
    if (
      worktree.branch &&
      (!worktree.head || !(await deleteBranchAt(main, worktree.branch, worktree.head)))
    )
      removal.message = `Git kept the local branch ${worktree.branch}.`;
    else if (worktree.branch) {
      // Unlike git branch -D, update-ref leaves the old upstream and push settings.
      if (
        (await tryGit(main, [
          'for-each-ref',
          '--format=%(refname)',
          `refs/heads/${worktree.branch}`,
        ])) === ''
      )
        await tryGit(main, ['config', '--local', '--remove-section', `branch.${worktree.branch}`]);
      if (pr?.state === 'merged' && pr.headRefOid)
        removal = {
          movedSessions,
          ...(await this.deleteRemoteBranch(pr.url, worktree.branch, pr.headRefOid)),
        };
    }
    worktreesChanged(this.notifier, this.store, entry.sessionId);
    changesChanged(this.notifier, this.store, entry.sessionId);
    return removal;
  }

  /**
   * Moves each session whose folder was in the removed worktree `path` to the main
   * checkout `main`, so that it can still reopen, and drops the declared folders in it.
   * Returns the moved sessions that are not archived.
   */
  private moveSessionsOut(
    path: string,
    name: string,
    main: string,
  ): Array<{ id: string; title: string }> {
    const moved: Array<{ id: string; title: string }> = [];
    for (const owner of this.store.listSessions()) {
      const rooted = isWithin(path, realPathOrSame(owner.cwd));
      const workspaces = owner.workspaces.filter(
        (folder) => !isWithin(path, realPathOrSame(folder)),
      );
      if (!rooted && workspaces.length === owner.workspaces.length) continue;
      this.store.updateSession(owner.id, { ...(rooted ? { cwd: main } : {}), workspaces });
      if (rooted) {
        this.store.addActivity(
          owner.id,
          `Moved to ${main}, because its worktree ${name} was removed`,
        );
        if (owner.state !== 'archived') moved.push({ id: owner.id, title: owner.title });
      }
      changesChanged(this.notifier, this.store, owner.id);
    }
    if (moved.length > 0) this.notifier.changed('sessions');
    return moved;
  }

  /** The sessions, not archived, whose folder is in the worktree at `path`. */
  private rootOf(path: string): Array<{ id: string; title: string }> {
    return this.store
      .listSessions()
      .filter((owner) => owner.state !== 'archived' && isWithin(path, realPathOrSame(owner.cwd)))
      .map((owner) => ({ id: owner.id, title: owner.title }));
  }

  /** The worktree at `path` among the session's, or an error. */
  private async find(session: SessionRecord, path: string): Promise<Claimed> {
    let real: string;
    try {
      real = realPath(path);
    } catch {
      throw new RpcError(`${path} is not a worktree of this session`, 'invalid');
    }
    const entry = (await this.claimed(session)).find((item) => item.worktree.path === real);
    if (!entry) throw new RpcError(`${path} is not a worktree of this session`, 'invalid');
    return entry;
  }

  /**
   * The linked worktrees of the repositories of the session and the sessions it started,
   * that one of them made (its marker), runs in (its folder) or declared. A worktree that
   * a marker claims also becomes a declared folder of that session.
   */
  private async claimed(session: SessionRecord, ownOnly = false): Promise<Claimed[]> {
    const sessions = ownOnly ? [session] : [session, ...this.store.descendantsOf(session.id)];
    const ids = new Set(sessions.map((owner) => owner.id));
    const folders = sessions.flatMap((owner) =>
      [owner.cwd, ...owner.workspaces].flatMap((dir) => {
        try {
          return [{ sessionId: owner.id, path: realPath(dir) }];
        } catch {
          return [];
        }
      }),
    );
    const seen = new Set<string>();
    const claimed: Claimed[] = [];
    for (const folder of folders) {
      // The list of one checkout names every other checkout of its repository.
      if (seen.has(folder.path) || seen.has((await repoRoot(folder.path)) ?? '')) continue;
      const found = await linkedWorktrees(folder.path);
      if (!found || seen.has(found.main)) continue;
      seen.add(found.main);
      for (const { path } of found.worktrees) seen.add(path);
      for (const worktree of found.worktrees) {
        const owner =
          (worktree.madeBy && ids.has(worktree.madeBy) ? worktree.madeBy : null) ??
          folders.find((item) => isWithin(worktree.path, item.path))?.sessionId;
        if (!owner) continue;
        claimed.push({ worktree, main: found.main, sessionId: owner });
        if (worktree.madeBy === owner) this.addFolder(owner, worktree.path);
      }
    }
    return claimed.sort((a, b) => b.worktree.createdAt - a.worktree.createdAt);
  }

  /** Adds `path` to the declared folders of the session, so the Changes tab shows it. */
  private addFolder(sessionId: string, path: string): void {
    const owner = this.store.getSession(sessionId);
    if (!owner || owner.workspaces.includes(path)) return;
    this.store.updateSession(sessionId, { workspaces: [...owner.workspaces, path] });
    this.store.addActivity(sessionId, `Made the worktree ${path}`);
    changesChanged(this.notifier, this.store, sessionId);
  }

  private async checkFolderUse(path: string, connected?: () => Promise<boolean>) {
    if (connected && !(await connected())) return GEMINI_IN_USE;
    const folders = await this.processFolders().catch(() => null);
    if (!folders) return 'Sessionhub could not check which processes use this folder.';
    if (folders.some((dir) => isWithin(path, dir))) return 'a program uses it';
    if (this.sessions.isWorktreeReserved(path)) return 'Sessionhub is opening this folder.';
    return null;
  }

  private async describe(
    entry: Claimed,
    folders: string[] | null,
    listing = false,
  ): Promise<Worktree> {
    const { worktree, main, sessionId } = entry;
    const checkout = captureCheckoutForRemoval(worktree.path, worktree.branch);
    const tracked = this.trackedPullRequest(entry);
    const review = this.reviewOf(entry);
    const pr = review ? null : await this.matchedPullRequest(entry);
    const base = {
      label: review ? `Review of #${review.number}` : null,
      path: worktree.path,
      name: basename(worktree.path),
      branch: worktree.branch,
      repo: basename(main),
      sessionId,
      createdAt: worktree.createdAt,
      pullRequest: pr ? { url: pr.url, number: pr.number, state: pr.state } : null,
      mainCheckout: main,
      rootOf: this.rootOf(worktree.path),
    };
    if (!folders)
      return {
        ...base,
        state: 'in_use',
        reason: 'Sessionhub could not check which processes use this folder.',
      };
    const user = folders.filter((folder) => isWithin(worktree.path, folder)).length;
    if (user > 0)
      return {
        ...base,
        state: 'in_use',
        reason: `${user} ${user === 1 ? 'process works' : 'processes work'} in this folder.`,
      };
    if (this.sessions.isWorktreeReserved(worktree.path))
      return { ...base, state: 'in_use', reason: 'Sessionhub is opening this folder.' };
    await using gemini = await this.sessions.checkGeminiUse(worktree.path, main);
    if ((gemini.connected && !(await gemini.connected())) || gemini.inUse())
      return { ...base, state: 'in_use', reason: GEMINI_IN_USE };
    if (review && this.store.getSession(review.sessionId)?.state !== 'archived')
      return { ...base, state: 'in_use', reason: 'A review session reads the pull request here.' };
    const candidate = review || pr?.state === 'merged' || pr?.state === 'closed';
    let unchanged: (() => boolean) | null = null;
    if (gemini.connected || (listing && candidate)) {
      unchanged = await captureWorktreeDirectories(worktree.path);
      if (!unchanged) return { ...base, state: 'in_use', reason: NESTED_CHECKOUT };
    }
    if (gemini.connected) {
      if (listing) {
        const reason = await this.checkFolderUse(worktree.path);
        if (reason) return { ...base, state: 'in_use', reason };
      }
      if (!(await gemini.connected()) || gemini.inUse())
        return { ...base, state: 'in_use', reason: GEMINI_IN_USE };
    }
    const filesUnchanged = listing && candidate ? await captureTrackedFiles(worktree.path) : null;
    const unsaved = await this.unsavedWork(entry, pr);
    if (unsaved) return { ...base, state: 'unsaved', reason: unsaved };
    if (worktree.locked)
      return { ...base, state: 'in_use', reason: 'The worktree is locked in git.' };
    if (unchanged) {
      const current = (await linkedWorktrees(main))?.worktrees.find(
        (tree) => tree.path === worktree.path,
      );
      if (listing) {
        const reason = await this.checkFolderUse(worktree.path, gemini.connected);
        if (reason) return { ...base, state: 'in_use', reason };
      }
      if (!unchanged()) return { ...base, state: 'in_use', reason: NESTED_CHECKOUT };
      if (
        !checkout.unchanged() ||
        !isDeepStrictEqual(worktree, current) ||
        !isDeepStrictEqual(tracked, this.trackedPullRequest(entry))
      )
        return {
          ...base,
          state: 'in_use',
          reason: 'The worktree or its pull request changed during the check.',
        };
      if (filesUnchanged && !filesUnchanged())
        return {
          ...base,
          state: 'unsaved',
          reason: 'Tracked files or the Git index changed or could not be checked.',
        };
      if (gemini.inUse()) return { ...base, state: 'in_use', reason: GEMINI_IN_USE };
    }
    if (review) return { ...base, state: 'safe', reason: 'The review session is archived.' };
    if (!pr) return { ...base, state: 'no_pr', reason: 'No pull request has this branch.' };
    if (pr.state === 'open' || pr.state === 'draft')
      return { ...base, state: 'pr_open', reason: `Pull request #${pr.number} is ${pr.state}.` };
    const ref = this.hosts?.parseUrl(pr.url);
    const host = (ref && this.hosts?.get(ref)?.displayName) ?? 'its code host';
    return {
      ...base,
      state: 'safe',
      reason: `Pull request #${pr.number} is ${pr.state}, and all work is on ${host}.`,
    };
  }

  /** A reason to keep the checkout, or null if Git found no unsaved work. */
  private async unsavedWork(entry: Claimed, pr: FoundPullRequest | null): Promise<string | null> {
    const { worktree } = entry;
    const files = await uncommittedFilesOrFail(worktree.path).catch(() => null);
    if (!files) return 'Git could not check for uncommitted files.';
    if (files.length)
      return `${files.length} uncommitted ${files.length === 1 ? 'file' : 'files'}.`;
    // A review session pushes no work, so only its uncommitted files count as unsaved.
    if (this.reviewOf(entry) || !worktree.head) return null;
    if (pr?.headRefOid && pr.headRefOid === worktree.head) return null;
    let count: number;
    try {
      count = Number(
        (await git(worktree.path, ['rev-list', '--count', 'HEAD', '--not', '--remotes'])).trim(),
      );
    } catch {
      return 'Git could not tell whether the commits are on a remote.';
    }
    if (count === 0) return null;
    return `${count} ${count === 1 ? 'commit is' : 'commits are'} on no remote branch.`;
  }

  /** The review of the review session that made the worktree, or null. */
  private reviewOf(entry: Claimed): ReviewRecord | null {
    const { madeBy } = entry.worktree;
    return madeBy ? this.store.review(madeBy) : null;
  }

  /** The pull request of the worktree's branch that the session tracks, or null. */
  private async matchedPullRequest(entry: Claimed): Promise<FoundPullRequest | null> {
    const tracked = this.trackedPullRequest(entry);
    if (!tracked) return null;
    if (tracked.headRefOid && !(await this.inHistory(entry.worktree.path, tracked.headRefOid)))
      return null;
    return tracked;
  }

  /** The newest pull request among the session's artifacts with the worktree's branch. */
  private trackedPullRequest(entry: Claimed): FoundPullRequest | null {
    const { branch } = entry.worktree;
    if (!branch) return null;
    const ids = new Set([entry.sessionId, ...this.store.ancestorsOf(entry.sessionId)]);
    const rank = (state: string) => (state === 'open' || state === 'draft' ? 0 : 1);
    const found = this.store
      .trackedPullRequests()
      .filter((item) => ids.has(item.sessionId) && item.pr?.headRefName === branch)
      .sort((a, b) => rank(a.pr!.state) - rank(b.pr!.state) || b.id - a.id)[0];
    const ref = found ? this.hosts?.parseUrl(found.url) : null;
    return found && ref
      ? {
          url: found.url,
          number: ref.number,
          state: found.pr!.state,
          headRefOid: found.pr!.headRefOid ?? null,
        }
      : null;
  }

  /**
   * Asks the code host for the pull request of each worktree branch that has none yet, at
   * most once per idle interval per branch, and adds each match as an artifact of its
   * session.
   */
  private async detect(claimed: Claimed[]): Promise<void> {
    const config = this.config();
    const hosts = this.hosts;
    if (!config.hosts.github.enabled || !hosts) return;
    const now = Date.now();
    const askedKey = (host: string, query: BranchQuery) => `${host}:${queryKey(query)}`;
    const wanted: Array<{
      entry: Claimed;
      queries: Array<{ host: string; query: BranchQuery }>;
      owner: string | null;
    }> = [];
    for (const entry of claimed) {
      const { branch } = entry.worktree;
      if (!branch || this.trackedPullRequest(entry) || this.reviewOf(entry)) continue;
      const remotes = await hostRemotes(entry.main);
      const repos = new Map(
        [...remotes.values()].map((repo) => [`${repo.host}:${repo.slug}`, repo]),
      );
      const due = [...repos.values()]
        .filter((repo) => hosts.get(repo))
        .map((repo) => ({ host: repo.host, query: { slug: repo.slug, branch } }))
        .filter(
          ({ host, query }) =>
            now - (this.askedAt.get(askedKey(host, query)) ?? 0) >=
            config.hosts.github.idleIntervalMinutes * MINUTE,
        );
      if (due.length === 0) continue;
      const pushRemote = await pushRemoteOf(entry.worktree.path, branch);
      const owner = remotes.get(pushRemote)?.slug.split('/')[0] ?? null;
      wanted.push({ entry, queries: due, owner });
    }
    if (wanted.length === 0) return;
    const found = new Map<string, PullRequestCandidate[]>();
    const byHost = Map.groupBy(
      wanted.flatMap((item) => item.queries),
      (item) => item.host,
    );
    for (const [hostId, items] of byHost) {
      try {
        const answers = await hosts.get(hostId)!.findPullRequests(items.map((item) => item.query));
        for (const [key, candidates] of answers) found.set(`${hostId}:${key}`, candidates);
      } catch (error) {
        process.stderr.write(`pull request search failed: ${(error as Error).message}\n`);
        return;
      }
    }
    for (const { entry, queries, owner } of wanted) {
      for (const { host, query } of queries) this.askedAt.set(askedKey(host, query), now);
      const candidates = queries.flatMap(
        ({ host, query }) => found.get(askedKey(host, query)) ?? [],
      );
      const pick = await pickPullRequest(candidates, owner, (commit) =>
        this.inHistory(entry.worktree.path, commit),
      );
      if (!pick) continue;
      const added = this.store.addArtifact(entry.sessionId, {
        kind: 'pr',
        title: `#${pick.number}`,
        url: pick.url,
      });
      if (added.created) {
        this.store.addActivity(
          entry.sessionId,
          `Found pull request #${pick.number} of ${entry.worktree.branch}`,
        );
        if (
          pick.state !== 'merged' &&
          endDoneForPullRequest(this.store, entry.sessionId, this.dropDone)
        )
          this.notifier.changed('sessions');
        overviewChanged(this.notifier, this.store, entry.sessionId);
        gitChanged(this.notifier, this.store, entry.sessionId);
        this.pollPullRequests(entry.sessionId);
      }
    }
  }

  /** Whether `commit` is HEAD of the worktree or in its history. */
  private async inHistory(path: string, commit: string): Promise<boolean> {
    try {
      await git(path, ['merge-base', '--is-ancestor', commit, 'HEAD']);
      return true;
    } catch {
      return false;
    }
  }

  /** Deletes the remote branch of a merged pull request on its code host, only when it still points at the pull request's last commit. */
  private async deleteRemoteBranch(
    url: string,
    branch: string,
    headRefOid: string,
  ): Promise<Omit<WorktreeRemoval, 'movedSessions'>> {
    const ref = this.hosts?.parseUrl(url);
    const host = ref ? this.hosts?.get(ref) : null;
    if (!ref || !host || !this.config().hosts.github.enabled)
      return { remoteDeleted: false, message: null };
    try {
      const result = await host.deleteBranch(`${ref.owner}/${ref.repo}`, branch, headRefOid);
      if (result === 'moved')
        return {
          remoteDeleted: false,
          message: `The remote branch ${branch} has commits that the pull request does not, so it stays.`,
        };
      return { remoteDeleted: result === 'deleted', message: null };
    } catch (error) {
      return {
        remoteDeleted: false,
        message: `${host.displayName} did not delete the remote branch ${branch}: ${(error as Error).message}`,
      };
    }
  }
}

// Directory times miss staging and in-place edits. Only removal gets a final Git check.
async function captureTrackedFiles(root: string) {
  const index = await tryGit(root, ['rev-parse', '--path-format=absolute', '--git-path', 'index']);
  if (!index) return () => false;
  const stamp = (path: string) => {
    try {
      const file = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (path === index && !file?.isFile()) return null;
      return (
        file && [file.dev, file.ino, file.mode, file.size, file.mtimeNs, file.ctimeNs].join('/')
      );
    } catch {
      return null;
    }
  };
  const indexBefore = stamp(index);
  if (!indexBefore) return () => false;
  const output = await git(root, ['ls-files', '--cached', '-z']).catch(() => null);
  if (output === null) return () => false;
  const paths = output
    .split('\0')
    .filter(Boolean)
    .map((file) => join(root, file));
  const before = paths.map(stamp);
  return () =>
    paths.every((path, i) => before[i] !== null && stamp(path) === before[i]) &&
    stamp(index) === indexBefore;
}

/** The code host repository of each remote of the repository, by name. */
async function hostRemotes(root: string): Promise<Map<string, RepoRef>> {
  const remotes = new Map<string, RepoRef>();
  let out: string;
  try {
    out = await git(root, ['config', '-z', '--get-regexp', '^remote\\..*\\.url$']);
  } catch {
    return remotes;
  }
  for (const entry of out.split('\0')) {
    const newline = entry.indexOf('\n');
    if (newline === -1) continue;
    const key = entry.slice(0, newline);
    const repo = matchRemote(entry.slice(newline + 1));
    if (repo) remotes.set(key.slice('remote.'.length, -'.url'.length), repo);
  }
  return remotes;
}

/** The remote that `branch` pushes to, or "origin" when git names none. */
async function pushRemoteOf(path: string, branch: string): Promise<string> {
  try {
    const name = (
      await git(path, ['for-each-ref', '--format=%(push:remotename)', `refs/heads/${branch}`])
    ).trim();
    return name || 'origin';
  } catch {
    return 'origin';
  }
}
