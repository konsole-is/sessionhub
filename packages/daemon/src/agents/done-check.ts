import { uncommittedFiles } from '../git/git.ts';
import type { SessionRecord, Store } from '../store/store.ts';

/** Open work that keeps a session from saying with end_turn that its work is done. */
export interface DoneBlocker {
  /** The text that a left_out item gives as refers_to to account for this work. */
  key: string;
  /** What is open, in one sentence. */
  why: string;
}

/**
 * The open work of a session: each phase and step of its last status report that is not
 * done, each git folder of its own with uncommitted files, and each of its pull requests
 * that is open or a draft. A pull request whose state sessionhub did not read yet does not
 * count. `gitRoots` gives the git folders of the session, without those of its children.
 */
export async function findDoneBlockers(
  store: Store,
  session: SessionRecord,
  gitRoots: string[],
): Promise<DoneBlocker[]> {
  const blockers: DoneBlocker[] = [];
  for (const phase of store.getStatus(session.id)?.phases ?? []) {
    if (phase.state !== 'done')
      blockers.push({ key: phase.title, why: `The phase "${phase.title}" is ${phase.state}.` });
    for (const step of phase.items ?? [])
      if (step.state !== 'done')
        blockers.push({
          key: step.title,
          why: `The step "${step.title}" of the phase "${phase.title}" is ${step.state}.`,
        });
  }
  for (const root of gitRoots) {
    const files = await uncommittedFiles(root);
    if (files.length > 0)
      blockers.push({
        key: root,
        why: `${root} has ${files.length === 1 ? '1 uncommitted file' : `${files.length} uncommitted files`}.`,
      });
  }
  for (const pr of store.trackedPullRequests())
    if (pr.sessionId === session.id && (pr.pr?.state === 'open' || pr.pr?.state === 'draft'))
      blockers.push({ key: pr.url, why: `The pull request ${pr.url} is ${pr.pr.state}.` });
  return blockers;
}

/** The blockers that no `refersTo` names, compared without case and outer spaces. */
export function unexcused(blockers: DoneBlocker[], refersTo: string[]): DoneBlocker[] {
  const plain = (text: string) => text.trim().toLowerCase();
  const named = new Set(refersTo.map(plain));
  return blockers.filter((blocker) => !named.has(plain(blocker.key)));
}
