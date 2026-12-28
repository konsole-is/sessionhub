import type { Workspace } from '@sessionhub/protocol';

const hasPullRequests = (workspaces: Workspace[]) =>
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
  if (!workspace.pullRequest) return workspace.containedIn ? 2 : 1;
  return isFinished(workspace) ? 3 : 0;
}

/**
 * The folders in the order that the file list shows them: open pull requests by number, then
 * work without a pull request, then branches that another folder contains, then merged and closed
 * ones. Without headings, the order stays.
 */
export function inReviewOrder(workspaces: Workspace[]): Workspace[] {
  if (!hasHeadings(workspaces)) return workspaces;
  return [...workspaces].sort(
    (a, b) => rank(a) - rank(b) || (a.pullRequest?.number ?? 0) - (b.pullRequest?.number ?? 0),
  );
}

/**
 * The folders that share a folded heading at the end of the file list. One heading for a single
 * folder, or for the whole list, would only add a click.
 */
function underHeading(workspaces: Workspace[], belongs: (workspace: Workspace) => boolean) {
  const group = workspaces.filter(belongs);
  return group.length > 1 && group.length < workspaces.length ? group : [];
}

/** The merged and closed pull requests that share one heading. */
export const underFinishedHeading = (workspaces: Workspace[]) =>
  underHeading(workspaces, isFinished);

/** The folders under one heading because another folder shows their commits too. */
export const underContainedHeading = (workspaces: Workspace[]) =>
  underHeading(workspaces, ({ containedIn }) => !!containedIn);

/** The folders whose files load only when the owner opens the heading over them. */
export const underClosedHeadings = (workspaces: Workspace[]) => [
  ...underContainedHeading(workspaces),
  ...underFinishedHeading(workspaces),
];

/**
 * Whether the file list has a heading for each folder: true once one of them has a pull request, or
 * several are in other branches.
 */
export const hasHeadings = (workspaces: Workspace[]) =>
  hasPullRequests(workspaces) || underContainedHeading(workspaces).length > 0;
