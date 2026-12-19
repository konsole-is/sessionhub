import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ChangesService } from '../changes/changes-service.ts';
import { gitRecords, uncommittedFilesOrFail } from '../git/git.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import { isBelow, realPath } from '../fs/folders.ts';
import type { PullRequestState } from '../hosts/code-host.ts';

/**
 * How long git may take for one folder. The MCP client gives up on a call after 120
 * seconds, and a check that ends later must not store a report.
 */
const GIT_TIMEOUT_MS = 60_000;

/** The key of a phase or step whose title is blank. */
const UNTITLED = '(untitled)';

/** Open work that keeps a session from saying with end_turn that its work is done. */
export interface DoneBlocker {
  /** The text that a left_out item gives as refers_to to account for this work. */
  key: string;
  /** What is open, in one sentence. */
  why: string;
}

/**
 * The open work of a session: each phase and step of its last status report that is not
 * done; each git folder of its own, and each initialized submodule in it at any depth, with
 * uncommitted files or with a git status that sessionhub could not read. A session's
 * own checkouts also count when committed changes have yet to land, except in reviews;
 * each folder in the list `missing`; and each of its pull requests that is open, a draft, or
 * of a state that sessionhub did not read yet. `gitRoots` gives the git folders of the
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
  states: Promise<ReadonlyMap<string, PullRequestState>> = Promise.resolve(new Map()),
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
  const roots = new Set(gitRoots);
  const results = await inBatches(folders, async (root) => {
    try {
      const files = await uncommittedFilesOrFail(root, GIT_TIMEOUT_MS);
      const outstanding =
        files.length === 0 &&
        roots.has(root) &&
        !session.review &&
        (await changes.hasOutstandingChanges(session.id, root));
      return { files, outstanding };
    } catch {
      return null;
    }
  });
  const items: Item[] = missing.map((dir) => ({
    key: dir,
    why: `The folder ${dir} of the session does not exist anymore.`,
    open: true,
  }));
  folders.forEach((root, index) => {
    const result = results[index];
    if (!result || unreadable.has(root))
      items.push({
        key: root,
        why: `sessionhub could not read the git status of ${root}.`,
        open: true,
      });
    else if (result.outstanding)
      items.push({
        key: root,
        why: `${root} has committed changes that have not landed.`,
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
    const ended = stored === 'merged' || stored === 'closed';
    const state = ended ? stored : (current.get(pr.url) ?? stored);
    if (!state)
      items.push({
        key: pr.url,
        why: `sessionhub did not read the state of the pull request ${pr.url} yet.`,
        open: true,
      });
    else if (state === 'open' || state === 'draft')
      items.push({ key: pr.url, why: `The pull request ${pr.url} is ${state}.`, open: true });
  }
  // Numbered with the finished items, so that a key does not pass to another item when one
  // of two items with one title finishes.
  return numbered(items)
    .filter((item) => item.open)
    .map(({ key, why }) => ({ key, why }));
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

/**
 * Whether a pull request that the session got after its done report ends the done state:
 * true when the owner did not clear the report and its left_out names no such URL.
 */
export function pullRequestEndsDone(session: SessionRecord, url: string): boolean {
  const done = session.done;
  // A report that the owner cleared stays as the record of the session.
  if (!done || done.clearedAt !== null || session.state === 'archived') return false;
  return (
    unexcused(
      [{ key: url, why: '' }],
      done.leftOut.flatMap((item) => item.refersTo ?? []),
    ).length > 0
  );
}

/**
 * Clears the done report of the session, and its done choice with `dropDone`, when
 * `pullRequestEndsDone` says that the pull request at `url` ends it. Returns whether it
 * cleared the report: the caller tells the app.
 */
export function endDoneForPullRequest(
  store: Store,
  sessionId: string,
  url: string,
  dropDone: (sessionId: string) => void,
): boolean {
  const session = store.getSession(sessionId);
  if (!session || !pullRequestEndsDone(session, url)) return false;
  store.updateSession(sessionId, { done: null });
  dropDone(sessionId);
  return true;
}

/** The blockers that no `refersTo` names, compared without case and outer spaces. */
export function unexcused(blockers: DoneBlocker[], refersTo: string[]): DoneBlocker[] {
  const plain = (text: string) => text.trim().toLowerCase();
  const named = new Set(refersTo.map(plain));
  return blockers.filter((blocker) => !named.has(plain(blocker.key)));
}
