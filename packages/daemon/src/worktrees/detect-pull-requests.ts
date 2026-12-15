import type { PullRequestStatus } from '@sessionhub/protocol';
import type { GraphqlRunner } from '../github/pull-requests.ts';

/** A pull request whose head branch has the name that was asked for. */
export interface PullRequestCandidate {
  url: string;
  number: number;
  state: PullRequestStatus['state'];
  headRefOid: string;
  /** The owner of the repository that holds the head branch, lower case. */
  headOwner: string | null;
}

/** A branch to look for, in the GitHub repository `slug` ("owner/repo", lower case). */
export interface BranchQuery {
  slug: string;
  branch: string;
}

interface Node {
  url: string;
  number: number;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  headRefOid: string;
  headRepositoryOwner: { login: string } | null;
}

type Result = Record<string, Record<string, { nodes: Node[] } | null> | null>;

export const queryKey = (query: BranchQuery) => `${query.slug}\0${query.branch}`;

/**
 * The pull requests whose head branch is each queried branch, newest first, by
 * `queryKey`. One GraphQL query for all of them. A repository that GitHub does not find
 * gives no candidates. Rejects when the query fails.
 */
export async function findPullRequests(
  graphql: GraphqlRunner,
  queries: BranchQuery[],
): Promise<Map<string, PullRequestCandidate[]>> {
  const found = new Map<string, PullRequestCandidate[]>();
  const bySlug = Map.groupBy(queries, (query) => query.slug);
  const slugs = [...bySlug.keys()];
  if (slugs.length === 0) return found;
  const parts = slugs.map((slug, r) => {
    const [owner, name] = slug.split('/');
    const branches = bySlug
      .get(slug)!
      .map(
        (query, b) =>
          `b${b}: pullRequests(headRefName: ${JSON.stringify(query.branch)}, first: 10, ` +
          `states: [OPEN, CLOSED, MERGED], orderBy: { field: CREATED_AT, direction: DESC }) ` +
          `{ nodes { url number state isDraft headRefOid headRepositoryOwner { login } } }`,
      );
    return `r${r}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${branches.join(' ')} }`;
  });
  const data = (await graphql(`query { ${parts.join('\n')} }`)) as Result;
  slugs.forEach((slug, r) => {
    bySlug.get(slug)!.forEach((query, b) => {
      const nodes = data[`r${r}`]?.[`b${b}`]?.nodes ?? [];
      found.set(
        queryKey(query),
        nodes.map((node) => ({
          url: node.url,
          number: node.number,
          state:
            node.state === 'MERGED'
              ? 'merged'
              : node.state === 'CLOSED'
                ? 'closed'
                : node.isDraft
                  ? 'draft'
                  : 'open',
          headRefOid: node.headRefOid,
          headOwner: node.headRepositoryOwner?.login.toLowerCase() ?? null,
        })),
      );
    });
  });
  return found;
}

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
