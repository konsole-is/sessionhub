import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ChangesService } from '../changes/changes-service.ts';
import { gitRecords, headCommit, uncommittedFilesOrFail } from '../git/git.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import { isBelow, realPath } from '../fs/folders.ts';
import type { PullRequestHead } from '../hosts/code-host.ts';

/**
 * How long git may take for one folder. The MCP client gives up on a call after 120
 * seconds, and a check that ends later must not store a report.
 */
const GIT_TIMEOUT_MS = 60_000;

/** The key of a phase or step whose title is blank. */
const UNTITLED = '(untitled)';

/** Open work that keeps a session from saying with end_turn that its work is done. */
export interface DoneBlocker {
  requiredAction?: string;
  /** The key for this work. Items with a required action cannot be left out. */
  key: string;
  /** What is open, in one sentence. */
  why: string;
}

/**
 * The open work of a session: each phase and step of its last status report that is not
 * done; each git folder of its own, and each initialized submodule in it at any depth, with
 * uncommitted files or with a git status that sessionhub could not read. A session's
 * own checkouts also count when committed changes have yet to land, except in reviews;
 * each folder in the list `missing`; and each of its pull requests without a confirmed merge. `gitRoots` gives the git folders of the
 * session, without those of its children, and the list `missing` gives the folders of the
 * session that do not exist. The promise `states` gives the states that the code hosts report
 * now, by URL, and must not reject. A pull request without an entry counts with its stored state.
 */
export async function findDoneBlockers(
  store: Store,
  changes: ChangesService,
  session: SessionRecord,
  gitRoots: string[],
  missing: string[] = [],
  states: Promise<ReadonlyMap<string, PullRequestHead>> = Promise.resolve(new Map()),
): Promise<DoneBlocker[]> {
  // A submodule can also be a folder of the session: each folder is checked once. The walk
  // goes into the submodules of submodules too.
  const seen = new Set(gitRoots);
  const unreadable = new Set<string>();
  for (let level = gitRoots; level.length > 0;) {
    const found = await inBatches(level, (root) => submodules(root));
    level.forEach((root, index) => found[index] === null && unreadable.add(root));
    level = found.flat().filter((path): path is string => !!path && !seen.has(path));
    for (const path of level) seen.add(path);
  }
  const folders = [...seen];
  const roots = new Set(session.review ? [] : gitRoots);
  const readHead = async (root: string) => (roots.has(root) ? headCommit(root) : undefined);
  const results = await inBatches(folders, async (root) => {
    const before = await readHead(root);
    const committed = roots.has(root)
      ? await changes
          .committedWork(session.id, root, await states)
          .catch(() => 'unverified' as const)
      : 'clear';
    if (committed !== 'clear' && committed !== 'no-head') return { committed, before };
    const files = await uncommittedFilesOrFail(root, GIT_TIMEOUT_MS).catch(() => null);
    return { files, committed, before };
  });
  const after = await inBatches(folders, readHead);
  const items: Item[] = missing.map((dir) => ({
    key: dir,
    why: `The folder ${dir} of the session does not exist anymore.`,
    open: true,
  }));
  folders.forEach((root, index) => {
    const result = results[index]!;
    if (
      result.committed === 'unverified' ||
      result.before !== after[index] ||
      (result.committed === 'no-head' && result.before !== null)
    )
      items.push({
        key: root,
        why: `sessionhub could not check committed changes in ${root}.`,
        requiredAction:
          'Retry when Git can verify the commits, or use waiting_for "nothing" for Idle.',
        open: true,
      });
    else if (result.committed === 'unknown-base')
      items.push({
        key: root,
        why: `sessionhub could not identify a base branch for ${root} to check its commits.`,
        requiredAction:
          'Fetch the base branch and its history or configure origin/HEAD, then retry.',
        open: true,
      });
    else if (result.committed === 'outstanding')
      items.push({
        key: root,
        why: `${root} has committed changes that have not landed.`,
        requiredAction:
          'Those changes must land before Done. If the work stays local, use waiting_for "nothing" for Idle.',
        open: true,
      });
    else if (!result.files || unreadable.has(root))
      items.push({
        key: root,
        why: `sessionhub could not read the git status of ${root}.`,
        requiredAction:
          result.committed === 'no-head'
            ? 'Fix the Git error and retry, or use waiting_for "nothing" for Idle.'
            : undefined,
        open: true,
      });
    else if (result.files.length > 0)
      items.push({
        key: root,
        why: `${root} has ${result.files.length === 1 ? '1 uncommitted file' : `${result.files.length} uncommitted files`}.`,
        open: true,
      });
  });
  const current = await states;
  // Read after git, with no await between here and the caller's decision, so that a status
  // report that came while git ran counts.
  items.push(...statusItems(store, session));
  for (const pr of store.trackedPullRequests()) {
    if (pr.sessionId !== session.id) continue;
    const stored = pr.pr?.state;
    // A poll can store a merge after the code host gave the states.
    const state = stored === 'merged' ? stored : (current.get(pr.url)?.state ?? stored);
    if (state !== 'merged')
      items.push({
        key: pr.url,
        why: state
          ? `The pull request ${pr.url} is ${state}.`
          : `sessionhub did not read the state of the pull request ${pr.url} yet.`,
        requiredAction:
          state === 'closed'
            ? 'It must merge before the session can be done.'
            : 'It must merge before the session can be done. If it only waits for the owner to merge it, use waiting_for "external".',
        open: true,
      });
  }
  // Numbered with the finished items, so that a key does not pass to another item when one
  // of two items with one title finishes.
  return numbered(items)
    .filter((item) => item.open)
    .map(({ key, why, requiredAction }) => ({ key, why, requiredAction }));
}

type Item = DoneBlocker & { open: boolean };

/** At most this many git processes run at once, also in a checkout with many submodules. */
const GIT_AT_ONCE = 8;

/** `work` for each item, in order, with at most GIT_AT_ONCE of them running at once. */
async function inBatches<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(GIT_AT_ONCE, items.length) }, worker));
  return results;
}

/** Each phase and step of the last status report of the session, open or not. */
function statusItems(store: Store, session: SessionRecord): Item[] {
  const items: Item[] = [];
  for (const phase of store.getStatus(session.id)?.phases ?? []) {
    const phaseKey = phase.title.trim() || UNTITLED;
    items.push({
      key: phaseKey,
      why: `The phase "${phase.title}" is ${phase.state}.`,
      open: phase.state !== 'done',
    });
    for (const step of phase.items ?? [])
      items.push({
        key: `${phaseKey} / ${step.title.trim() || UNTITLED}`,
        why: `The step "${step.title}" of the phase "${phase.title}" is ${step.state}.`,
        open: step.state !== 'done',
      });
  }
  return items;
}

/** The phases and steps of the last status report of the session that are not done. */
export function openStatus(store: Store, session: SessionRecord): DoneBlocker[] {
  return numbered(statusItems(store, session))
    .filter((item) => item.open)
    .map(({ key, why }) => ({ key, why }));
}

/**
 * The initialized submodules that the index of the repository at `root` tracks, as folders
 * inside it, or null when git cannot read the index.
 */
async function submodules(root: string): Promise<string[] | null> {
  const entries = await gitRecords(
    root,
    ['ls-files', '--stage', '-z'],
    (record) => record.startsWith('160000 '),
    GIT_TIMEOUT_MS,
  ).catch((): null => null);
  if (entries === null) return null;
  // A folder that is removed while the check runs makes the index unreadable for it.
  try {
    const real = realPath(root);
    return entries
      .map((entry) => join(root, entry.slice(entry.indexOf('\t') + 1)))
      .filter((path) => existsSync(join(path, '.git')))
      .map((path) => realPath(path))
      .filter((path) => isBelow(real, path));
  } catch {
    return null;
  }
}

/**
 * Gives the second and later blockers of one key the first free suffix " (2)", " (3)" and
 * so on, so that each key names one blocker. Keys compare without case and outer spaces.
 */
function numbered<T extends DoneBlocker>(blockers: T[]): T[] {
  const plain = (text: string) => text.trim().toLowerCase();
  const taken = new Set(blockers.map((blocker) => plain(blocker.key)));
  const seen = new Set<string>();
  return blockers.map((blocker) => {
    if (!seen.has(plain(blocker.key))) {
      seen.add(plain(blocker.key));
      return blocker;
    }
    let count = 2;
    while (taken.has(plain(`${blocker.key} (${count})`))) count++;
    const key = `${blocker.key} (${count})`;
    taken.add(plain(key));
    return { ...blocker, key };
  });
}

/** A newly tracked pull request ends Done unless the owner already cleared or archived it. */
export function endDoneForPullRequest(
  store: Store,
  sessionId: string,
  dropDone: (sessionId: string) => void,
): boolean {
  const session = store.getSession(sessionId);
  if (!session || session.state === 'archived') return false;
  if (!session.done) {
    if (session.agent === 'gemini') dropDone(sessionId);
    return false;
  }
  if (session.done.clearedAt !== null) return false;
  store.updateSession(sessionId, { done: null });
  dropDone(sessionId);
  return true;
}

/** Required actions always block Done. Other keys ignore case and outer spaces. */
export function unexcused(blockers: DoneBlocker[], refersTo: string[]): DoneBlocker[] {
  const plain = (text: string) => text.trim().toLowerCase();
  const named = new Set(refersTo.map(plain));
  return blockers.filter((blocker) => blocker.requiredAction || !named.has(plain(blocker.key)));
}
