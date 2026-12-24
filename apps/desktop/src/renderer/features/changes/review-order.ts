import type { Workspace } from '@sessionhub/protocol';

/** Whether the file list has a heading for each folder: true once one of them has a pull request. */
export const hasPullRequests = (workspaces: Workspace[]) =>
  workspaces.some((workspace) => workspace.pullRequest);

function rank({ pullRequest }: Workspace): number {
  if (!pullRequest) return 1;
  return pullRequest.state === 'open' || pullRequest.state === 'draft' ? 0 : 2;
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
