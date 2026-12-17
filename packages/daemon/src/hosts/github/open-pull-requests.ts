import type { HostPullRequestRow } from '../code-host.ts';
import { GraphqlError, type GraphqlRunner } from './pull-requests.ts';

/** Open pull requests per repository and per search, as GitHub pages them. */
const FIRST = 50;

const FIELDS =
  'number url title author { login } headRefName baseRefName isDraft ' +
  'reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } } } }';

interface Node {
  number: number;
  url: string;
  title: string;
  author: { login: string } | null;
  headRefName: string;
  baseRefName: string;
  isDraft: boolean;
  reviewRequests: { nodes: Array<{ requestedReviewer: { login?: string } | null }> };
}

type Result = { viewer?: { login: string } } & Record<
  string,
  { pullRequests: { nodes: Node[] } } | null | undefined
>;

function toRow(slug: string, node: Node, reviewRequested: boolean): HostPullRequestRow {
  return {
    slug,
    number: node.number,
    url: node.url,
    title: node.title,
    // GitHub gives no author for an account that was deleted, and shows it as "ghost".
    author: node.author?.login ?? 'ghost',
    headRefName: node.headRefName,
    baseRefName: node.baseRefName,
    draft: node.isDraft,
    reviewRequested,
  };
}

/**
 * The newest open pull requests of each repository `slugs`, by slug, in one GraphQL query,
 * and the login of the viewer. A pull request is `reviewRequested` when it asks the viewer
 * by name. A repository that GitHub does not find or does not let the viewer read gives no
 * rows. Rejects when the query gives no data.
 */
export async function openPullRequests(
  graphql: GraphqlRunner,
  slugs: string[],
): Promise<{ rows: Map<string, HostPullRequestRow[]>; viewer: string | null }> {
  const rows = new Map<string, HostPullRequestRow[]>();
  if (slugs.length === 0) return { rows, viewer: null };
  const parts = slugs.map((slug, r) => {
    const [owner, name] = slug.split('/');
    return (
      `r${r}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) ` +
      `{ pullRequests(states: OPEN, first: ${FIRST}, orderBy: { field: UPDATED_AT, direction: DESC }) ` +
      `{ nodes { ${FIELDS} } } }`
    );
  });
  let data: Result;
  try {
    data = (await graphql(`query { viewer { login } ${parts.join('\n')} }`)) as Result;
  } catch (error) {
    if (!(error instanceof GraphqlError) || !error.data) throw error;
    data = error.data as Result;
  }
  const viewer = data.viewer?.login ?? null;
  const isViewer = (login: string | undefined) =>
    !!viewer && login?.toLowerCase() === viewer.toLowerCase();
  slugs.forEach((slug, r) => {
    const nodes = data[`r${r}`]?.pullRequests.nodes ?? [];
    rows.set(
      slug,
      nodes.map((node) =>
        toRow(
          slug,
          node,
          node.reviewRequests.nodes.some((request) => isViewer(request.requestedReviewer?.login)),
        ),
      ),
    );
  });
  return { rows, viewer };
}

/** The open pull requests, in any repository, that ask the viewer for a review. */
export async function reviewRequested(graphql: GraphqlRunner): Promise<HostPullRequestRow[]> {
  const data = (await graphql(
    `query { search(query: "is:open is:pr review-requested:@me", type: ISSUE, first: ${FIRST}) ` +
      `{ nodes { ... on PullRequest { repository { nameWithOwner } ${FIELDS} } } } }`,
  )) as { search: { nodes: Array<Partial<Node> & { repository?: { nameWithOwner: string } }> } };
  return data.search.nodes.flatMap((node) =>
    node.repository ? [toRow(node.repository.nameWithOwner.toLowerCase(), node as Node, true)] : [],
  );
}
