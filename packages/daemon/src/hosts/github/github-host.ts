import { run } from '../../processes/command.ts';
import { stripAnsi } from '../../pty/scrollback.ts';
import {
  CommentRefusedError,
  HostUnavailableError,
  itemKey,
  RateLimitError,
  type BranchDeletion,
  type BranchQuery,
  type CodeHost,
  type HostPullRequestRow,
  type HostRepositoryPullRequests,
  type ItemRead,
  type ItemRef,
  type PullRequestCandidate,
  type PullRequestForReview,
  type PullRequestRef,
  type PullRequestHead,
  type SubmitReviewInput,
  CLOCK_SKEW,
  DescriptionChangedError,
  slugOf,
} from '../code-host.ts';
import { findPullRequests } from './find-pull-requests.ts';
import { toIssueSnapshot, type IssueNode } from './issues.ts';
import {
  asksFor,
  currentSlugs,
  openPullRequests,
  REVIEW_REQUESTS,
  reviewRequested,
  type ReviewRequests,
} from './open-pull-requests.ts';
import { githubLinks } from './links.ts';
import { pullRequestStates } from './pull-request-states.ts';
import { discardPending, submitReview } from './submit-review.ts';
import {
  itemsQuery,
  fetchOlderPages,
  fetchRemainingPages,
  GraphqlError,
  stateOf,
  toSnapshot,
  type GraphqlRunner,
  type PullRequestNode,
  type QueryResult,
} from './pull-requests.ts';

/** Pull requests per GraphQL query, to stay far below GitHub's limit of nodes per query. */
const BATCH = 20;

const MINUTE = 60_000;

/**
 * Why gh cannot reach GitHub at all, from the error and the error output of a run of gh,
 * or null when the failure belongs to the request.
 */
export function unavailableReason(error: unknown, stderr: string): string | null {
  if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT')
    return 'sessionhub reads GitHub with the gh command line tool, which is not installed. Install gh, then run: gh auth login';
  if (/gh auth login|not logged in|HTTP 401|Bad credentials/i.test(stderr))
    return 'gh is not logged in to GitHub. Run: gh auth login';
  return null;
}

/**
 * When GitHub takes GraphQL requests again, from `gh api rate_limit`. A limit that still
 * has requests left is a secondary limit, which GitHub lifts after a short wait.
 */
export async function rateLimitReset(): Promise<number> {
  try {
    const { stdout } = await run('gh', ['api', 'rate_limit'], { timeout: 30_000 });
    const graphql = (
      JSON.parse(stdout) as { resources?: { graphql?: { remaining: number; reset: number } } }
    ).resources?.graphql;
    if (graphql && graphql.remaining === 0) return graphql.reset * 1000;
    return Date.now() + 2 * MINUTE;
  } catch {
    return Date.now() + 15 * MINUTE;
  }
}

/** The error of a gh request. Node.js puts the command line, and so the full query, in its message. */
function withoutCommandLine(error: unknown, stderr: string): unknown {
  const { message, code, signal } = error as Error & { code?: number; signal?: string };
  if (!message.startsWith('Command failed')) return error;
  const end = signal ? `ended with ${signal}` : `failed with exit code ${code}`;
  return new Error(stripAnsi(stderr).trim() || `gh ${end}`);
}

/**
 * Runs a GraphQL request through the gh command line tool and its login. Rejects with
 * `HostUnavailableError` when gh is missing or not logged in, and with `RateLimitError`
 * when GitHub limits the request rate.
 */
export const ghGraphql: GraphqlRunner = async (query, variables = {}) => {
  const args = ['api', 'graphql', '-f', `query=${query}`];
  for (const [key, value] of Object.entries(variables)) args.push('-f', `${key}=${value}`);
  let stdout: string;
  let stderr = '';
  let failure: unknown = null;
  try {
    ({ stdout } = await run('gh', args, { maxBuffer: 32 * 1024 * 1024, timeout: 60_000 }));
  } catch (error) {
    // gh exits 1 when the answer holds errors, also when it holds data for the other parts.
    stdout = (error as { stdout?: string }).stdout ?? '';
    stderr = (error as { stderr?: string }).stderr ?? '';
    failure = withoutCommandLine(error, stderr);
    const reason = unavailableReason(error, stderr);
    if (reason) throw new HostUnavailableError(reason);
  }
  let parsed: {
    data?: unknown;
    errors?: Array<{ message: string; type?: string }>;
    message?: string;
  };
  try {
    parsed = JSON.parse(stdout) as typeof parsed;
  } catch (error) {
    if (/rate limit/i.test(stderr)) throw new RateLimitError(stderr.trim(), await rateLimitReset());
    throw failure ?? error;
  }
  const limited =
    parsed.errors?.some((error) => error.type === 'RATE_LIMITED') ||
    (!parsed.data && /rate limit/i.test(`${parsed.message ?? ''} ${stderr}`));
  if (limited) {
    const message = parsed.errors?.[0]?.message ?? parsed.message ?? stderr.trim();
    throw new RateLimitError(message, await rateLimitReset());
  }
  if (parsed.errors?.length) {
    throw new GraphqlError(
      parsed.errors.map((error) => error.message).join('; '),
      parsed.data,
      parsed.errors.flatMap((error) => (error.type ? [error.type] : [])),
    );
  }
  if (parsed.data) return parsed.data;
  throw failure ?? new Error('gh returned no data');
};

function commentFailure(error: unknown): never {
  if (
    error instanceof GraphqlError &&
    error.types.length &&
    error.types.every((type) =>
      ['FORBIDDEN', 'NOT_FOUND', 'UNAUTHORIZED', 'UNPROCESSABLE'].includes(type),
    ) &&
    (error.data == null ||
      (typeof error.data === 'object' &&
        Object.values(error.data).every((value) => value === null)))
  )
    throw new CommentRefusedError(error.message, { cause: error });
  throw error;
}

/** GitHub, through its GraphQL API. */
export class GithubHost implements CodeHost {
  readonly id = githubLinks.id;
  readonly displayName = githubLinks.displayName;
  readonly pullRequestLink = githubLinks.pullRequestLink;
  readonly issueLink = githubLinks.issueLink;
  readonly parseUrl = githubLinks.parseUrl;
  readonly parseItemUrl = githubLinks.parseItemUrl;
  readonly matchRemote = githubLinks.matchRemote;
  readonly matchFetchUrl = githubLinks.matchFetchUrl;
  private readonly graphql: GraphqlRunner;

  constructor(graphql: GraphqlRunner = ghGraphql) {
    this.graphql = graphql;
  }

  async fetchItems(refs: ItemRef[], older = false): Promise<Map<string, ItemRead>> {
    const reads = new Map<string, ItemRead>();
    for (let start = 0; start < refs.length; start += BATCH) {
      const batch = refs.slice(start, start + BATCH);
      let data: QueryResult;
      try {
        // The login of an earlier read; the first read has none and gives it.
        const { query, variables } = itemsQuery(batch, this.login);
        data = (await (variables
          ? this.graphql(query, variables)
          : this.graphql(query))) as QueryResult;
      } catch (error) {
        if (error instanceof GraphqlError && error.data) {
          data = error.data as QueryResult;
        } else if (error instanceof HostUnavailableError || error instanceof RateLimitError) {
          if (reads.size === 0) throw error;
          // The later items fail with the same error, so that the poll sees it next to the
          // items that it did read, and asks the host nothing more.
          for (const ref of refs.slice(start)) reads.set(itemKey(ref), error);
          break;
        } else {
          for (const ref of batch) reads.set(itemKey(ref), error as Error);
          continue;
        }
      }
      if (data.viewer?.login) this.login = data.viewer.login;
      for (const [index, ref] of batch.entries()) {
        const entry = data[`pr${index}`];
        const node = entry?.pullRequest ?? entry?.issue ?? entry?.item ?? null;
        if (!node) {
          reads.set(itemKey(ref), 'missing');
          continue;
        }
        try {
          if (entry?.issue || node.__typename === 'Issue') {
            reads.set(itemKey(ref), toIssueSnapshot(node as IssueNode));
          } else {
            const pr = node as PullRequestNode;
            await fetchRemainingPages(pr, this.graphql);
            if (older) await fetchOlderPages(pr, this.graphql);
            reads.set(itemKey(ref), toSnapshot(pr, Date.now(), ref));
          }
        } catch (error) {
          reads.set(itemKey(ref), error as Error);
        }
      }
    }
    return reads;
  }

  /** The login that the last read gave. */
  private login: string | null = null;

  viewer(): string | null {
    return this.login;
  }

  pullRequestStates(refs: PullRequestRef[]): Promise<Map<string, PullRequestHead>> {
    return pullRequestStates(this.graphql, refs);
  }

  findPullRequests(queries: BranchQuery[]): Promise<Map<string, PullRequestCandidate[]>> {
    return findPullRequests(this.graphql, queries);
  }

  async reply(threadId: string, body: string): Promise<string> {
    const data = (await this.graphql(
      `mutation($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { id } } }`,
      { thread: threadId, body },
    ).catch(commentFailure)) as { addPullRequestReviewThreadReply: { comment: { id: string } } };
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
    )) as { viewer: { login: string }; node: { comments: { nodes: OwnComment[] } } | null };
    return newestOwn(data.node?.comments.nodes ?? [], data.viewer.login, body, since, held);
  }

  async findOwnComment(
    ref: ItemRef,
    body: string,
    since: number,
    held: Set<string>,
  ): Promise<string | null> {
    const data = (await this.graphql(
      `query { viewer { login } repository(owner: ${JSON.stringify(ref.owner)}, name: ${JSON.stringify(ref.repo)}) { pullRequest(number: ${ref.number}) { comments(last: 100) { nodes { id body createdAt author { login } } } } } }`,
    )) as {
      viewer: { login: string };
      repository: { pullRequest: { comments: { nodes: OwnComment[] } } | null } | null;
    };
    const comments = data.repository?.pullRequest?.comments.nodes ?? [];
    return newestOwn(comments, data.viewer.login, body, since, held);
  }

  async hasPendingReview(ref: ItemRef): Promise<boolean> {
    // GitHub shows a pending review only to its author.
    const data = (await this.graphql(
      `query { repository(owner: ${JSON.stringify(ref.owner)}, name: ${JSON.stringify(ref.repo)}) { pullRequest(number: ${ref.number}) { reviews(first: 1, states: [PENDING]) { totalCount } } } }`,
    )) as { repository: { pullRequest: { reviews: { totalCount: number } } | null } | null };
    return (data.repository?.pullRequest?.reviews.totalCount ?? 0) > 0;
  }

  async hasCommit(ref: ItemRef, commit: string): Promise<boolean> {
    const data = (await this.graphql(
      `query { repository(owner: ${JSON.stringify(ref.owner)}, name: ${JSON.stringify(ref.repo)}) { object(oid: ${JSON.stringify(commit)}) { oid } } }`,
    )) as { repository: { object: { oid: string } | null } | null };
    if (!data.repository) throw new Error(`GitHub does not show ${ref.owner}/${ref.repo}`);
    return data.repository.object !== null;
  }

  async setResolved(threadId: string, resolved: boolean): Promise<void> {
    const mutation = resolved ? 'resolveReviewThread' : 'unresolveReviewThread';
    await this.graphql(
      `mutation($thread: ID!) { ${mutation}(input: { threadId: $thread }) { thread { id } } }`,
      { thread: threadId },
    );
  }

  /** The node id, kind and description of the pull request or issue `ref`. */
  private async itemNode(ref: ItemRef): Promise<{ __typename: string; id: string; body: string }> {
    const data = (await this.graphql(
      `query { repository(owner: ${JSON.stringify(ref.owner)}, name: ${JSON.stringify(ref.repo)}) { issueOrPullRequest(number: ${ref.number}) { __typename ... on PullRequest { id body } ... on Issue { id body } } } }`,
    )) as {
      repository: {
        issueOrPullRequest: { __typename: string; id: string; body: string } | null;
      } | null;
    };
    const item = data.repository?.issueOrPullRequest;
    if (!item) throw new Error(`${this.displayName} has no ${slugOf(ref)}#${ref.number}.`);
    return item;
  }

  async addComment(ref: ItemRef, body: string, beforeSubmit?: () => void): Promise<string> {
    const item = await this.itemNode(ref);
    beforeSubmit?.();
    const data = (await this.graphql(
      `mutation($subject: ID!, $body: String!) { addComment(input: { subjectId: $subject, body: $body }) { commentEdge { node { id } } } }`,
      { subject: item.id, body },
    ).catch(commentFailure)) as { addComment: { commentEdge: { node: { id: string } } } };
    return data.addComment.commentEdge.node.id;
  }

  async updateDescription(ref: ItemRef, body: string, expectedBody: string): Promise<void> {
    const item = await this.itemNode(ref);
    if (item.body !== expectedBody) throw new DescriptionChangedError(this.displayName);
    const update = item.__typename === 'PullRequest' ? 'updatePullRequest' : 'updateIssue';
    const field = item.__typename === 'PullRequest' ? 'pullRequestId' : 'id';
    await this.graphql(
      `mutation($id: ID!, $body: String!) { ${update}(input: { ${field}: $id, body: $body }) { clientMutationId } }`,
      { id: item.id, body },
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

  async pullRequestForReview(slug: string, number: number): Promise<PullRequestForReview | null> {
    const [owner, name] = slug.split('/');
    if (!Number.isSafeInteger(number) || number <= 0) return null;
    const answer = await this.graphql(
      `query { viewer { login } repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${number}) { url title state isDraft baseRefName baseRefOid headRefName headRefOid viewerDidAuthor author { login } ${REVIEW_REQUESTS} } } }`,
    ).catch((error: unknown) => {
      // GitHub answers a missing repository or pull request with a NOT_FOUND error.
      if (
        error instanceof GraphqlError &&
        error.types.length > 0 &&
        error.types.every((type) => type === 'NOT_FOUND')
      )
        return null;
      throw error;
    });
    const data = answer as {
      viewer: { login: string };
      repository: {
        pullRequest:
          | (ReviewRequests & {
              url: string;
              title: string;
              state: 'OPEN' | 'CLOSED' | 'MERGED';
              isDraft: boolean;
              baseRefName: string;
              baseRefOid: string;
              headRefName: string;
              headRefOid: string;
              viewerDidAuthor: boolean;
              author: { login: string } | null;
            })
          | null;
      } | null;
    } | null;
    if (data?.viewer?.login) this.login = data.viewer.login;
    const pr = data?.repository?.pullRequest;
    if (!pr) return null;
    return {
      url: pr.url,
      title: pr.title,
      // GitHub gives no author for a deleted account.
      author: pr.author?.login ?? 'ghost',
      baseRefName: pr.baseRefName,
      baseRefOid: pr.baseRefOid,
      headRefName: pr.headRefName,
      headRefOid: pr.headRefOid,
      state: stateOf(pr),
      viewerIsAuthor: pr.viewerDidAuthor,
      reviewRequested: asksFor(data.viewer.login, pr),
    };
  }

  /** The Actions job log as plain text, without terminal formatting. */
  async checkLog(slug: string, logId: string): Promise<string> {
    const args = ['api', `repos/${slug}/actions/jobs/${logId}/logs`];
    const options = { maxBuffer: 64 * 1024 * 1024, timeout: 120_000 };
    const flag = '--allow-escape-sequences';
    const { stdout } = await run('gh', [...args, flag], options).catch((error: unknown) => {
      // Older versions of gh accept formatted output but reject the flag.
      const stderr = (error as { stderr?: string }).stderr;
      if (!stderr?.startsWith(`unknown flag: ${flag}`)) throw error;
      return run('gh', args, options);
    });
    // An unfinished escape can leave stray controls or swallow errors on later lines.
    return stdout
      .replaceAll(/[\p{Cc}--[\t\r\n]][^\r\n]*/gv, stripAnsi)
      .replaceAll(/[\p{Cc}--[\t\r\n]]/gv, '');
  }

  async openPullRequests(slugs: string[]): Promise<Map<string, HostRepositoryPullRequests>> {
    const { read, viewer } = await openPullRequests(this.graphql, slugs);
    if (viewer) this.login = viewer;
    return read;
  }

  currentSlugs(slugs: string[]): Promise<Map<string, string>> {
    return currentSlugs(this.graphql, slugs);
  }

  reviewRequested(): Promise<{ rows: HostPullRequestRow[]; incomplete: string | null }> {
    return reviewRequested(this.graphql);
  }

  discardPending(
    slug: string,
    number: number,
    isOurs: (texts: string[]) => boolean,
  ): Promise<boolean> {
    return discardPending(this.graphql, slug, number, isOurs);
  }

  submitReview(input: SubmitReviewInput): Promise<string> {
    return submitReview(this.graphql, input);
  }
}

interface OwnComment {
  id: string;
  body: string;
  createdAt: string;
  author: { login: string } | null;
}

function newestOwn(
  comments: OwnComment[],
  login: string,
  body: string,
  since: number,
  held: Set<string>,
): string | null {
  const match = comments.findLast(
    (comment) =>
      !held.has(comment.id) &&
      comment.body === body &&
      comment.author?.login === login &&
      Date.parse(comment.createdAt) >= since - CLOCK_SKEW,
  );
  return match?.id ?? null;
}
