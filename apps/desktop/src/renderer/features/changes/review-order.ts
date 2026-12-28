import type { Workspace } from '@sessionhub/protocol';

/** Whether the file list has a heading for each folder: true once one of them has a pull request. */
export const hasPullRequests = (workspaces: Workspace[]) =>
  workspaces.some((workspace) => workspace.pullRequest);

/** Whether the pull request of a folder is merged or closed. */
export const isFinished = ({ pullRequest }: Workspace) =>
  pullRequest?.state === 'merged' || pullRequest?.state === 'closed';

/** Whether the base branch already has every changed file of a folder, or nothing changed in it. */
export const isLanded = ({ isGit, filesPending, changes }: Workspace) =>
  isGit && !filesPending && changes.every((change) => change.kind === 'landed');

/** The folders with finished work at the end, as the daemon sorts them when it reads every file. */
export function openWorkFirst(workspaces: Workspace[]): Workspace[] {
  const last = (workspace: Workspace) => Number(isFinished(workspace) || isLanded(workspace));
  return [...workspaces].sort((a, b) => last(a) - last(b));
}

function rank(workspace: Workspace): number {
  if (!workspace.pullRequest) return 1;
  return isFinished(workspace) ? 2 : 0;
}

/**
 * The folders in the order that the file list shows them: open pull requests by number, then
 * work without a pull request, then merged and closed ones. Without any pull request, the order stays.
 */
export function inReviewOrder(workspaces: Workspace[]): Workspace[] {
  if (!hasPullRequests(workspaces)) return workspaces;
  return [...workspaces].sort(
    (a, b) => rank(a) - rank(b) || (a.pullRequest?.number ?? 0) - (b.pullRequest?.number ?? 0),
  );
}

/**
 * The merged and closed pull requests that share one heading at the end of the file list. One
 * heading for a single pull request, or for the whole list, would only add a click.
 */
export function underFinishedHeading(workspaces: Workspace[]): Workspace[] {
  const finished = workspaces.filter(isFinished);
  return finished.length > 1 && finished.length < workspaces.length ? finished : [];
}
