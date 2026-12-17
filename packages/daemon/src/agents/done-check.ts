import { uncommittedFilesOrFail } from '../git/git.ts';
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
 * done, each git folder of its own with uncommitted files or whose status git cannot read,
 * and each of its pull requests that is open, a draft, or of a state that sessionhub did not
 * read yet. `gitRoots` gives the git folders of the session, without those of its children.
 */
export async function findDoneBlockers(
  store: Store,
  session: SessionRecord,
  gitRoots: string[],
): Promise<DoneBlocker[]> {
  const blockers: DoneBlocker[] = [];
  const results = await Promise.all(
    gitRoots.map((root) =>
      uncommittedFilesOrFail(root, GIT_TIMEOUT_MS).catch((): string[] | null => null),
    ),
  );
  gitRoots.forEach((root, index) => {
    const files = results[index];
    if (files === null || files === undefined)
      blockers.push({ key: root, why: `sessionhub could not read the git status of ${root}.` });
    else if (files.length > 0)
      blockers.push({
        key: root,
        why: `${root} has ${files.length === 1 ? '1 uncommitted file' : `${files.length} uncommitted files`}.`,
      });
  });
  // Read after git, with no await between here and the caller's decision, so that a status
  // report that came while git ran counts.
  for (const phase of store.getStatus(session.id)?.phases ?? []) {
    const phaseKey = phase.title.trim() || UNTITLED;
    if (phase.state !== 'done')
      blockers.push({ key: phaseKey, why: `The phase "${phase.title}" is ${phase.state}.` });
    for (const step of phase.items ?? [])
      if (step.state !== 'done')
        blockers.push({
          key: `${phaseKey} / ${step.title.trim() || UNTITLED}`,
          why: `The step "${step.title}" of the phase "${phase.title}" is ${step.state}.`,
        });
  }
  for (const pr of store.trackedPullRequests()) {
    if (pr.sessionId !== session.id) continue;
    if (!pr.pr)
      blockers.push({
        key: pr.url,
        why: `sessionhub did not read the state of the pull request ${pr.url} yet.`,
      });
    else if (pr.pr.state === 'open' || pr.pr.state === 'draft')
      blockers.push({ key: pr.url, why: `The pull request ${pr.url} is ${pr.pr.state}.` });
  }
  return numbered(blockers);
}

/**
 * Gives the second and later blockers of one key the first free suffix " (2)", " (3)" and
 * so on, so that each key names one blocker. Keys compare without case and outer spaces.
 */
function numbered(blockers: DoneBlocker[]): DoneBlocker[] {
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
