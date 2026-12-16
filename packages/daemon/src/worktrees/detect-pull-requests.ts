import type { PullRequestCandidate } from '../hosts/code-host.ts';

/**
 * The pull request of a branch among `candidates` (newest first): one whose head branch
 * is in the repository of `owner`, when it is known, and whose head commit is in the
 * branch's history (`inHistory`). An open or draft one wins over a newer closed or
 * merged one. Null when none matches.
 */
export async function pickPullRequest(
  candidates: PullRequestCandidate[],
  owner: string | null,
  inHistory: (commit: string) => Promise<boolean>,
): Promise<PullRequestCandidate | null> {
  const matching: PullRequestCandidate[] = [];
  for (const candidate of candidates) {
    if (owner && candidate.headOwner && candidate.headOwner !== owner.toLowerCase()) continue;
    if (await inHistory(candidate.headRefOid)) matching.push(candidate);
  }
  return (
    matching.find((candidate) => candidate.state === 'open' || candidate.state === 'draft') ??
    matching[0] ??
    null
  );
}
