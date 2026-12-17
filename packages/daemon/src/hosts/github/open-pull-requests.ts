import type { HostPullRequestRow, HostRepositoryPullRequests } from '../code-host.ts';
import { GraphqlError, type GraphqlRunner } from './pull-requests.ts';

/** Open pull requests per repository. GitHub gives at most 100 per page. */
const PER_REPOSITORY = 100;

/** Pull requests per page of the search. */
const PER_PAGE = 50;

/** Pages of the search that one read asks for at most. */
const MAX_PAGES = 10;

/**
 * Repositories per query. GitHub refuses a query that can give more than 500,000 nodes, and
 * each repository can give 100 pull requests with 20 review requests each.
 */
const REPOSITORIES_PER_QUERY = 25;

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
  { nameWithOwner: string; pullRequests: { nodes: Node[] } } | null | undefined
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
 * The newest open pull requests of each repository `slugs`, by the slug that was asked
 * for, with the name that GitHub gives the repository, and the login of the viewer. A pull
 * request is `reviewRequested` when it asks the viewer by name. A repository that GitHub
 * gives no data for, or whose query failed, gives no entry. Rejects only when every query
 * fails.
 */
export async function openPullRequests(
  graphql: GraphqlRunner,
  slugs: string[],
): Promise<{ read: Map<string, HostRepositoryPullRequests>; viewer: string | null }> {
  const read = new Map<string, HostRepositoryPullRequests>();
  let viewer: string | null = null;
  let failure: unknown = null;
  let answered = false;
  for (let start = 0; start < slugs.length; start += REPOSITORIES_PER_QUERY) {
    const batch = slugs.slice(start, start + REPOSITORIES_PER_QUERY);
    let data: Result;
    try {
      data = await queryRepositories(graphql, batch);
    } catch (error) {
      failure = error;
      continue;
    }
    answered = true;
    viewer = data.viewer?.login ?? viewer;
    const isViewer = (login: string | undefined) =>
      !!viewer && login?.toLowerCase() === viewer.toLowerCase();
    batch.forEach((asked, r) => {
      const repository = data[`r${r}`];
      if (!repository) return;
      const slug = repository.nameWithOwner.toLowerCase();
      read.set(asked, {
        slug,
        pullRequests: repository.pullRequests.nodes.map((node) =>
          toRow(
            slug,
            node,
            node.reviewRequests.nodes.some((request) => isViewer(request.requestedReviewer?.login)),
          ),
        ),
      });
    });
  }
  if (!answered && failure) throw failure;
  return { read, viewer };
}

/** One query for the repositories `slugs`. Keeps the partial data of a GraphQL error. */
async function queryRepositories(graphql: GraphqlRunner, slugs: string[]): Promise<Result> {
  const parts = slugs.map((slug, r) => {
    const [owner, name] = slug.split('/');
    return (
      `r${r}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) ` +
      `{ nameWithOwner pullRequests(states: OPEN, first: ${PER_REPOSITORY}, orderBy: { field: UPDATED_AT, direction: DESC }) ` +
      `{ nodes { ${FIELDS} } } }`
    );
  });
  try {
    return (await graphql(`query { viewer { login } ${parts.join('\n')} }`)) as Result;
  } catch (error) {
    if (!(error instanceof GraphqlError) || !error.data) throw error;
    return error.data as Result;
  }
}

/**
 * The open pull requests, in any repository, that ask the viewer for a review: at most
 * the first 500 that the search gives.
 */
export async function reviewRequested(graphql: GraphqlRunner): Promise<HostPullRequestRow[]> {
  const rows: HostPullRequestRow[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = (await graphql(
      `query { search(query: "is:open is:pr review-requested:@me", type: ISSUE, first: ${PER_PAGE}` +
        `${after ? `, after: ${JSON.stringify(after)}` : ''}) ` +
        `{ nodes { ... on PullRequest { repository { nameWithOwner } ${FIELDS} } } ` +
        `pageInfo { hasNextPage endCursor } } }`,
    )) as {
      search: {
        nodes: Array<Partial<Node> & { repository?: { nameWithOwner: string } }>;
        pageInfo?: { hasNextPage: boolean; endCursor: string | null };
      };
    };
    for (const node of data.search.nodes)
      if (node.repository)
        rows.push(toRow(node.repository.nameWithOwner.toLowerCase(), node as Node, true));
    const next = data.search.pageInfo;
    if (!next?.hasNextPage || !next.endCursor) break;
    after = next.endCursor;
  }
  return rows;
}
