import { isUtf8 } from 'node:buffer';
import { existsSync, lstatSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type {
  Change,
  ChangeFile,
  ChangesView,
  DiffFile,
  FileLocation,
  FileRole,
  TestLink,
  Workspace,
} from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';
import {
  checkSourceVersion,
  FileSummaries,
  uncoveredRanges,
  untrackedContent,
  type FileDetails,
  type SummaryRequest,
} from './file-summaries.ts';
import { containedBranches } from './contained-branches.ts';
import { expandHome } from '../config.ts';
import { classifyFile, fileMoves, importCandidates } from '../git/classify.ts';
import { mergeHostCopies, type AgentRunning } from './thread-copies.ts';
import { worktreeMaker } from '../worktrees/git-worktrees.ts';
import { parseDiff, untrackedFileDiff } from '../git/diff-parser.ts';
import {
  configuredOrigin,
  currentBranch,
  headCommit,
  mergeBase,
  diffCommitsText,
  diffAttributes,
  diffText,
  fetchCommits,
  filesBetween,
  filesOnRef,
  generatedByAttributes,
  filesAt,
  hasCommit,
  remoteUrl,
  repoRoot,
  resolveBase,
  untrackedFiles,
  type Base,
} from '../git/git.ts';
import { slugOf, type PullRequestHead } from '../hosts/code-host.ts';
import { matchFetchUrl, matchRemote, parsePullRequestUrl } from '../hosts/links.ts';
import { limiter } from '../launcher/launcher.ts';
import type {
  CoverageRecord,
  Explanation,
  SessionRecord,
  Store,
  TestLinkRecord,
} from '../store/store.ts';
import { readRegularFile, readRegularFileAsync } from '../fs/regular-file.ts';
import {
  isBelow,
  leadsToOtherShare,
  isWithin,
  pathInRepository,
  realPathOrNull,
  realPathOrSame,
} from '../fs/folders.ts';

/** More core files than this in one change is more than one person can review well. */
export const TOO_BIG = 15;
const MAX_READ_BYTES = 8 * 1024 * 1024;
/** The most paths that one `files.locate` request can name, so one request stays cheap. */
const MAX_LOCATE_PATHS = 64;

/**
 * How many folders one request reads at the same time. The start of a process blocks the daemon,
 * so more folders do not load faster, and they hold up the terminals.
 */
const FOLDER_CONCURRENCY = 4;

/** How long a fetch of the commits of pull requests can take. */
const COMMITS_FETCH_MS = 15_000;

/** A file that a pull request changed. */
export interface PullRequestFile {
  /** The commit that holds the file as the pull request left it. */
  commit: string;
  path: string;
  /** Each path that a pull request of the session gave the file, `path` included. */
  names: string[];
}

export interface RootRef {
  root: string;
  isGit: boolean;
  sessionId: string;
}

function readHead(path: string): string | null {
  return readRegularFile(path, 2000)?.bytes.toString('utf8') ?? null;
}

function mtime(path: string): number | null {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

const pullRequestDone = ({ pullRequest }: Workspace) =>
  pullRequest?.state === 'merged' || pullRequest?.state === 'closed';

/**
 * Whether the work in a folder is finished: its pull request is merged or closed, or every
 * changed file is already on the base branch.
 */
export function finished(workspace: Workspace): boolean {
  if (pullRequestDone(workspace)) return true;
  return workspace.isGit && workspace.changes.every((change) => change.kind === 'landed');
}

/** The branch that a pull request merges into, and the slug of its repository, such as "acme/widgets". */
export interface PullRequestBase {
  branch: string;
  slug: string;
}

/**
 * The session's pull request for this folder: the one whose branch is the branch of the
 * folder, in the code host repository of the folder, an open one before a merged one.
 * A fresh merge in `current` can match before the first poll. Null when none matches.
 */
export async function folderPullRequest(
  store: Store,
  sessionId: string,
  root: string,
  current?: ReadonlyMap<string, PullRequestHead>,
): Promise<{
  url: string;
  number: number;
  slug: string;
  title: string;
  pr: PullRequestHead;
} | null> {
  const branch = await currentBranch(root);
  if (!branch) return null;
  const repo = matchRemote(await remoteUrl(root));
  if (!repo) return null;
  const { slug } = repo;
  const rank = (state: string) => (state === 'open' || state === 'draft' ? 0 : 1);
  const matches = store
    .trackedPullRequests()
    .flatMap((tracked) => {
      const ref = parsePullRequestUrl(tracked.url);
      const fresh = current?.get(tracked.url);
      const pr =
        fresh?.state === 'merged'
          ? {
              ...fresh,
              headRefName: fresh.headRefName ?? tracked.pr?.headRefName ?? null,
              baseRefName: fresh.baseRefName ?? tracked.pr?.baseRefName ?? null,
            }
          : tracked.pr;
      return tracked.sessionId === sessionId &&
        pr?.headRefName === branch &&
        ref &&
        ref.host === repo.host &&
        slugOf(ref) === slug
        ? [{ id: tracked.id, url: tracked.url, number: ref.number, slug, title: tracked.title, pr }]
        : [];
    })
    .sort((a, b) => rank(a.pr.state) - rank(b.pr.state) || b.id - a.id);
  const match = matches[0];
  if (!match) return null;
  // Polling stores the title of the artifact as "#2 · Retry restores".
  const title = match.title.replace(/^#\d+ · /, '');
  return { url: match.url, number: match.number, slug, title, pr: match.pr };
}

/** The branch that the session's pull request for this folder merges into (folderPullRequest). */
export async function pullRequestBase(
  store: Store,
  sessionId: string,
  root: string,
): Promise<PullRequestBase | null> {
  const found = await folderPullRequest(store, sessionId, root);
  const base = found?.pr.baseRefName;
  return found && base ? { branch: base, slug: found.slug } : null;
}

/**
 * The files that changed in a folder, against the base of the session's work: the branch
 * that its pull request `pr` merges into, or the default branch. `mirrors` holds the
 * fetched base branches.
 */
export async function workspaceDiff(
  root: string,
  pr: PullRequestBase | null = null,
  mirrors: string | null = null,
): Promise<{ base: Base; files: DiffFile[] }> {
  const base = await workspaceBase(root, pr, mirrors);
  return { base, files: await workingFiles(root, base) };
}

function workspaceBase(root: string, pr: PullRequestBase | null, mirrors: string | null) {
  return resolveBase(root, pr?.branch ?? null, pr && mirrors ? { mirrors, slug: pr.slug } : null);
}

async function workingFiles(root: string, base: Base): Promise<DiffFile[]> {
  const files: DiffFile[] = [];
  if (base.commit) {
    const { text, tooLarge } = await diffText(root, base.commit);
    files.push(...parseDiff(text));
    for (const { index, ...lines } of tooLarge)
      Object.assign(files[index]!, lines, { tooLarge: true });
  }
  const untracked = await untrackedFiles(root);
  const attributes = await diffAttributes(root, untracked);
  for (const path of untracked) {
    const content = await untrackedContent(join(root, path), attributes.get(path)?.get('diff'));
    if (content !== undefined) files.push(untrackedFileDiff(path, content));
  }
  return files;
}

function coverageIsStale(root: string, coverage: CoverageRecord | null): boolean {
  if (!coverage) return false;
  return Object.entries(coverage.fileTimes).some(([path, time]) => {
    const now = mtime(join(root, path));
    return now !== null && now > time;
  });
}

function toTestLink(root: string, link: TestLinkRecord): TestLink {
  let check = link.check;
  if (link.checkedAt !== null) {
    const changed = mtime(join(root, link.codePath));
    if (changed !== null && changed > link.checkedAt) check = 'stale';
  }
  return { testPath: link.testPath, notes: link.notes, check, checkedAt: link.checkedAt };
}

/** The repository that holds the folder `dir` of a session, or `dir` itself outside git. */
async function rootRef(sessionId: string, dir: string): Promise<RootRef> {
  const gitRoot = await repoRoot(dir);
  return { root: gitRoot ?? dir, isGit: gitRoot !== null, sessionId };
}

/** Adds the worktrees that the session and the sessions it started made to their folders. */
/** With `ownOnly`, it claims only the worktrees of the folders of the session itself. */
export type ClaimWorktrees = (session: SessionRecord, ownOnly?: boolean) => Promise<void>;

/**
 * Builds the changes view of a session: the diff of each folder it works in, grouped
 * into the changes the agent explained, with roles, tests, coverage and review marks.
 */
export class ChangesService {
  private readonly store: Store;
  private readonly summaries = new FileSummaries();
  private readonly running: AgentRunning;
  private readonly mirrors: string | null;
  private readonly claimWorktrees: ClaimWorktrees;

  /**
   * `running` tells which sessions can take a reply to a review thread now. `mirrors`
   * holds the base branches that fetchBranch fetched. `claimWorktrees` adds the worktrees
   * that a session made to its folders before `roots` reads them.
   */
  constructor(
    store: Store,
    running: AgentRunning,
    mirrors: string | null = null,
    claimWorktrees: ClaimWorktrees = async () => {},
  ) {
    this.store = store;
    this.running = running;
    this.mirrors = mirrors;
    this.claimWorktrees = claimWorktrees;
  }

  /** workspaceDiff with the mirrors of this service. */
  workspaceDiff(
    root: string,
    pr: PullRequestBase | null,
  ): Promise<{ base: Base; files: DiffFile[] }> {
    return workspaceDiff(root, pr, this.mirrors);
  }

  /**
   * The folders of the session and the sessions it started, each once: the repository
   * that holds a folder, or the folder itself outside git. The worktrees that they made
   * count from the moment that git made them.
   */
  async roots(session: SessionRecord): Promise<RootRef[]> {
    await this.claimWorktrees(session);
    const current = this.store.getSession(session.id) ?? session;
    return this.rootsOf([current, ...this.store.descendantsOf(session.id)]);
  }

  /** The folders of the sessions `owners`, in their order, each once. */
  private async rootsOf(owners: SessionRecord[]): Promise<RootRef[]> {
    const limited = limiter(FOLDER_CONCURRENCY);
    const found = await Promise.all(
      owners.flatMap((owner) =>
        [owner.cwd, ...owner.workspaces]
          .filter((dir) => existsSync(dir))
          .map((dir) => limited(() => rootRef(owner.id, dir))),
      ),
    );
    const refs = new Map<string, RootRef>();
    for (const ref of found) if (!refs.has(ref.root)) refs.set(ref.root, ref);
    return [...refs.values()];
  }

  /**
   * The folder at `root`, as `roots` gives it, without a look at the other folders of the
   * session. Undefined when it is not one of them.
   */
  private async rootAt(session: SessionRecord, root: string): Promise<RootRef | undefined> {
    const current = this.store.getSession(session.id) ?? session;
    for (const owner of [current, ...this.store.descendantsOf(session.id)])
      for (const dir of [owner.cwd, ...owner.workspaces]) {
        if (!isWithin(root, dir) || !existsSync(dir)) continue;
        const ref = await rootRef(owner.id, dir);
        if (ref.root === root) return ref;
      }
    return (await this.roots(session)).find((ref) => ref.root === root);
  }

  /**
   * The folders of the session itself, without those of its children: each git root, and
   * each folder outside git, as `roots` gives them. `session` is the record whose folders
   * it read, after it claimed the worktrees that the session made.
   */
  async ownRoots(session: SessionRecord): Promise<{ session: SessionRecord; roots: RootRef[] }> {
    await this.claimWorktrees(session, true);
    const current = this.store.getSession(session.id) ?? session;
    return { session: current, roots: await this.rootsOf([current]) };
  }

  /**
   * For each worktree that the session made, whose work is not finished, the changed files
   * that no change explains. Such a worktree holds only the session's own work, so these
   * files need an explanation whatever turn changed them.
   */
  async unexplainedWork(session: SessionRecord): Promise<Map<string, string[]>> {
    const work = new Map<string, string[]>();
    for (const ref of await this.roots(session)) {
      if (ref.sessionId !== session.id || !ref.isGit) continue;
      if ((await worktreeMaker(ref.root)) !== session.id) continue;
      const workspace = await this.workspace(ref, 'details');
      if (finished(workspace)) continue;
      const files = workspace.changes
        .filter((change) => change.kind === 'unexplained')
        .flatMap((change) => change.files.map((file) => file.path));
      if (files.length > 0) work.set(ref.root, files);
    }
    return work;
  }

  /**
   * The folder of the session that `root` names, as `view` lists it: the repository that
   * holds it, or outside git, the session folder that holds it. A relative `root` starts at the session's
   * folder. Without `root`, the folder of the session's own working directory. Throws when
   * the folder is not one of the session's own folders.
   */
  async rootOf(session: SessionRecord, root?: string): Promise<string> {
    if (!root) return (await repoRoot(session.cwd)) ?? session.cwd;
    const dir = resolve(session.cwd, root);
    const gitRoot = await repoRoot(dir);
    const own = (await this.roots(session)).filter((ref) => ref.sessionId === session.id);
    let real = realPathOrNull(gitRoot ?? dir);
    while (real !== null) {
      const match = own.find((ref) => realPathOrNull(ref.root) === real);
      if (match) return match.root;
      const parent = gitRoot === null ? dirname(real) : real;
      real = parent === real ? null : parent;
    }
    throw new RpcError(`${root} is not a folder of this session`, 'invalid');
  }

  async patch(
    session: SessionRecord,
    root: string,
    path: string,
    version: string,
  ): Promise<DiffFile> {
    const ref = await this.rootAt(session, root);
    if (!ref?.isGit)
      throw new RpcError('The repository does not belong to this session.', 'invalid');
    const base = await workspaceBase(
      root,
      await pullRequestBase(this.store, ref.sessionId, root),
      this.mirrors,
    );
    return this.summaries.patch(root, base, path, version);
  }

  /** The changes of the folders at `roots`, in that order, without the threads of the session. */
  async folders(
    session: SessionRecord,
    roots: string[],
    mode?: 'summary' | 'details',
  ): Promise<ChangesView> {
    const limited = limiter(FOLDER_CONCURRENCY);
    const workspaces = await Promise.all(
      roots.map((root) =>
        limited(async () => {
          const ref = await this.rootAt(session, root);
          if (!ref) throw new RpcError(`${root} is not a folder of this session`, 'invalid');
          return this.workspace(ref, mode);
        }),
      ),
    );
    return { sessionId: session.id, workspaces, threads: [] };
  }

  async view(
    session: SessionRecord,
    mode?: 'folders' | 'summary' | 'details',
  ): Promise<ChangesView> {
    const limited = limiter(FOLDER_CONCURRENCY);
    const refs = await this.roots(session);
    const workspaces =
      mode === 'folders'
        ? await this.folderList(refs)
        : await Promise.all(refs.map((ref) => limited(() => this.workspace(ref, mode))));
    // Folders whose work is finished go last, so the open work stays at the top.
    const last = (workspace: Workspace) =>
      Number(workspace.filesPending ? pullRequestDone(workspace) : finished(workspace));
    workspaces.sort((a, b) => last(a) - last(b));
    // What the owner sent from the Git tab as a comment, review text or conflict is not on code,
    // and a discussion about a comment of a review shows with that comment.
    const all = [session, ...this.store.descendantsOf(session.id)].flatMap((owner) =>
      this.store.threadsOf(owner.id).filter((thread) => !thread.host?.entry && !thread.about),
    );
    return {
      sessionId: session.id,
      workspaces,
      threads: mergeHostCopies(this.store, all, session.id, this.running),
    };
  }

  /**
   * The full path of a file in one of the session's folders. Refuses other folders, and
   * paths that leave the folder, also through a symlink. The file need not exist.
   */
  async resolveFile(session: SessionRecord, root: string, path: string): Promise<string> {
    const real = realPathOrNull(root);
    const owned = async () =>
      !!(await this.rootAt(session, root)) ||
      (await this.roots(session)).some((ref) => realPathOrNull(ref.root) === real);
    if (real === null || !(await owned()))
      throw new RpcError(`${root} is not a folder of this session`, 'invalid');
    const full = join(real, path);
    if (leadsToOtherShare(full, [root, real]))
      throw new RpcError('the path leaves the folder', 'invalid');
    let existing = full;
    while (!entryExists(existing) && existing !== real) existing = dirname(existing);
    const target = realPathOrNull(existing);
    if (!isBelow(real, full) || target === null || !isWithin(real, target))
      throw new RpcError('the path leaves the folder', 'invalid');
    return full;
  }

  /**
   * The regular files that `paths` name, each read from `cwd` and found in one of the
   * session's folders, also through a symlink that stays inside that folder. With `outside`,
   * also a regular file elsewhere, and `~/` names the home folder. Null for any other path.
   */
  async locate(
    session: SessionRecord,
    cwd: string,
    paths: string[],
    outside = false,
  ): Promise<Array<FileLocation | null>> {
    if (paths.length > MAX_LOCATE_PATHS)
      throw new RpcError(`at most ${MAX_LOCATE_PATHS} paths at once`, 'invalid');
    const roots = (await this.roots(session)).flatMap((ref) => {
      const real = realPathOrNull(ref.root);
      return real === null ? [] : [{ root: ref.root, real }];
    });
    // The deepest folder wins, so a file in a nested repository belongs to it.
    roots.sort((a, b) => b.real.length - a.real.length);
    return paths.map((path) => {
      const named = resolve(cwd, outside ? expandHome(path) : path);
      // The path comes from terminal output, which any program can write.
      const folders = roots.flatMap(({ root, real }) => [root, real]);
      if (leadsToOtherShare(named, folders)) return null;
      const target = realPathOrNull(named);
      if (target === null || !isFile(target)) return null;
      const owner = roots.find((candidate) => isBelow(candidate.real, target));
      if (owner) return { root: owner.root, path: pathInRepository(owner.real, target) };
      return outside ? { root: dirname(target), path: basename(target), outside: true } : null;
    });
  }

  /**
   * The folders that `leadsToOtherShare` needs for a click in the session on the absolute path
   * `path`: those of the session, and `ownFolder`, a folder that sessionhub itself writes, when
   * the path is in it. Each also with its symlinks resolved.
   */
  async trustedFolders(
    session: SessionRecord,
    path: string,
    ownFolder?: string,
  ): Promise<string[]> {
    const folders = (await this.roots(session)).map(({ root }) => root);
    if (ownFolder !== undefined && isBelow(ownFolder, path)) folders.push(ownFolder);
    return folders.flatMap((folder) => [folder, realPathOrSame(folder)]);
  }

  /**
   * Reads a UTF-8 text file that no folder of the session holds. `path` is absolute. The
   * owner asks for it by a click on a link, so nothing reads it before that.
   */
  async readOutside(session: SessionRecord, path: string): Promise<string> {
    if (!isAbsolute(path)) throw new RpcError('the path is not absolute', 'invalid');
    const folders = await this.trustedFolders(session, path);
    const target = leadsToOtherShare(path, folders) ? null : realPathOrNull(path);
    if (target === null) throw new RpcError(`cannot read ${path}`, 'not_found');
    return readText(target, path, true);
  }

  /** Reads a regular file in one of the session's folders, also through a symlink inside it. */
  async readFile(
    session: SessionRecord,
    root: string,
    path: string,
    requireUtf8 = false,
    version?: string,
  ): Promise<string> {
    const full = await this.resolveFile(session, root, path);
    const target = realPathOrNull(full);
    const folder = realPathOrNull(root);
    if (target === null || folder === null) throw new RpcError(`cannot read ${path}`, 'not_found');
    if (!isBelow(folder, target)) throw new RpcError('the path leaves the folder', 'invalid');
    const check = () => {
      if (version !== undefined) checkSourceVersion(root, path, version);
    };
    check();
    return readText(target, path, requireUtf8, check);
  }

  /** Ignores local edits. With no HEAD, check git status to rule out a broken checkout. */
  async committedWork(
    sessionId: string,
    root: string,
    current: ReadonlyMap<string, PullRequestHead>,
  ): Promise<'clear' | 'outstanding' | 'unknown-base' | 'no-head'> {
    const found = await folderPullRequest(this.store, sessionId, root, current);
    const latest = found?.pr;
    const tracked = latest?.state === 'merged' ? latest.headRefOid : null;
    let baseline: string | null = null;
    if (tracked && /^[0-9a-f]{40,64}$/.test(tracked)) {
      const head = await headCommit(root);
      if (tracked === head) return 'clear';
      if (head && (await mergeBase(root, tracked, head)) === tracked) baseline = tracked;
    }
    const { base, files, landed } = await this.comparison(
      root,
      found,
      true,
      baseline,
      latest?.mergeCommitOid,
    );
    if (!base.commit && !baseline) return 'no-head';
    if (!base.ref && !baseline) return 'unknown-base';
    return files.some((file) => !landed.has(file.path)) ? 'outstanding' : 'clear';
  }

  /**
   * The files that each pull request of the session changed, as that pull request left them,
   * without deleted files and symlinks. A version that a later one of them replaced is left out,
   * but only when git shows which one is later. So one file can come more than once.
   * It also fetches the commits of a pull request from origin when the repository at `root` does
   * not have them. A pull request whose head and merge are both missing gives no file.
   */
  async pullRequestFiles(
    sessionId: string,
    root: string,
    current: ReadonlyMap<string, PullRequestHead>,
  ): Promise<PullRequestFile[]> {
    const pullRequests = this.store
      .trackedPullRequests()
      .filter((tracked) => tracked.sessionId === sessionId)
      .map(({ url, pr }) => ({
        url,
        head: current.get(url)?.headRefOid ?? pr?.headRefOid,
        merge: current.get(url)?.mergeCommitOid ?? pr?.mergeCommitOid,
        baseTip: current.get(url)?.baseRefOid ?? pr?.baseRefOid,
        baseName: current.get(url)?.baseRefName ?? pr?.baseRefName,
      }));
    if (pullRequests.length === 0) return [];
    const origin = await configuredOrigin(root);
    const repo = origin ? matchFetchUrl(origin) : null;
    const needed = pullRequests.flatMap(({ url, head, baseTip }) => {
      const ref = parsePullRequestUrl(url);
      return repo && ref?.host === repo.host && slugOf(ref) === repo.slug
        ? [[head, baseTip].filter((commit) => commit != null)]
        : [];
    });
    const deadline = Date.now() + COMMITS_FETCH_MS;
    const fetch = (commits: string[]) =>
      fetchCommits(root, commits, deadline - Date.now()).catch(() => false);
    // One commit that origin does not have fails the whole fetch.
    if (!(await fetch(needed.flat())))
      for (const commits of needed) if (Date.now() < deadline) await fetch(commits);
    const local = async (commit: string | null | undefined) =>
      commit && (await hasCommit(root, commit)) ? commit : null;
    /** The commit where the pull request started. */
    const startOf = async (head: string, bases: (string | null)[]) => {
      for (const base of bases) {
        const start = base && (await mergeBase(root, head, base));
        // A base that holds the head does not show where the pull request started.
        if (start && start !== head) return start;
      }
      return null;
    };
    const files: { commit: string; path: string; oldPath: string }[] = [];
    const names = new Map<string, Set<string>>();
    for (const pr of pullRequests) {
      const head = await local(pr.head);
      const merge = await local(pr.merge);
      const commit = merge ?? head;
      if (!commit) continue;
      // The first parent of a rebase merge can be a commit of the same pull request, so it only
      // stands in for a base tip that is not here.
      const parent = merge && `${merge}^1`;
      const branch = pr.baseName ? `refs/remotes/origin/${pr.baseName}` : null;
      const from = head ? await startOf(head, [await local(pr.baseTip), parent, branch]) : parent;
      for (const change of from ? await filesBetween(root, from, head ?? commit) : []) {
        const { path, oldPath, raw } = change;
        const group = new Set([path, oldPath ?? path].flatMap((n) => [n, ...(names.get(n) ?? [])]));
        for (const name of group) names.set(name, group);
        // The mode of a regular file after the change.
        if (/^:\d{6} 100/.test(raw)) files.push({ commit, path, oldPath: oldPath ?? path });
      }
    }
    const ancestry = new Map<string, Promise<boolean>>();
    const contains = (later: string, earlier: string) => {
      const pair = `${later} ${earlier}`;
      const known =
        ancestry.get(pair) ?? mergeBase(root, earlier, later).then((base) => base === earlier);
      ancestry.set(pair, known);
      return known;
    };
    const newest: PullRequestFile[] = [];
    for (const { commit, path } of files) {
      const others = files.filter(
        (file) => file.commit !== commit && (file.path === path || file.oldPath === path),
      );
      let replaced = false;
      for (const other of others) replaced ||= await contains(other.commit, commit);
      if (!replaced) newest.push({ commit, path, names: [...names.get(path)!] });
    }
    return newest;
  }

  private async comparison(
    root: string,
    found: Awaited<ReturnType<typeof folderPullRequest>>,
    committed = false,
    baseline: string | null = null,
    mergeCommit: string | null = null,
  ) {
    const prBase = found?.pr.baseRefName;
    const base = await workspaceBase(
      root,
      found && prBase ? { branch: prBase, slug: found.slug } : null,
      this.mirrors,
    );
    // A squash merge leaves the old merge base behind. A later revert can match it exactly.
    const boundary = mergeCommit ?? baseline;
    const afterSquash =
      baseline &&
      (!boundary ||
        !/^[0-9a-f]{40,64}$/.test(boundary) ||
        !base.ref ||
        !base.commit ||
        (await mergeBase(root, boundary, base.commit)) !== boundary)
        ? baseline
        : null;
    const from = afterSquash ?? base.commit;
    const files = committed
      ? from
        ? parseDiff((await diffCommitsText(root, from, 'HEAD')).text)
        : []
      : await workingFiles(root, base);
    const landed = base.tip
      ? await filesOnRef(
          root,
          base.tip,
          files,
          base.mirror,
          afterSquash ? mergeCommit : base.commit,
          {
            committed,
            afterSquash,
          },
        ).catch(() => new Set<string>())
      : new Set<string>();
    return { base, files, landed };
  }

  private async workspaceFiles(
    root: string,
    found: Awaited<ReturnType<typeof folderPullRequest>>,
    request?: SummaryRequest,
  ) {
    if (request) {
      const branch = found?.pr.baseRefName;
      const base = await workspaceBase(
        root,
        found && branch ? { branch, slug: found.slug } : null,
        this.mirrors,
      );
      return this.summaries.list(root, base, request);
    }
    const { base, files, landed } = await this.comparison(root, found);
    const generated = await generatedByAttributes(
      root,
      files.map((file) => file.path),
    );
    const wanted = files.flatMap((file) => importCandidates(file) ?? []);
    const before = [...new Set(wanted.flatMap((paths) => paths.before))];
    const after = [...new Set(wanted.flatMap((paths) => paths.after))];
    const moves = fileMoves(
      files,
      before.length > 0 ? await filesAt(root, base.commit!, before) : new Set(),
      new Set(after.filter((path) => isFile(join(root, path)))),
    );
    return { base, files, landed, generated, moves, pending: false };
  }

  /** The folders without their files. It costs a few git calls, however much changed in them. */
  private async folderList(refs: RootRef[]): Promise<Workspace[]> {
    const limited = limiter(FOLDER_CONCURRENCY);
    const listed = await Promise.all(
      refs.map((ref) =>
        limited(async () => {
          const found = ref.isGit
            ? await folderPullRequest(this.store, ref.sessionId, ref.root)
            : null;
          const branch = found?.pr.baseRefName;
          return {
            workspace: await this.folder(ref, found),
            mergesInto: found && branch ? { branch, slug: found.slug } : null,
          };
        }),
      ),
    );
    const contained = await containedBranches(
      listed
        .filter(({ workspace }) => workspace.isGit && !pullRequestDone(workspace))
        .map(({ workspace, mergesInto }) => ({
          root: workspace.root,
          branch: workspace.branch ?? null,
          hasPullRequest: !!workspace.pullRequest,
          mergesInto,
        })),
      this.mirrors,
    );
    return listed.map(({ workspace }) => {
      const containedIn = contained.get(workspace.root);
      return {
        ...workspace,
        ...(workspace.isGit ? { filesPending: true } : {}),
        ...(containedIn ? { containedIn } : {}),
      };
    });
  }

  private async folder(
    ref: RootRef,
    found: Awaited<ReturnType<typeof folderPullRequest>>,
  ): Promise<Workspace> {
    const folder = {
      sessionId: ref.sessionId,
      root: ref.root,
      name: basename(ref.root),
      isGit: ref.isGit,
      base: null,
      baseRef: null,
      branch: null,
      diff: [],
      changes: [],
      coverageAt: null,
      coverageStale: false,
    };
    if (!ref.isGit) return folder;
    return {
      ...folder,
      branch: await currentBranch(ref.root),
      pullRequest: found && {
        number: found.number,
        url: found.url,
        state: found.pr.state,
        title: found.title,
      },
    };
  }

  private async workspace(ref: RootRef, mode?: 'summary' | 'details'): Promise<Workspace> {
    if (!ref.isGit) return this.folder(ref, null);
    const found = await folderPullRequest(this.store, ref.sessionId, ref.root);
    const coverage = mode === 'summary' ? null : this.store.latestCoverage(ref.sessionId, ref.root);
    const request: SummaryRequest | undefined =
      mode === 'summary'
        ? { mode, coverageId: this.store.latestCoverageId(ref.sessionId, ref.root) }
        : mode === 'details'
          ? { mode, coverage }
          : undefined;
    const links = this.store.testLinksOf(ref.sessionId, ref.root);
    const comparison = await this.workspaceFiles(ref.root, found, request);
    const { base, files, pending } = comparison;
    const changes = groupChanges({
      ...comparison,
      root: ref.root,
      landedRef: base.ref,
      coverage: mode ? null : coverage,
      links,
      reviewed: this.store.reviewedOf(ref.sessionId, ref.root),
      explanations: this.store.explanationsOf(ref.sessionId, ref.root),
      headOf: (file) =>
        mode || file.status === 'deleted' || file.binary
          ? null
          : readHead(join(ref.root, file.path)),
    });

    return {
      ...(await this.folder(ref, found)),
      ...(pending ? { detailsPending: true } : {}),
      base: base.commit,
      baseRef: base.ref,
      diff: files,
      changes,
      coverageAt: coverage?.at ?? null,
      coverageStale: coverageIsStale(ref.root, coverage),
    };
  }
}

/** What groupChanges reads about the changed files of one folder. */
export interface ChangeInputs {
  details?: Map<string, FileDetails>;
  root: string;
  files: DiffFile[];
  /** The paths of the files that the base branch has as they are here. */
  landed: Set<string>;
  /** The branch of the base, such as "origin/main". Needed when `landed` is not empty. */
  landedRef: string | null;
  /** The paths that `.gitattributes` marks as generated. */
  generated: Set<string>;
  moves: ReturnType<typeof fileMoves>;
  coverage: CoverageRecord | null;
  links: TestLinkRecord[];
  reviewed: Set<string>;
  explanations: Explanation[];
  /** The start of the new content of a file, or null for a deleted or binary file. */
  headOf: (file: DiffFile) => string | null;
}

/**
 * The changes of a folder, as the Changes view shows them: the files that no explanation
 * claims first, under "Not explained", then one change per explanation that claims a file,
 * then the files that the base branch already has. Each file is in one change.
 */
export function groupChanges(inputs: ChangeInputs): Change[] {
  const { root, files, landed, generated, moves, coverage, links, reviewed } = inputs;
  const testPaths = new Set(links.map((link) => link.testPath));
  const linksByCode = Map.groupBy(links, (link) => link.codePath);
  const byPath = new Map(files.map((file) => [file.path, file]));

  const describe = (
    file: DiffFile,
    extra?: { readOrder?: number | undefined; note?: string | undefined },
  ): ChangeFile => {
    const detail = inputs.details?.get(file.path);
    const classification =
      detail?.classification ??
      classifyFile(file, inputs.headOf(file), generated.has(file.path), moves);
    const role: FileRole = testPaths.has(file.path) ? 'test' : classification.role;
    return {
      path: file.path,
      role,
      foldReason: role === 'test' ? null : classification.reason,
      readOrder: extra?.readOrder ?? null,
      note: extra?.note ?? (classification.reason ? classification.reason : null),
      noteBy: extra?.note ? 'agent' : classification.reason ? 'sessionhub' : null,
      tests: (linksByCode.get(file.path) ?? []).map((link) => toTestLink(root, link)),
      uncovered:
        role === 'core' ? (detail ? detail.uncovered : uncoveredRanges(file, coverage)) : null,
      reviewed: reviewed.has(file.path),
    };
  };

  const claimed = new Set<string>();
  const explained: Array<{ explanation: Explanation; files: ChangeFile[] }> = [];
  for (const explanation of inputs.explanations) {
    const changeFiles: ChangeFile[] = [];
    for (const entry of explanation.files) {
      const file = byPath.get(entry.path);
      if (!file || claimed.has(file.path) || landed.has(file.path)) continue;
      claimed.add(file.path);
      changeFiles.push(describe(file, entry));
    }
    if (changeFiles.length > 0) explained.push({ explanation, files: changeFiles });
  }
  // A changed test file that no change claims joins the group of the code file that it tests,
  // so that it is reviewed with that code. Every explanation claims its files first.
  const withTests = (groupFiles: ChangeFile[]) => {
    for (const file of [...groupFiles]) {
      for (const link of linksByCode.get(file.path) ?? []) {
        const test = byPath.get(link.testPath);
        if (!test || claimed.has(test.path) || landed.has(test.path)) continue;
        claimed.add(test.path);
        groupFiles.push(describe(test));
      }
    }
    return groupFiles;
  };
  const changes = explained.map(({ explanation, files: groupFiles }): Change => {
    const changeFiles = withTests(groupFiles);
    return {
      id: `explained-${explanation.id}`,
      title: explanation.title,
      summary: explanation.summary,
      kind: 'explained',
      tooBig: changeFiles.filter((file) => file.role === 'core').length > TOO_BIG,
      files: sortFiles(changeFiles),
    };
  });

  const unexplained = withTests(
    files
      .filter(
        (file) => !claimed.has(file.path) && !testPaths.has(file.path) && !landed.has(file.path),
      )
      .map((file) => {
        claimed.add(file.path);
        return describe(file);
      }),
  );
  // A test file whose code file is in no change, such as a test of code that did not change.
  for (const file of files)
    if (!claimed.has(file.path) && !landed.has(file.path)) {
      claimed.add(file.path);
      unexplained.push(describe(file));
    }
  // Files that no change claims come first, so the reviewer does not miss them.
  if (unexplained.length > 0) {
    changes.unshift({
      id: 'unexplained',
      title: 'Not explained',
      summary:
        changes.length === 0
          ? 'The session has not explained its changes yet. Ask it to, or read the files below.'
          : 'No change claims these files. Comment on them to ask the session why, or check them yourself.',
      kind: 'unexplained',
      tooBig: unexplained.filter((file) => file.role === 'core').length > TOO_BIG,
      files: sortFiles(unexplained),
    });
  }

  if (landed.size > 0) {
    const branch = inputs.landedRef!.replace(/^origin\//, '');
    changes.push({
      id: 'landed',
      title: `On ${branch} already`,
      summary: `${branch} has or had these files as they are here.`,
      kind: 'landed',
      tooBig: false,
      files: sortFiles(files.filter((file) => landed.has(file.path)).map((file) => describe(file))),
    });
  }
  return changes;
}

const roleOrder: Record<FileRole, number> = { core: 0, test: 1, generated: 2, mechanical: 3 };

/** Core files first, in the agent's reading order, then the folded files. */
function sortFiles(files: ChangeFile[]): ChangeFile[] {
  return [...files].sort(
    (a, b) =>
      roleOrder[a.role] - roleOrder[b.role] ||
      (a.readOrder ?? Number.MAX_SAFE_INTEGER) - (b.readOrder ?? Number.MAX_SAFE_INTEGER) ||
      a.path.localeCompare(b.path),
  );
}

/** The text of the regular file at `target`. Errors name it as `path`. `afterRead` can throw. */
async function readText(
  target: string,
  path: string,
  requireUtf8: boolean,
  afterRead?: () => void,
): Promise<string> {
  const start = await readRegularFileAsync(target, MAX_READ_BYTES);
  afterRead?.();
  if (!start) throw new RpcError(`cannot read ${path}`, 'not_found');
  if (start.truncated) throw new RpcError(`${path} is too large to show`, 'too_large');
  if (requireUtf8 && !isUtf8(start.bytes))
    throw new RpcError('Preview requires a UTF-8 text file.', 'invalid');
  return start.bytes.toString('utf8');
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** True when the path names a file, a folder or a symlink, also a symlink to nothing. */
function entryExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}
