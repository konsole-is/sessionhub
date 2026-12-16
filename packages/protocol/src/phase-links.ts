import type { PhaseItem, PhaseLink } from './model.ts';

/**
 * The links of a phase or a step. A report from before links has only `pullRequest`, which
 * reads as one pull request link.
 */
export function phaseLinks(step: Pick<PhaseItem, 'links' | 'pullRequest'>): PhaseLink[] {
  if (step.links) return step.links;
  if (!step.pullRequest) return [];
  const number = Number(step.pullRequest.match(/\/pull\/(\d+)/)?.[1] ?? 0);
  return [{ kind: 'pr', url: step.pullRequest, number }];
}

/** The URL of the first pull request among `links`, for an app of an earlier release. */
export function firstPullRequest(links: PhaseLink[]): string | undefined {
  for (const link of links) if (link.kind === 'pr') return link.url;
  return undefined;
}
