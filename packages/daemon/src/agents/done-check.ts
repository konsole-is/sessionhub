import { existsSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import { gitEntries, uncommittedFilesOrFail } from '../git/git.ts';
import type { SessionRecord, Store } from '../store/store.ts';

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
 * done; each git folder of its own, and each initialized submodule that the index of such a
 * folder tracks, with uncommitted files or with a git status that sessionhub could not read;
 * each folder in the list `missing`; and each of its pull requests that is open, a draft, or
 * of a state that sessionhub did not read yet. `gitRoots` gives the git folders of the
 * session, without those of its children, and the list `missing` gives the folders of the
 * session that do not exist.
 */
export async function findDoneBlockers(
  store: Store,
  session: SessionRecord,
  gitRoots: string[],
  missing: string[] = [],
): Promise<DoneBlocker[]> {
  const found = await Promise.all(gitRoots.map((root) => submodules(root)));
  // A submodule can also be a folder of the session: each folder is checked once.
  const folders = [...new Set([...gitRoots, ...found.flatMap((paths) => paths ?? [])])];
  const unreadable = new Set(gitRoots.filter((_, index) => found[index] === null));
  const results = await Promise.all(
    folders.map((root) =>
      uncommittedFilesOrFail(root, GIT_TIMEOUT_MS).catch((): string[] | null => null),
    ),
  );
  const items: (DoneBlocker & { open: boolean })[] = missing.map((dir) => ({
    key: dir,
    why: `The folder ${dir} of the session does not exist anymore.`,
    open: true,
  }));
  folders.forEach((root, index) => {
    const files = results[index];
    if (files === null || files === undefined || unreadable.has(root))
      items.push({
        key: root,
        why: `sessionhub could not read the git status of ${root}.`,
        open: true,
      });
    else if (files.length > 0)
      items.push({
        key: root,
        why: `${root} has ${files.length === 1 ? '1 uncommitted file' : `${files.length} uncommitted files`}.`,
        open: true,
      });
  });
  // Read after git, with no await between here and the caller's decision, so that a status
  // report that came while git ran counts.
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
  for (const pr of store.trackedPullRequests()) {
    if (pr.sessionId !== session.id) continue;
    if (!pr.pr)
      items.push({
        key: pr.url,
        why: `sessionhub did not read the state of the pull request ${pr.url} yet.`,
        open: true,
      });
    else if (pr.pr.state === 'open' || pr.pr.state === 'draft')
      items.push({ key: pr.url, why: `The pull request ${pr.url} is ${pr.pr.state}.`, open: true });
  }
  // Numbered with the finished items, so that a key does not pass to another item when one
  // of two items with one title finishes.
  return numbered(items)
    .filter((item) => item.open)
    .map(({ key, why }) => ({ key, why }));
}

/**
 * The initialized submodules that the index of the repository at `root` tracks, as folders
 * inside it, or null when git cannot read the index.
 */
async function submodules(root: string): Promise<string[] | null> {
  if (!existsSync(join(root, '.gitmodules'))) return [];
  const entries = await gitEntries(root, ['ls-files', '--stage', '-z']);
  if (entries === null) return null;
  const inside = (path: string) => {
    const rel = relative(realpathSync(root), path);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  };
  return entries
    .filter((entry) => entry.startsWith('160000 '))
    .map((entry) => join(root, entry.slice(entry.indexOf('\t') + 1)))
    .filter((path) => existsSync(join(path, '.git')))
    .map((path) => realpathSync(path))
    .filter(inside);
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

/** The blockers that no `refersTo` names, compared without case and outer spaces. */
export function unexcused(blockers: DoneBlocker[], refersTo: string[]): DoneBlocker[] {
  const plain = (text: string) => text.trim().toLowerCase();
  const named = new Set(refersTo.map(plain));
  return blockers.filter((blocker) => !named.has(plain(blocker.key)));
}
