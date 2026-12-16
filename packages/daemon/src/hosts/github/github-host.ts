import { run } from '../../git/run.ts';
import {
  pullRequestKey,
  type BranchDeletion,
  type BranchQuery,
  type CodeHost,
  type PullRequestCandidate,
  type PullRequestRead,
  type PullRequestRef,
} from '../code-host.ts';
import { findPullRequests } from './find-pull-requests.ts';
import { githubLinks } from './links.ts';
import {
  buildQuery,
  fetchRemainingPages,
  GraphqlError,
  toSnapshot,
  type GraphqlRunner,
  type QueryResult,
} from './pull-requests.ts';

/** Pull requests per GraphQL query, to stay far below GitHub's limit of nodes per query. */
const BATCH = 20;

/** GitHub may date a comment by a clock that is ahead of or behind this machine's. */
const CLOCK_SKEW = 60_000;

/** Runs a GraphQL request through the gh command line tool and its login. */
export const ghGraphql: GraphqlRunner = async (query, variables = {}) => {
  const args = ['api', 'graphql', '-f', `query=${query}`];
  for (const [key, value] of Object.entries(variables)) args.push('-f', `${key}=${value}`);
  let stdout: string;
  let failure: unknown = null;
  try {
    ({ stdout } = await run('gh', args, { maxBuffer: 32 * 1024 * 1024, timeout: 60_000 }));
  } catch (error) {
    // gh exits 1 when the answer holds errors, also when it holds data for the other parts.
    stdout = (error as { stdout?: string }).stdout ?? '';
    failure = error;
  }
  let parsed: { data?: unknown; errors?: Array<{ message: string }> };
  try {
    parsed = JSON.parse(stdout) as typeof parsed;
  } catch (error) {
    throw failure ?? error;
  }
  if (parsed.errors?.length) {
    throw new GraphqlError(parsed.errors.map((error) => error.message).join('; '), parsed.data);
  }
  if (parsed.data) return parsed.data;
  throw failure ?? new Error('gh returned no data');
};

/** GitHub, through its GraphQL API. */
export class GithubHost implements CodeHost {
  readonly id = githubLinks.id;
  readonly displayName = githubLinks.displayName;
  readonly pullRequestLink = githubLinks.pullRequestLink;
  readonly issueLink = githubLinks.issueLink;
  readonly parseUrl = githubLinks.parseUrl;
  readonly matchRemote = githubLinks.matchRemote;
  readonly matchFetchUrl = githubLinks.matchFetchUrl;
  private readonly graphql: GraphqlRunner;

  constructor(graphql: GraphqlRunner = ghGraphql) {
    this.graphql = graphql;
  }

  async fetchPullRequests(refs: PullRequestRef[]): Promise<Map<string, PullRequestRead>> {
    const reads = new Map<string, PullRequestRead>();
    for (let start = 0; start < refs.length; start += BATCH) {
      const batch = refs.slice(start, start + BATCH);
      let data: QueryResult;
      try {
        data = (await this.graphql(buildQuery(batch))) as QueryResult;
      } catch (error) {
        if (error instanceof GraphqlError && error.data) {
          data = error.data as QueryResult;
        } else {
          for (const ref of batch) reads.set(pullRequestKey(ref), error as Error);
          continue;
        }
      }
      for (const [index, ref] of batch.entries()) {
        const node = data[`pr${index}`]?.pullRequest ?? null;
        if (!node) {
          reads.set(pullRequestKey(ref), 'missing');
          continue;
        }
        try {
          await fetchRemainingPages(node, this.graphql);
          reads.set(pullRequestKey(ref), toSnapshot(node, Date.now()));
        } catch (error) {
          reads.set(pullRequestKey(ref), error as Error);
        }
      }
    }
    return reads;
  }

  findPullRequests(queries: BranchQuery[]): Promise<Map<string, PullRequestCandidate[]>> {
    return findPullRequests(this.graphql, queries);
  }

  async reply(threadId: string, body: string): Promise<string> {
    const data = (await this.graphql(
      `mutation($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { id } } }`,
      { thread: threadId, body },
    )) as { addPullRequestReviewThreadReply: { comment: { id: string } } };
    return data.addPullRequestReviewThreadReply.comment.id;
  }

  async findOwnReply(
    threadId: string,
    body: string,
    since: number,
    held: Set<string>,
  ): Promise<string | null> {
    const data = (await this.graphql(
      `query($thread: ID!) { viewer { login } node(id: $thread) { ... on PullRequestReviewThread { comments(last: 100) { nodes { id body createdAt author { login } } } } } }`,
      { thread: threadId },
    )) as {
      viewer: { login: string };
      node: {
        comments: {
          nodes: Array<{
            id: string;
            body: string;
            createdAt: string;
            author: { login: string } | null;
          }>;
        };
      } | null;
    };
    const match = data.node?.comments.nodes.findLast(
      (comment) =>
        !held.has(comment.id) &&
        comment.body === body &&
        comment.author?.login === data.viewer.login &&
        Date.parse(comment.createdAt) >= since - CLOCK_SKEW,
    );
    return match?.id ?? null;
  }

  async setResolved(threadId: string, resolved: boolean): Promise<void> {
    const mutation = resolved ? 'resolveReviewThread' : 'unresolveReviewThread';
    await this.graphql(
      `mutation($thread: ID!) { ${mutation}(input: { threadId: $thread }) { thread { id } } }`,
      { thread: threadId },
    );
  }

  /** Deletes through the API, which runs no program of the repository's configuration, as a `git push` would. */
  async deleteBranch(slug: string, branch: string, expectedOid: string): Promise<BranchDeletion> {
    const [owner, name] = slug.split('/');
    const data = (await this.graphql(
      `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ref(qualifiedName: ${JSON.stringify(`refs/heads/${branch}`)}) { id target { oid } } } }`,
    )) as { repository: { ref: { id: string; target: { oid: string } } | null } | null };
    const remote = data.repository?.ref;
    if (!remote) return 'missing';
    if (remote.target.oid !== expectedOid) return 'moved';
    await this.graphql(
      `mutation { deleteRef(input: { refId: ${JSON.stringify(remote.id)} }) { clientMutationId } }`,
    );
    return 'deleted';
  }
}
