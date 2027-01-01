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

/** Repositories per query that reads only their names. */
const NAMES_PER_QUERY = 100;

/** The GraphQL field of a pull request that `asksFor` reads. */
export const REVIEW_REQUESTS =
  'reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } } } }';

const FIELDS = `number url title author { login } headRefName baseRefName isDraft ${REVIEW_REQUESTS}`;

export interface ReviewRequests {
  reviewRequests: { nodes: Array<{ requestedReviewer: { login?: string } | null }> };
}

/** Whether the pull request asks the user `login` by name for a review. */
export function asksFor(login: string, pullRequest: ReviewRequests): boolean {
  return pullRequest.reviewRequests.nodes.some(
    ({ requestedReviewer }) => requestedReviewer?.login?.toLowerCase() === login.toLowerCase(),
  );
}

interface Node extends ReviewRequests {
  number: number;
  url: string;
  title: string;
  author: { login: string } | null;
  headRefName: string;
  baseRefName: string;
  isDraft: boolean;
}

type Result<Repository> = { viewer?: { login: string } } & Record<
  string,
  Repository | null | undefined
>;

type RepositoryNode = { nameWithOwner: string; pullRequests: { nodes: Node[] } };

function toRow(
  slug: string,
  node: Node,
  reviewRequested: boolean,
  isOwn = false,
): HostPullRequestRow {
  return {
    slug,
    number: node.number,
    url: node.url,
    title: node.title,
    // GitHub gives no author for an account that was deleted, and shows it as "ghost".
    author: node.author?.login ?? 'ghost',
    headRefName: node.headRefName,
    baseRefName: node.baseRefName,
    state: node.isDraft ? 'draft' : 'open',
    reviewRequested,
    ...(isOwn ? { isOwn: true } : {}),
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
    let data: Result<RepositoryNode>;
    try {
      data = await queryRepositories<RepositoryNode>(graphql, batch, PULL_REQUESTS);
    } catch (error) {
      failure = error;
      continue;
    }
    answered = true;
    viewer = data.viewer?.login ?? viewer;
    const login = viewer;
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
            login !== null && asksFor(login, node),
            login !== null && node.author?.login.toLowerCase() === login.toLowerCase(),
          ),
        ),
      });
    });
  }
  if (!answered && failure) throw failure;
  return { read, viewer };
}

/**
 * The name that GitHub gives each repository `slugs` now, by the slug that was asked for. A
 * repository that GitHub gives no data for gives no entry. Rejects when a query fails.
 */
export async function currentSlugs(
  graphql: GraphqlRunner,
  slugs: string[],
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (let start = 0; start < slugs.length; start += NAMES_PER_QUERY) {
    const batch = slugs.slice(start, start + NAMES_PER_QUERY);
    const data = await queryRepositories<{ nameWithOwner: string }>(graphql, batch, '');
    batch.forEach((asked, r) => {
      const repository = data[`r${r}`];
      if (repository) names.set(asked, repository.nameWithOwner.toLowerCase());
    });
  }
  return names;
}

const PULL_REQUESTS =
  `pullRequests(states: OPEN, first: ${PER_REPOSITORY}, orderBy: { field: UPDATED_AT, direction: DESC }) ` +
  `{ nodes { ${FIELDS} } }`;

/**
 * One query for the name and the `fields` of the repositories `slugs`. Keeps the partial data
 * of a GraphQL error.
 */
async function queryRepositories<Repository>(
  graphql: GraphqlRunner,
  slugs: string[],
  fields: string,
): Promise<Result<Repository>> {
  const parts = slugs.map((slug, r) => {
    const [owner, name] = slug.split('/');
    return (
      `r${r}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) ` +
      `{ nameWithOwner ${fields} }`
    );
  });
  try {
    return (await graphql(`query { viewer { login } ${parts.join('\n')} }`)) as Result<Repository>;
  } catch (error) {
    if (!(error instanceof GraphqlError) || !error.data) throw error;
    return error.data as Result<Repository>;
  }
}

interface SearchResult {
  search: {
    /** Null for a pull request that GitHub does not let the viewer read. */
    nodes: Array<(Partial<Node> & { repository?: { nameWithOwner: string } }) | null>;
    pageInfo?: { hasNextPage: boolean; endCursor: string | null };
  };
}

/**
 * The open pull requests, in any repository, that ask the viewer for a review: at most
 * the first 500 that the search gives. `incomplete` is the message of GitHub when it left out
 * some of them, such as those of an organization that needs a SAML sign-in.
 */
export async function reviewRequested(
  graphql: GraphqlRunner,
): Promise<{ rows: HostPullRequestRow[]; incomplete: string | null }> {
  const rows: HostPullRequestRow[] = [];
  let incomplete: string | null = null;
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    let data: SearchResult;
    try {
      data = (await graphql(
        `query { search(query: "is:open is:pr review-requested:@me", type: ISSUE, first: ${PER_PAGE}` +
          `${after ? `, after: ${JSON.stringify(after)}` : ''}) ` +
          `{ nodes { ... on PullRequest { repository { nameWithOwner } ${FIELDS} } } ` +
          `pageInfo { hasNextPage endCursor } } }`,
      )) as SearchResult;
    } catch (error) {
      const partial = error instanceof GraphqlError ? (error.data as SearchResult | null) : null;
      if (!partial?.search) throw error;
      data = partial;
      incomplete = (error as Error).message;
    }
    for (const node of data.search.nodes)
      if (node?.repository)
        rows.push(toRow(node.repository.nameWithOwner.toLowerCase(), node as Node, true));
    const next = data.search.pageInfo;
    if (!next?.hasNextPage || !next.endCursor) break;
    after = next.endCursor;
  }
  return { rows, incomplete };
}
