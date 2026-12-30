import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import {
  RpcError,
  sessionWorktreePath,
  type CreatedWorktree,
  type RepositoryWorktreeSettings,
} from '@sessionhub/protocol';
import { preparerFor, type WorktreePreparer } from '../agents/worktree-preparers.ts';
import { expandHome } from '../config.ts';
import { readRegularFile } from '../fs/regular-file.ts';
import { defaultBranch, fetchFromOrigin, git, tryGit, withoutRepoFilters } from '../git/git.ts';
import { prepareIgnoredFiles, type IgnoredFileSelection } from './copy-ignored-files.ts';
import { MARKER_FILE, markerOwnerPath, readMarker } from './hooks.ts';
import { holdsWorktree } from './remove-unused.ts';
import { SESSION_BRANCH_PREFIX, shortId } from './session-worktree-names.ts';
import { folderIdentity, isBelow, pathFromGit, realPath } from '../fs/folders.ts';

/** How long the fetch of the default branch may take before the base falls back. */
export const FETCH_TIMEOUT_MS = 10_000;

export interface SessionWorktreeOptions {
  sessionId: string;
  /** The real path of the folder that the session was to start in, in the main checkout. */
  startFolder: string;
  /** The real path of the main checkout. */
  mainCheckout: string;
  settings: RepositoryWorktreeSettings;
  agent: string;
  /** The agent configuration folder of the session, or null for the agent's default. */
  configDir: string | null;
  /** Reserves the destination for session admission before Git makes it visible. */
  reservePath?: (path: string) => void | Promise<void>;
  /** Save before Git can create the branch so restart can check ownership. */
  recordRegistration?: (registration: WorktreeRegistration) => void;
  /** Return false to keep a checkout that another session or process has claimed. */
  canRollBack?: (path: string) => Promise<boolean>;
  /** Leave the copy to the caller until it has checked the destination. */
  deferCopy?: boolean;
  fetchTimeoutMs?: number;
  /**
   * The commit to start the branch at, in place of the default branch. The creation then
   * fetches nothing, and `baseRef` of the result is this commit.
   */
  startAt?: string;
  /** Cancels creation with `worktree_failed`, including during registration. */
  signal?: AbortSignal;
  /** The worktree holds code that the owner does not trust, so no agent trusts it. */
  untrustedCode?: boolean;
  /** Finds the preparer of an agent. Tests replace it. */
  preparerFor?: (agent: string) => WorktreePreparer | null;
}

type Destination = Pick<CreatedWorktree, 'path' | 'branch' | 'baseCommit'>;
export type WorktreeRegistration = Destination & {
  sessionId: string;
  mainCheckout: string;
  indexLock?: string;
};

export interface SessionWorktree {
  checkout: Awaited<ReturnType<typeof captureCheckout>>;
  created: CreatedWorktree;
  /**
   * The folder to start the session in: the subfolder of the worktree at the place of the
   * start folder, or the root of the worktree when the base has no such folder.
   */
  cwd: string;
  /** The files copied from the main checkout, relative to the repository root. */
  copied: string[];
  /** For deferred copies, await this check immediately before the final admission checks. */
  checkDestination?: () => Promise<IgnoredFileSelection>;
  /** The files that the patterns name but that the worktree does not ignore, not copied. */
  notIgnored: string[];
  /** The base for the activity log, such as "origin/main", with the reason of a fallback. */
  baseNote: string;
  /** Call when the shell is ready to launch. Returns a trust error message or null. */
  trust: (mayLaunch?: () => boolean, afterWait?: () => Promise<boolean>) => Promise<string | null>;
}

/** The creations that choose a name now, by main checkout, so that two never pick one name. */
const naming = new Map<string, Promise<unknown>>();

/** The worktree folders that creations of all repositories chose and did not add yet. */
const reservedFolders = new Set<string>();

/** The marker and a `.git` file hold one short line: a longer file is not one of ours. */
const SHORT_FILE_BYTES = 4096;

/**
 * Creates a session worktree for the session `sessionId` in the repository whose main
 * checkout is `mainCheckout`: a new branch `session/<id>` without upstream, from
 * `origin/<default branch>` after a fetch, else the local default branch, else HEAD of the
 * main checkout, or from `options.startAt` when it is set. The id is the session's short id, made longer until the folder and the
 * branch are free. Writes the marker and copies ignored files from the settings and
 * preparer unless `deferCopy` is set. The caller handles trust.
 * On failure, keeps completed checkouts and published branches and throws `worktree_failed`.
 */
export async function createSessionWorktree(
  options: SessionWorktreeOptions,
): Promise<SessionWorktree> {
  const { sessionId, mainCheckout, settings } = options;
  let made: SessionWorktree['checkout'] | null = null;
  try {
    const { signal } = options;
    const base = options.startAt
      ? { commit: options.startAt, ref: options.startAt, note: `the commit ${options.startAt}` }
      : await resolveSessionBase(mainCheckout, options.fetchTimeoutMs ?? FETCH_TIMEOUT_MS);
    signal?.throwIfAborted();
    made = await inTurn(mainCheckout, async () => {
      const { path, branch } = await freeName(sessionId, mainCheckout, settings.path);
      try {
        await options.reservePath?.(path);
        const registration = { mainCheckout, sessionId, path, branch, baseCommit: base.commit };
        options.recordRegistration?.(registration);
        return await addWorktree(registration, options);
      } finally {
        reservedFolders.delete(path);
      }
    });
    signal?.throwIfAborted();
    const { unchanged } = made;
    const path = realPath(made.path);
    const marker = await sessionMarkerFile(path);
    if (!unchanged() || marker?.read() !== sessionId)
      throw new Error('The worktree changed during creation');
    const preparer = (options.preparerFor ?? preparerFor)(options.agent);
    const checkDestination = await prepareIgnoredFiles(
      mainCheckout,
      path,
      [...settings.copyFiles, ...(preparer?.extraCopyFiles ?? [])],
      unchanged,
      options.deferCopy,
    );
    const selection = options.deferCopy ? undefined : await checkDestination();
    signal?.throwIfAborted();
    const copied = selection?.copy() ?? [];
    return {
      checkout: made,
      created: {
        path,
        branch: made.branch,
        baseCommit: made.baseCommit,
        baseRef: base.ref,
        mainCheckout,
        ...(options.untrustedCode ? { untrustedCode: true } : {}),
      },
      cwd: sameSubfolder(options.startFolder, mainCheckout, path),
      copied,
      ...(options.deferCopy ? { checkDestination } : {}),
      notIgnored: selection?.notIgnored ?? [],
      baseNote: base.note,
      trust: worktreeTrust(
        options.untrustedCode ? null : preparer,
        mainCheckout,
        path,
        options.configDir,
        () => unchanged() && marker.read() === sessionId,
      ),
    };
  } catch (error) {
    const kept = made ? ` Kept the worktree at ${made.path} for manual cleanup.` : '';
    const message = error instanceof Error ? error.message : String(error);
    throw new RpcError(
      `could not create a worktree for the session: ${message}${kept}`,
      'worktree_failed',
    );
  }
}

export function worktreeTrust(
  preparer: WorktreePreparer | null,
  main: string,
  path: string,
  configDir: string | null,
  unchanged: () => boolean,
): SessionWorktree['trust'] {
  return async (mayLaunch, afterWait) => {
    if (!preparer || !unchanged()) return null;
    try {
      await preparer.trust(
        main,
        path,
        configDir,
        () => unchanged() && (!mayLaunch || mayLaunch()),
        afterWait,
      );
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
}

/**
 * Writes the marker of the session `sessionId` into the private git folder of the linked
 * worktree that holds the folder `worktree`. Resolves false, and writes nothing, for a main
 * checkout or a folder outside git.
 */
export async function writeSessionMarker(worktree: string, sessionId: string): Promise<boolean> {
  const gitDir = await linkedGitFolder(worktree);
  if (!gitDir) return false;
  return writeMarker(join(gitDir, MARKER_FILE), sessionId);
}

function writeMarker(marker: string, sessionId: string, expected?: string | null): boolean {
  const stage = mkdtempSync(marker + '.');
  const owner = join(stage, 'owner');
  let publishedDirectory = false;
  try {
    writeFileSync(owner, `${sessionId}\n`, { flag: 'wx', mode: 0o600 });
    // Both writers create a first claim exclusively. Only the daemon transfers
    // an existing marker, with no gap in which the hook could claim it.
    if (expected === null) {
      try {
        linkSync(owner, marker);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
          !code ||
          !['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK'].includes(code)
        )
          throw error;
        // A directory rename cannot replace a file or another nonempty claim.
        renameSync(stage, marker);
        publishedDirectory = true;
      }
    } else {
      if (expected !== undefined && readMarker(marker) !== expected) return false;
      renameSync(owner, markerOwnerPath(marker));
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  } finally {
    if (!publishedDirectory) {
      if (occupied(owner)) unlinkSync(owner);
      rmdirSync(stage);
    }
  }
}

/**
 * The session id in the marker of the linked worktree that holds the folder `worktree`.
 * Null without a marker, and for a main checkout or a folder outside git.
 */
export async function sessionMarker(worktree: string): Promise<string | null> {
  return (await sessionMarkerFile(worktree))?.read() ?? null;
}

/** Null for a main checkout or submodule, undefined if Git fails. Replacement checks the prior owner. */
export async function sessionMarkerFile(worktree: string) {
  const gitDir = await linkedGitFolder(worktree);
  if (gitDir === null || gitDir === undefined) return gitDir;
  const file = join(gitDir, MARKER_FILE);
  return {
    read: () => readMarker(file),
    replace(expected: string | null, sessionId: string | null): boolean {
      try {
        if (sessionId === null) {
          if (!expected || readMarker(file) !== expected) return false;
          const owner = markerOwnerPath(file);
          unlinkSync(owner);
          if (owner !== file) rmdirSync(file);
          return true;
        }
        return writeMarker(file, sessionId, expected);
      } catch {
        return false;
      }
    },
  };
}

async function linkedGitFolder(folder: string): Promise<string | null | undefined> {
  const output = await tryGit(folder, [
    'rev-parse',
    '--path-format=absolute',
    '--absolute-git-dir',
    '--git-common-dir',
  ]);
  const [gitDir, common] = output?.split('\n') ?? [];
  if (!gitDir || !common) return undefined;
  if (realPath(gitDir) === realPath(common)) return null;
  return gitDir;
}

const registrationReason = (id: string) => `sessionhub registration ${id}`;

function ownsRegistrationLock(gitDir: string, sessionId: string): boolean {
  const reason = readRegularFile(join(gitDir, 'locked'), SHORT_FILE_BYTES);
  return (
    !!reason &&
    !reason.truncated &&
    reason.bytes.toString('utf8').trim() === registrationReason(sessionId)
  );
}

export function registrationLockFolder({ path, sessionId }: WorktreeRegistration): string | null {
  const gitDir = checkoutIdentity(path)?.gitDir;
  return gitDir && ownsRegistrationLock(gitDir, sessionId) ? gitDir : null;
}

async function unlockRegistration(
  registration: WorktreeRegistration,
  checkout: SessionWorktree['checkout'],
  signal?: AbortSignal,
) {
  const { mainCheckout, path, sessionId } = registration;
  if (!checkout.gitDir || !checkout.unchanged()) return false;
  if (!ownsRegistrationLock(checkout.gitDir, sessionId)) return false;
  const file = join(checkout.gitDir, MARKER_FILE);
  if (readMarker(file) !== sessionId && !writeMarker(file, sessionId, null)) return false;
  if (!checkout.unchanged() || !ownsRegistrationLock(checkout.gitDir, sessionId)) return false;
  await git(mainCheckout, ['worktree', 'unlock', path], undefined, undefined, undefined, signal);
  return true;
}

/** Reclaim only a registration whose Git records still identify this launch. */
export async function recoverRegistration(
  registration: WorktreeRegistration,
  canRollBack: NonNullable<SessionWorktreeOptions['canRollBack']>,
): Promise<void> {
  const { mainCheckout, branch, path, baseCommit, sessionId } = registration;
  if (!occupied(path)) return;
  const checkout = await captureCheckout(registration);
  if (!checkout.unchanged() || !checkout.gitDir) return;
  const common = await tryGit(mainCheckout, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ]);
  if (!common || dirname(checkout.gitDir) !== join(pathFromGit(common), 'worktrees')) return;
  const marker = join(checkout.gitDir, MARKER_FILE);
  if (
    checkout.unchanged() &&
    readMarker(marker) === sessionId &&
    ownsIndexLock(checkout.gitDir, sessionId, registration.indexLock)
  )
    unlinkSync(join(checkout.gitDir, 'index.lock'));
  const ref = `refs/heads/${branch}`;
  const last = await tryGit(mainCheckout, ['reflog', 'show', '-1', '--format=%H %gs', ref]);
  if (last !== `${baseCommit} ${registrationReason(sessionId)}` || !(await canRollBack(path))) {
    if (checkout.unchanged() && ownsRegistrationLock(checkout.gitDir, sessionId))
      await git(mainCheckout, ['worktree', 'unlock', path]);
    return;
  }
  if (
    occupied(join(checkout.gitDir, 'locked')) &&
    !(await unlockRegistration(registration, checkout))
  )
    return;
  if (readMarker(marker) !== sessionId) return;
  const partial = !occupied(join(checkout.gitDir, 'index')) || onlyGitFile(path);
  if (!partial) return;
  await rollBackSessionWorktree(
    mainCheckout,
    { ...checkout, folderExisted: false },
    async () => (await canRollBack(path)) && readMarker(marker) === sessionId,
  );
}

async function addWorktree(
  made: WorktreeRegistration,
  options: SessionWorktreeOptions,
): Promise<SessionWorktree['checkout']> {
  const { signal, canRollBack } = options;
  const { mainCheckout, sessionId } = made;
  const folderExisted = occupied(made.path);
  if (folderExisted) throw new Error(`The worktree folder ${made.path} is already occupied`);
  let checkout: SessionWorktree['checkout'] | undefined;
  const mainEnv = await withoutRepoFilters(mainCheckout);
  const reason = registrationReason(sessionId);
  signal?.throwIfAborted();
  await git(
    mainCheckout,
    [
      'update-ref',
      '--no-deref',
      '--create-reflog',
      '-m',
      reason,
      `refs/heads/${made.branch}`,
      made.baseCommit,
      '0'.repeat(made.baseCommit.length),
    ],
    undefined,
    mainEnv,
    undefined,
    signal,
  );
  try {
    signal?.throwIfAborted();
    await git(
      mainCheckout,
      [
        'worktree',
        'add',
        '--quiet',
        '--no-checkout',
        '--lock',
        '--reason',
        reason,
        made.path,
        made.branch,
      ],
      undefined,
      mainEnv,
      undefined,
      signal,
    );
    checkout = await captureCheckout(made);
    signal?.throwIfAborted();
    if (!checkout.gitDir || !(await unlockRegistration(made, checkout, signal)))
      throw new Error('The worktree changed during registration');
    // The configuration on the new branch can turn on more filters, such as
    // through includeIf "onbranch:", so the list comes from the worktree.
    const env = await withoutRepoFilters(made.path);
    const { gitDir, unchanged } = checkout;
    const checkOwner = () => {
      if (!unchanged() || readMarker(join(gitDir, MARKER_FILE)) !== sessionId)
        throw new Error('The worktree changed during checkout');
    };
    const checkCheckout = async () => {
      const tip = await git(
        made.path,
        ['rev-parse', '--verify', 'HEAD'],
        undefined,
        env,
        undefined,
        signal,
      );
      if (tip.trim() !== made.baseCommit)
        throw new Error(`The branch ${made.branch} moved during checkout`);
      checkOwner();
    };
    await checkCheckout();
    await initializeIndex(made, gitDir, env, checkOwner, checkCheckout, options);
  } catch (error) {
    if (signal?.aborted) throw error;
    const gitDir = registrationLockFolder(made);
    if (gitDir) {
      // Git can time out after registering the checkout but before reporting success.
      checkout ??= await captureCheckout(made);
      if (checkout.gitDir !== gitDir || registrationLockFolder(made) !== gitDir) throw error;
      await tryGit(mainCheckout, ['worktree', 'unlock', made.path]);
    }
    if (checkout)
      await rollBackSessionWorktree(mainCheckout, { ...checkout, folderExisted }, canRollBack);
    throw error;
  }
  return checkout;
}

async function initializeIndex(
  made: WorktreeRegistration,
  gitDir: string,
  env: NodeJS.ProcessEnv,
  checkOwner: () => void,
  checkCheckout: () => Promise<void>,
  { signal, recordRegistration }: SessionWorktreeOptions,
) {
  const stage = mkdtempSync(join(gitDir, 'sessionhub-index-'));
  const sameStage = captureFolder(stage);
  const prepared = join(stage, 'index');
  const index = join(gitDir, 'index');
  const lock = index + '.lock';
  const indexEnv = { ...env, GIT_INDEX_FILE: prepared };
  try {
    await git(made.path, ['read-tree', made.baseCommit], undefined, indexEnv, undefined, signal);
    const sparse = await git(
      made.path,
      ['config', '--bool', '--default=false', 'core.sparseCheckout'],
      undefined,
      indexEnv,
      undefined,
      signal,
    );
    if (sparse.trim() === 'true') {
      // Reapply can remove files outside the cone. Give it an empty working directory.
      const empty = join(stage, 'empty');
      mkdirSync(empty);
      try {
        await git(
          empty,
          ['sparse-checkout', 'reapply'],
          undefined,
          { ...indexEnv, GIT_DIR: gitDir, GIT_WORK_TREE: empty },
          undefined,
          signal,
        );
      } finally {
        if (sameStage()) rmdirSync(empty);
      }
    }
    signal?.throwIfAborted();
    await checkCheckout();
    if (!sameStage()) throw new Error('The temporary index folder changed');
    writeFileSync(lock, registrationReason(made.sessionId), { flag: 'wx' });
    const stamp = gitFileStamp(gitDir, 'index.lock');
    const ownsLock = () => ownsIndexLock(gitDir, made.sessionId, stamp);
    try {
      if (!stamp) throw new Error('The checkout lost its index lock');
      recordRegistration?.({ ...made, indexLock: stamp });
      if (occupied(index)) throw new Error('The checkout already has an index');
      // checkout-index without --force refuses files saved since registration.
      await git(
        made.path,
        ['checkout-index', '--all', '--index'],
        undefined,
        indexEnv,
        undefined,
        signal,
      );
      checkOwner();
      if (!sameStage() || !ownsLock() || occupied(index))
        throw new Error('The checkout index changed during setup');
      renameSync(prepared, index);
      await checkCheckout();
      if (!ownsLock()) throw new Error('The checkout lost its index lock');
    } finally {
      if (ownsLock()) unlinkSync(lock);
    }
  } finally {
    if (sameStage()) {
      if (occupied(prepared)) unlinkSync(prepared);
      rmdirSync(stage);
    }
  }
}

/** Runs `work` after the earlier work for the same main checkout ends. */
async function inTurn<T>(mainCheckout: string, work: () => Promise<T>): Promise<T> {
  const before = naming.get(mainCheckout) ?? Promise.resolve();
  const run = before.then(work, work);
  naming.set(mainCheckout, run);
  try {
    return await run;
  } finally {
    if (naming.get(mainCheckout) === run) naming.delete(mainCheckout);
  }
}

interface SessionBase {
  commit: string;
  ref: string;
  note: string;
}

async function resolveSessionBase(mainCheckout: string, timeoutMs: number): Promise<SessionBase> {
  const commitOf = (ref: string) =>
    tryGit(mainCheckout, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  const name = (await defaultBranch(mainCheckout))?.replace(/^origin\//, '') ?? null;
  let reason = 'the repository has no origin';
  if (name && (await tryGit(mainCheckout, ['remote', 'get-url', 'origin'])) !== null) {
    const commit = await fetchFromOrigin(mainCheckout, name, timeoutMs);
    if (commit) return { commit, ref: `origin/${name}`, note: `origin/${name}` };
    reason = `the fetch of ${name} from origin failed`;
  }
  if (name) {
    const commit = await commitOf(`refs/heads/${name}`);
    if (commit) return { commit, ref: name, note: `the local branch ${name}, because ${reason}` };
  }
  const head = await commitOf('HEAD');
  if (!head) throw new Error('the repository has no commit');
  return {
    commit: head,
    ref: 'HEAD',
    note: 'HEAD of the main checkout, because it has no default branch',
  };
}

/**
 * The folder and the branch of the session worktree, with the shortest id from 8
 * characters up for which neither exists and no other creation reserved the folder.
 * The caller releases the reservation on the returned path when its add ends.
 */
async function freeName(
  sessionId: string,
  mainCheckout: string,
  template: string,
): Promise<{ path: string; branch: string }> {
  for (let length = 8; length <= shortId(sessionId, Infinity).length; length++) {
    const id = shortId(sessionId, length);
    const path = normalize(expandHome(sessionWorktreePath(template, mainCheckout, id)));
    if (!isAbsolute(path))
      throw new Error(
        `the worktree folder ${path} is not an absolute path: check the path template`,
      );
    const branch = `${SESSION_BRANCH_PREFIX}${id}`;
    const branchTaken = await tryGit(mainCheckout, [
      'rev-parse',
      '--verify',
      '--quiet',
      `refs/heads/${branch}`,
    ]);
    const key = folderKey(path);
    if (!occupied(path) && branchTaken === null && !reservedFolders.has(key)) {
      reservedFolders.add(key);
      return { path: key, branch };
    }
  }
  throw new Error('every folder or branch name for the session is taken: check the path template');
}

/** One key for the paths that name one folder, through symlinks in its parent too. */
function folderKey(path: string): string {
  let parent = dirname(path);
  while (dirname(parent) !== parent && !lstatSync(parent, { throwIfNoEntry: false }))
    parent = dirname(parent);
  if (!statSync(parent).isDirectory()) throw new Error(`${parent} is not a folder`);
  return join(realPath(parent), relative(parent, path));
}

/** The folder of the worktree at the place of the start folder, or its root. */
function sameSubfolder(startFolder: string, mainCheckout: string, worktree: string): string {
  if (!isBelow(mainCheckout, startFolder)) return worktree;
  const folder = resolve(worktree, relative(mainCheckout, startFolder));
  try {
    const real = realPath(folder);
    if (statSync(real).isDirectory() && isBelow(worktree, real)) return real;
  } catch {
    // The base has no such folder.
  }
  return worktree;
}

/**
 * Remove only an empty, unfinished checkout. Leave the branch and let Git prune
 * the registration because removing by path can delete a replacement checkout.
 */
export async function rollBackSessionWorktree(
  mainCheckout: string,
  made: SessionWorktree['checkout'] & { folderExisted?: boolean },
  canRollBack?: SessionWorktreeOptions['canRollBack'],
): Promise<void> {
  const { gitDir, unchanged } = made;
  if (made.folderExisted !== false || !gitDir || !unchanged()) return;
  // git status in the worktree runs the filters that its own configuration turns on.
  const env = await withoutRepoFilters(made.path).catch(() => null);
  const marker = join(gitDir, MARKER_FILE);
  const owner = readMarker(marker);
  let index: string | null = null;
  const mayRemove = async () => {
    if (made.sessionId && owner !== null && owner !== made.sessionId) return false;
    if (
      (await tryGit(made.path, ['rev-parse', '--verify', 'HEAD'], env ?? undefined)) !==
      made.baseCommit
    )
      return false;
    if (canRollBack && !(await canRollBack(made.path))) return false;
    if (!unchanged() || (await holdsWorktree(made.path, env ?? undefined)) !== false) return false;
    index = gitFileStamp(gitDir, 'index');
    if (index !== null) {
      if (!env || !made.sessionId || owner !== made.sessionId || !onlyGitFile(made.path))
        return false;
      if (occupied(join(gitDir, 'index.lock'))) return false;
      const diff = [
        'diff-index',
        '--cached',
        '--quiet',
        '--no-ext-diff',
        '--ignore-submodules=none',
        made.baseCommit,
        '--',
      ];
      if ((await tryGit(made.path, diff, env)) !== '') return false;
    }
    return true;
  };
  const common = await tryGit(mainCheckout, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ]);
  if (!common || dirname(gitDir) !== join(pathFromGit(common), 'worktrees')) return;
  if (!(await mayRemove().catch(() => false))) return;
  if (!unchanged() || readMarker(marker) !== owner) return;
  removeUnpopulatedCheckout(made.path, gitDir, index);
}

function onlyGitFile(path: string): boolean {
  const entries = readdirSync(path);
  return entries.length === 1 && entries[0] === '.git';
}

function ownsIndexLock(
  gitDir: string,
  sessionId: string,
  stamp: string | null | undefined,
): boolean {
  return (
    !!stamp &&
    readRegularFile(join(gitDir, 'index.lock'), SHORT_FILE_BYTES)?.bytes.toString() ===
      registrationReason(sessionId) &&
    gitFileStamp(gitDir, 'index.lock') === stamp
  );
}

function gitFileStamp(gitDir: string, name: string): string | null {
  const file = lstatSync(join(gitDir, name), { bigint: true, throwIfNoEntry: false });
  if (!file) return null;
  if (!file.isFile()) throw new Error(`Invalid Git file: ${name}`);
  return `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`;
}

function removeUnpopulatedCheckout(path: string, gitDir: string, index: string | null): void {
  try {
    if (!onlyGitFile(path) || gitFileStamp(gitDir, 'index') !== index) return;
    if (['index.lock', 'locked'].some((name) => occupied(join(gitDir, name)))) return;
    const sameFolder = captureFolder(path);
    const link = join(path, '.git');
    const file = readRegularFile(link, SHORT_FILE_BYTES);
    if (!file || file.truncated) return;
    unlinkSync(link);
    try {
      rmdirSync(path);
    } catch {
      if (sameFolder()) writeFileSync(link, file.bytes, { flag: 'wx' });
    }
  } catch {
    return;
  }
}

/** True when something, also a dangling symlink, has the name `path`. */
function occupied(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

/** Capture immediately after Git adds the checkout, before any further work. */
export async function captureCheckout(made: Destination & { sessionId?: string }) {
  const checkout = captureLinkedCheckout(made.path);
  const head = checkout.gitDir && (await tryGit(made.path, ['symbolic-ref', '-q', 'HEAD']));
  return {
    ...made,
    gitDir: checkout.gitDir,
    unchanged: () => head === `refs/heads/${made.branch}` && checkout.unchanged(),
  };
}

/** Check folder and HEAD stability without yielding between admission and insertion. */
export function captureLinkedCheckout(path: string) {
  const sameFolder = captureFolder(path);
  const original = checkoutIdentity(path);
  const sameGitDir = original && captureFolder(original.gitDir);
  return {
    gitDir: original?.gitDir,
    reftable: original?.reftable,
    unchanged: () => {
      if (!original || !sameFolder() || !sameGitDir?.()) return false;
      const now = checkoutIdentity(path);
      return now?.gitDir === original.gitDir && now.head === original.head;
    },
  };
}

export function siblingCheckoutIdentity(cwd: string, roots: string[]) {
  const folder = folderIdentity(cwd);
  if (!folder) return null;
  const checkouts = [];
  for (const root of roots) {
    const checkout = checkoutIdentity(root);
    if (!checkout) return null;
    const worktree = folderIdentity(root);
    const privateDir = folderIdentity(checkout.gitDir);
    if (!worktree || !privateDir) return null;
    const owner = readMarker(join(checkout.gitDir, MARKER_FILE));
    checkouts.push({ root, worktree, privateDir, ...checkout, owner });
  }
  return { folder, checkouts };
}

/** After the last process scan, call unchanged with the required marker owner, if any. */
export function captureCheckoutForRemoval(path: string, branch: string | null) {
  const checkout = captureLinkedCheckout(path);
  const { gitDir } = checkout;
  const owner = () => gitDir && readMarker(join(gitDir, MARKER_FILE));
  const originalOwner = owner();
  // A commit on the current branch leaves the worktree's symbolic HEAD unchanged.
  const branchStamp = () => {
    if (!gitDir || !branch) return null;
    const common = dirname(dirname(gitDir));
    try {
      return checkout.reftable
        ? gitFileStamp(common, 'reftable/tables.list')
        : (gitFileStamp(common, `refs/heads/${branch}`) ?? gitFileStamp(common, 'packed-refs'));
    } catch {
      return null;
    }
  };
  const ref = branchStamp();
  return {
    unchanged: (requiredOwner?: string) =>
      checkout.unchanged() &&
      (!branch || (ref !== null && ref === branchStamp())) &&
      (!requiredOwner || (originalOwner === requiredOwner && owner() === requiredOwner)),
  };
}

/** The check fails for a missing or replaced folder, even when Git reuses its name. */
export function captureFolder(path: string): () => boolean {
  const original = folderIdentity(path);
  return () => original !== null && folderIdentity(path) === original;
}

/** A restart may extend trust only to the same checkout of the same repository. */
export function trustIdentity(created: CreatedWorktree, sessionId: string): string | null {
  if (!created.mainCheckout || created.untrustedCode) return null;
  const identity = checkoutIdentity(created.path);
  if (!identity) return null;
  if (readMarker(join(identity.gitDir, MARKER_FILE)) !== sessionId) return null;
  const folders = [created.mainCheckout, created.path, identity.gitDir].map(folderIdentity);
  return folders.includes(null) ? null : JSON.stringify([...folders, identity.head]);
}

function checkoutIdentity(path: string) {
  try {
    const file = readRegularFile(join(path, '.git'), SHORT_FILE_BYTES);
    if (!file || file.truncated) return null;
    const line = file.bytes.toString('utf8').trim();
    if (!line.startsWith('gitdir: ')) return null;
    const folder = pathFromGit(line.slice('gitdir: '.length));
    const gitDir = isAbsolute(folder) ? folder : resolve(path, folder);
    const ref = readRegularFile(join(gitDir, 'HEAD'), SHORT_FILE_BYTES);
    if (!ref || ref.truncated) return null;
    const head = ref.bytes.toString('utf8').trim();
    if (head !== 'ref: refs/heads/.invalid') return { gitDir, head };
    // Reftable leaves HEAD as a placeholder. Its private table list changes on a switch.
    const tables = readRegularFile(join(gitDir, 'reftable', 'tables.list'), SHORT_FILE_BYTES);
    if (!tables || tables.truncated || !tables.bytes.length) return null;
    return { gitDir, head: tables.bytes.toString('utf8'), reftable: true };
  } catch {
    return null;
  }
}
