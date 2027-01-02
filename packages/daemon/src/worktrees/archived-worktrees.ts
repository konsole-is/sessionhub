import { existsSync, mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ArchivedWorktree, Artifact, CreatedWorktree } from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';
import { folderIdentity, isWithin, realPathOrNull } from '../fs/folders.ts';
import {
  git,
  ignoredFiles,
  isSeparateMainCheckout,
  remoteUrl,
  repoRoot,
  tryGit,
  withoutRepoFilters,
} from '../git/git.ts';
import { itemKey, slugOf, type RepoRef } from '../hosts/code-host.ts';
import { matchFetchUrl, parsePullRequestUrl } from '../hosts/links.ts';
import { changesChanged, overviewChanged, worktreesChanged } from '../notifier.ts';
import type { ReviewService } from '../review/review-service.ts';
import type { SessionService } from '../sessions/session-service.ts';
import { isHeldOpen, processFolders, sessionUsesFolder } from './folders-in-use.ts';
import { linkedWorktrees } from './git-worktrees.ts';
import { captureTrackedFiles, captureWorktreeDirectories } from './remove-unused.ts';
import { captureCheckoutForRemoval } from './session-worktree.ts';
import { SESSION_BRANCH_PREFIX } from './session-worktree-names.ts';
import type { WorktreeServiceOptions } from './worktree-service.ts';

type Options = Pick<WorktreeServiceOptions, 'store' | 'notifier' | 'processFolders'> & {
  reviews: Pick<ReviewService, 'readPullRequestHeads'>;
  sessions: Pick<
    SessionService,
    'checkGeminiUse' | 'isWorktreeReserved' | 'holdForRemoval' | 'canCleanArchivedWorktree'
  >;
};

const changed = 'The worktree changed. Scan again.';
const busy = 'A session or program uses this folder.';
type Action = 'scan' | 'archive' | ArchivedWorktree;
const generated =
  /(?:^|\/)(?:(?:node_modules|coverage|out|dist|test-results|playwright-report|storybook-static|\.next|__pycache__)\/|[^/]+\.tsbuildinfo$)/;

async function localWork(path: string, head: string, env: NodeJS.ProcessEnv) {
  const index = await git(path, ['ls-files', '-v', '--stage', '-z'], undefined, env);
  if (
    index
      .split('\0')
      .some((file) => file && (!file.startsWith('H ') || file.startsWith('H 160000 ')))
  )
    return 'The index has a submodule, a conflict or files that Git can skip.';
  const status = ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=dirty'];
  if (await git(path, status, undefined, env)) return 'There are uncommitted files.';
  // Git can miss same-size edits with preserved timestamps. A fresh index has no cached file stats.
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'sessionhub-index-'));
  const fresh = { ...env, GIT_INDEX_FILE: join(scratch.path, 'index') };
  await git(
    path,
    ['-c', 'core.splitIndex=false', 'read-tree', '--no-sparse-checkout', head],
    undefined,
    fresh,
  );
  if (await git(path, status, undefined, fresh)) return 'There are uncommitted files.';
  const unknown = (await ignoredFiles(path)).find((file) => !generated.test(file));
  return unknown ? `Review ignored files such as ${unknown}.` : null;
}

async function sharedOrigin(main: string, path: string) {
  const [mainUrl, worktreeUrl] = await Promise.all([remoteUrl(main), remoteUrl(path)]);
  const repo = mainUrl && matchFetchUrl(mainUrl);
  return repo && worktreeUrl && isDeepStrictEqual(repo, matchFetchUrl(worktreeUrl)) ? repo : null;
}

async function sharesSeparateGitDir(main: string, path: string) {
  if ((await repoRoot(main)) !== main || !(await isSeparateMainCheckout(main))) return false;
  const common = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
  return (await git(main, common)) === (await git(path, common));
}

function gitBusy(gitDir: string) {
  return [
    'locked',
    'index.lock',
    'rebase-merge',
    'rebase-apply',
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'BISECT_START',
    'sequencer',
  ].some((name) => existsSync(join(gitDir, name)));
}

/** Checks folders created at launch. Only the original unused checkout or an exact merge qualifies. */
export class ArchivedWorktrees {
  private readonly options: Options;
  constructor(options: Options) {
    this.options = options;
  }

  list() {
    return this.options.store
      .listSessions()
      .flatMap(({ id, state, createdWorktree }) =>
        state === 'archived' && createdWorktree && existsSync(createdWorktree.path)
          ? [{ sessionId: id, path: createdWorktree.path }]
          : [],
      );
  }

  /** Archive already holds the folder. A bulk removal must acquire its own reservation. */
  async check(sessionId: string, action: Action): Promise<ArchivedWorktree> {
    const { store, sessions, notifier } = this.options;
    const owner = store.getSession(sessionId);
    const created = owner?.createdWorktree;
    const row: ArchivedWorktree = {
      sessionId,
      path: created?.path ?? (typeof action === 'object' ? action.path : ''),
      branch: null,
      head: null,
      identity: null,
      pullRequest: null,
      eligible: false,
      removed: false,
      reason: changed,
    };
    if (!created || owner?.state !== 'archived') return row;
    const { path } = created;
    if (!created.mainCheckout || created.untrustedCode || store.review(sessionId))
      return { ...row, reason: 'Sessionhub cannot verify the original checkout.' };
    try {
      using _hold = typeof action === 'object' ? sessions.holdForRemoval(path) : null;
      row.reason = await this.inspect(created, row, action);
    } catch (error) {
      row.reason =
        error instanceof RpcError && error.code === 'worktree_in_use'
          ? busy
          : 'Sessionhub could not verify this worktree.';
    }
    if (action !== 'scan') {
      if (row.removed) {
        store.updateSession(sessionId, { createdWorktree: null });
        changesChanged(notifier, store, sessionId);
        worktreesChanged(notifier, store, sessionId);
      }
      const kind = row.pullRequest ? 'merged' : 'unused';
      store.addActivity(
        sessionId,
        row.removed
          ? `Removed the ${kind} worktree ${path} and kept its branch ${row.branch}`
          : `Kept the worktree ${path}. ${row.reason}`,
      );
      overviewChanged(notifier, store, sessionId);
    }
    return row;
  }

  private tracked(sessionId: string, branch: string) {
    return this.options.store
      .artifactsOf([sessionId])
      .filter((a) => a.kind === 'pr' && a.pr?.headRefName === branch);
  }

  private async merged(
    row: ArchivedWorktree,
    tracked: Artifact[],
    repo: RepoRef | null,
    refresh: boolean,
  ) {
    const artifact = tracked[0];
    row.pullRequest = artifact?.url ?? null;
    const ref = artifact?.url && parsePullRequestUrl(artifact.url);
    if (
      !artifact?.pr ||
      !ref ||
      tracked.slice(1).some((other) => {
        const link = other.url && parsePullRequestUrl(other.url);
        return (
          !link ||
          itemKey(link) !== itemKey(ref) ||
          other.pr?.state !== artifact.pr?.state ||
          other.pr?.headRefOid !== artifact.pr?.headRefOid
        );
      })
    )
      return 'No unique pull request matches this branch.';
    if (!repo || repo.host !== ref.host || repo.slug !== slugOf(ref))
      return 'The pull request does not match the repository.';
    let pr = artifact.pr;
    if (refresh && (pr.state === 'open' || pr.state === 'draft')) {
      const fresh = (await this.options.reviews.readPullRequestHeads([ref])).get(itemKey(ref));
      if (!fresh || fresh.headRefName !== row.branch) return 'The host could not confirm a merge.';
      pr = { ...pr, ...fresh };
    }
    if (pr.state !== 'merged' || pr.headRefOid !== row.head)
      return 'The current commit does not match a merged pull request.';
    return null;
  }

  private async inspect(created: CreatedWorktree, row: ArchivedWorktree, action: Action) {
    const { sessionId, path } = row;
    const { store, sessions } = this.options;
    const main = created.mainCheckout!;
    const available = () =>
      sessions.canCleanArchivedWorktree(sessionId) &&
      !sessions.isWorktreeReserved(path) &&
      !store
        .listSessions()
        .some((other) => other.state !== 'archived' && sessionUsesFolder(other, path));
    if (realPathOrNull(path) !== path || realPathOrNull(main) !== main || path === main)
      return changed;
    const listing = await linkedWorktrees(path);
    const tree = listing?.worktrees.find((item) => item.path === path);
    if (
      !tree ||
      (listing?.main !== main && !(await sharesSeparateGitDir(main, path))) ||
      tree.madeBy !== sessionId ||
      (await repoRoot(path)) !== path
    )
      return 'The worktree does not belong to this archived session.';
    const { branch, head } = tree;
    row.branch = branch;
    row.head = head;
    if (!branch || !head) return 'No branch is checked out.';
    if (tree.locked) return 'Git locked this worktree.';
    const checkout = captureCheckoutForRemoval(path, branch);
    const gitDir = (await git(path, ['rev-parse', '--absolute-git-dir'])).trim();
    const folder = folderIdentity(path);
    const admin = folderIdentity(gitDir);
    if (!folder || !admin || !checkout.unchanged(sessionId)) return changed;
    row.identity = folder + '/' + admin;
    const tracked = this.tracked(sessionId, branch);
    const unused =
      !tracked.length &&
      branch === created.branch &&
      branch.startsWith(SESSION_BRANCH_PREFIX) &&
      head === created.baseCommit;
    const upstream = async () =>
      (await git(path, ['for-each-ref', '--format=%(upstream)', 'refs/heads/' + branch])).trim();
    let origin: RepoRef | null = null;
    if (unused) {
      if (action === 'archive') return changed;
      if (await upstream()) return 'This branch has an upstream.';
    } else {
      origin = await sharedOrigin(main, path);
      const reason = await this.merged(row, tracked, origin, action !== 'archive');
      if (reason) return reason;
    }
    if (
      typeof action === 'object' &&
      (!action.eligible ||
        action.path !== path ||
        action.identity !== row.identity ||
        action.head !== head ||
        action.branch !== branch ||
        action.pullRequest !== row.pullRequest)
    )
      return changed;
    if (!available()) return busy;
    await using gemini = await sessions.checkGeminiUse(path, main);
    const holders = this.options.processFolders ?? processFolders;
    const inUse = async () =>
      (await holders()).some((dir) => isWithin(path, dir)) ||
      (gemini.connected && !(await gemini.connected()));
    if ((await inUse()) || gemini.inUse() || isHeldOpen(path)) return busy;
    const env = { ...(await withoutRepoFilters(path)), GIT_OPTIONAL_LOCKS: '0' };
    // Git removes ignored files even without force. Watch the directories before listing them.
    const directories = await captureWorktreeDirectories(path, env);
    if (!directories) return 'Another checkout may be inside this folder.';
    const files = await captureTrackedFiles(path);
    const local = await localWork(path, head, env);
    if (local) return local;
    const current = (await linkedWorktrees(main))?.worktrees.find((item) => item.path === path);
    if (await inUse()) return busy;
    if (
      !isDeepStrictEqual(current, tree) ||
      (unused ? !!(await upstream()) : !isDeepStrictEqual(origin, await sharedOrigin(main, path)))
    )
      return changed;
    if (!available() || gemini.inUse()) return busy;
    if (
      !isDeepStrictEqual(created, store.getSession(sessionId)?.createdWorktree) ||
      !isDeepStrictEqual(tracked, this.tracked(sessionId, branch)) ||
      !files() ||
      !directories() ||
      !checkout.unchanged(sessionId) ||
      gitBusy(gitDir)
    )
      return changed;
    if (isHeldOpen(path) || (gemini.stillIdle && !gemini.stillIdle())) return busy;
    if (action === 'scan') {
      row.eligible = true;
      return unused ? 'Unused worktree.' : 'Merged pull request.';
    }
    if ((await tryGit(main, ['worktree', 'remove', path], env)) === null)
      return 'Git could not remove this worktree. Check the folder before trying again.';
    row.removed = true;
    return 'Removed';
  }
}
