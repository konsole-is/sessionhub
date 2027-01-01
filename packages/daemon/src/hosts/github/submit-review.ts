import { RpcError, type ReviewEvent } from '@sessionhub/protocol';
import {
  HostUnavailableError,
  isPartOf,
  MAY_HAVE_PUBLISHED_TEXT,
  PENDING_CHANGED_TEXT,
  PENDING_LEFT_TEXT,
  PENDING_REVIEW_TEXT,
  RateLimitError,
  type ReviewTarget,
  type SubmitReviewInput,
} from '../code-host.ts';
import { GraphqlError, stateOf, type GraphqlRunner, type StateNode } from './pull-requests.ts';

const EVENTS: Record<ReviewEvent, string> = {
  approve: 'APPROVE',
  request_changes: 'REQUEST_CHANGES',
  comment: 'COMMENT',
};

/** The state of a review that GitHub published with each event. */
const PUBLISHED_STATES: Record<ReviewEvent, string> = {
  approve: 'APPROVED',
  request_changes: 'CHANGES_REQUESTED',
  comment: 'COMMENTED',
};

/**
 * Sends one review with `addPullRequestReview`. GitHub's draft threads cannot answer a thread
 * that exists, so a review with replies starts pending, gets each reply, and is submitted
 * then. See `CodeHost.submitReview`.
 */
export async function submitReview(
  graphql: GraphqlRunner,
  input: SubmitReviewInput,
): Promise<string> {
  const event = EVENTS[input.event];
  if (!event) throw new RpcError(`unknown review event ${String(input.event)}`, 'invalid');
  const state = PUBLISHED_STATES[input.event];
  const pullRequestId = await pullRequestNodeId(graphql, input.slug, input.number);
  const pending = input.replies.length > 0;
  const pendingReview = (error: unknown) => {
    // GitHub: "User can only have one pending review per pull request".
    if (error instanceof Error && /pending review/i.test(error.message))
      throw new RpcError(PENDING_REVIEW_TEXT, 'pending_review');
    throw error;
  };
  // A call that publishes the review can fail after GitHub published it, such as on a
  // timeout. A retry of the owner would then publish the drafts again.
  const publish = async (
    send: () => Promise<string>,
    published: () => Promise<string | undefined>,
  ): Promise<string> => {
    try {
      return await send();
    } catch (error) {
      if (refused(error)) throw error;
      const found = await published().catch(() => {
        throw new RpcError(MAY_HAVE_PUBLISHED_TEXT, 'unavailable');
      });
      if (!found) throw error;
      return found;
    }
  };
  // Only a review that is not here yet can be one that this Submit made.
  const before = new Set((await ownReviews(graphql, input)).map((review) => review.id));
  await input.beforeWrite?.();
  if (!pending) {
    return publish(
      () => addReview(graphql, pullRequestId, input, event),
      async () =>
        (await ownReviews(graphql, input)).find(
          (review) =>
            !before.has(review.id) &&
            review.state === state &&
            review.commit?.oid === input.commit &&
            review.body === input.body &&
            review.comments.totalCount === input.threads.length,
        )?.id,
    ).catch(pendingReview);
  }
  const reviewId = await addReview(graphql, pullRequestId, input, null).catch(
    async (error: unknown) => {
      // GitHub can create the pending review and lose the answer. It would then refuse the
      // next Submit as a pending review of the owner.
      if (!refused(error)) await deleteNewPending(graphql, input, before);
      return pendingReview(error);
    },
  );
  try {
    for (const reply of input.replies)
      await graphql(
        `
          mutation ($review: ID!, $thread: ID!, $body: String!) {
            addPullRequestReviewThreadReply(
              input: {
                pullRequestReviewId: $review
                pullRequestReviewThreadId: $thread
                body: $body
              }
            ) {
              comment {
                id
              }
            }
          }
        `,
        { review: reviewId, thread: reply.threadId, body: reply.body },
      );
    await input.beforePublish?.();
    // The owner has the same account, so a comment that they start now is in this review too.
    const held = await readReview(graphql, reviewId);
    if (held && !isOnlyOurs(held, input)) throw new RpcError(PENDING_REVIEW_TEXT, 'pending_review');
    if (held?.comments.length !== input.threads.length + input.replies.length)
      throw new RpcError(PENDING_CHANGED_TEXT, 'unavailable');
    await input.checkPendingTarget?.(held.target);
    return await publish(
      async () => {
        await graphql(
          `mutation($review: ID!, $body: String!) { submitPullRequestReview(input: { pullRequestReviewId: $review, event: ${event}, body: $body }) { pullRequestReview { id } } }`,
          { review: reviewId, body: input.body },
        );
        return reviewId;
      },
      async () => {
        const review = await readReview(graphql, reviewId);
        return review?.state === state ? reviewId : undefined;
      },
    );
  } catch (error) {
    const left = await deleteOurs(graphql, reviewId, input).catch(() => 'unknown' as const);
    // After a lost final answer, the review may be published or still pending: the text for
    // that case tells the owner to look on GitHub, which covers both.
    const mayHavePublished = error instanceof RpcError && error.message === MAY_HAVE_PUBLISHED_TEXT;
    if (mayHavePublished) throw error;
    if (left === 'unknown') throw new RpcError(PENDING_LEFT_TEXT, 'unavailable');
    if (left === 'kept') throw new RpcError(PENDING_REVIEW_TEXT, 'pending_review');
    throw error;
  }
}

/** True for an error that GitHub answered, so that the call did nothing. */
function refused(error: unknown): boolean {
  return (
    error instanceof GraphqlError ||
    error instanceof RateLimitError ||
    error instanceof HostUnavailableError
  );
}

/** What a review holds on GitHub, with the text of each comment. */
interface HeldReview {
  state: string;
  body: string;
  comments: string[];
  target: ReviewTarget | null;
}

/** Null when GitHub does not have the review `reviewId`. */
async function readReview(graphql: GraphqlRunner, reviewId: string): Promise<HeldReview | null> {
  const comments: string[] = [];
  let after: string | null = null;
  for (;;) {
    const data = (await graphql(
      `
        query ($review: ID!, $after: String) {
          node(id: $review) {
            ... on PullRequestReview {
              state
              body
              pullRequest {
                state
                isDraft
                headRefOid
                baseRefName
                baseRefOid
              }
              comments(first: 100, after: $after) {
                pageInfo {
                  hasNextPage
                  endCursor
                }
                nodes {
                  body
                }
              }
            }
          }
        }
      `,
      { review: reviewId, ...(after === null ? {} : { after }) },
    )) as {
      node: {
        state: string;
        body: string;
        pullRequest: (StateNode & Omit<ReviewTarget, 'state'>) | null;
        comments: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          nodes: Array<{ body: string }>;
        };
      } | null;
    };
    if (!data.node) return null;
    const { state, body, comments: page, pullRequest } = data.node;
    comments.push(...page.nodes.map((comment) => comment.body));
    if (!page.pageInfo.hasNextPage) {
      const target = pullRequest
        ? {
            state: stateOf(pullRequest),
            headRefOid: pullRequest.headRefOid,
            baseRefName: pullRequest.baseRefName,
            baseRefOid: pullRequest.baseRefOid,
          }
        : null;
      return { state, body, comments, target };
    }
    after = page.pageInfo.endCursor;
  }
}

/** Whether a pending review holds no more than the threads and replies of `input`. */
function isOnlyOurs({ body, comments }: HeldReview, { threads, replies }: SubmitReviewInput) {
  const ours = [...threads, ...replies].map((each) => each.body);
  return body === '' && isPartOf(comments, ours);
}

/**
 * Deletes the review `reviewId` if it is still pending. It is `kept` when it holds a text that is
 * not from `input`.
 */
async function deleteOurs(
  graphql: GraphqlRunner,
  reviewId: string,
  input: SubmitReviewInput,
): Promise<'gone' | 'kept'> {
  const review = await readReview(graphql, reviewId);
  if (review?.state !== 'PENDING') return 'gone';
  if (!isOnlyOurs(review, input)) return 'kept';
  await deleteReview(graphql, reviewId);
  return 'gone';
}

async function deleteReview(graphql: GraphqlRunner, reviewId: string): Promise<void> {
  await graphql(
    `
      mutation ($review: ID!) {
        deletePullRequestReview(input: { pullRequestReviewId: $review }) {
          pullRequestReview {
            id
          }
        }
      }
    `,
    { review: reviewId },
  );
}

/**
 * Deletes each pending review of the owner whose id is not in `before`. Rejects with the code
 * `unavailable` and the text `PENDING_LEFT_TEXT` when the read or a delete fails, and with
 * `pending_review` when one holds a text that is not from `input`.
 */
async function deleteNewPending(
  graphql: GraphqlRunner,
  input: SubmitReviewInput,
  before: Set<string>,
): Promise<void> {
  let isKept = false;
  try {
    for (const review of await ownReviews(graphql, input))
      if (review.state === 'PENDING' && !before.has(review.id))
        isKept = (await deleteOurs(graphql, review.id, input)) === 'kept';
  } catch {
    throw new RpcError(PENDING_LEFT_TEXT, 'unavailable');
  }
  if (isKept) throw new RpcError(PENDING_REVIEW_TEXT, 'pending_review');
}

/** Deletes the pending review of the owner, as `CodeHost.discardPending` says. */
export async function discardPending(
  graphql: GraphqlRunner,
  slug: string,
  number: number,
  isOurs: (texts: string[]) => boolean,
): Promise<boolean> {
  const [owner, name] = slug.split('/');
  // GitHub shows a pending review only to its author, and keeps one for each pull request.
  const data = (await graphql(
    `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${number}) { reviews(first: 1, states: [PENDING]) { nodes { id body comments(first: 100) { totalCount nodes { body } } } } } } }`,
  )) as {
    repository: {
      pullRequest: {
        reviews: {
          nodes: Array<{
            id: string;
            body: string;
            comments: { totalCount: number; nodes: Array<{ body: string }> };
          }>;
        };
      } | null;
    } | null;
  };
  const reviews = data.repository?.pullRequest?.reviews.nodes;
  if (!reviews) throw new Error(`GitHub has no pull request #${number} of ${slug}`);
  const [review] = reviews;
  if (!review) return true;
  const { totalCount, nodes } = review.comments;
  const texts = [review.body, ...nodes.map(({ body }) => body)].filter((text) => text !== '');
  if (totalCount > nodes.length || !isOurs(texts)) return false;
  await deleteReview(graphql, review.id);
  return true;
}

/**
 * The reviews of the owner among the last 100 reviews of the pull request of `input`. Rejects
 * when the read fails.
 */
async function ownReviews(
  graphql: GraphqlRunner,
  input: SubmitReviewInput,
): Promise<
  Array<{
    id: string;
    state: string;
    body: string;
    commit: { oid: string } | null;
    comments: { totalCount: number };
  }>
> {
  const [owner, name] = input.slug.split('/');
  const data = (await graphql(
    `query { viewer { login } repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${input.number}) { reviews(last: 100) { nodes { id state body commit { oid } author { login } comments { totalCount } } } } } }`,
  )) as {
    viewer: { login: string };
    repository: {
      pullRequest: {
        reviews: {
          nodes: Array<{
            id: string;
            state: string;
            body: string;
            commit: { oid: string } | null;
            author: { login: string } | null;
            comments: { totalCount: number };
          }>;
        };
      } | null;
    } | null;
  };
  const reviews = data.repository?.pullRequest?.reviews.nodes;
  if (!reviews) throw new Error(`GitHub has no pull request #${input.number} of ${input.slug}`);
  return reviews.filter((review) => review.author?.login === data.viewer.login);
}

async function pullRequestNodeId(
  graphql: GraphqlRunner,
  slug: string,
  number: number,
): Promise<string> {
  const [owner, name] = slug.split('/');
  if (!Number.isSafeInteger(number) || number <= 0)
    throw new Error(`${number} is no pull request number`);
  const data = (await graphql(
    `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${number}) { id } } }`,
  )) as { repository: { pullRequest: { id: string } | null } | null };
  const id = data.repository?.pullRequest?.id;
  if (!id) throw new Error(`GitHub has no pull request #${number} of ${slug}`);
  return id;
}

/**
 * Adds the review with its threads, and resolves with its id. A null `event` leaves it
 * pending, without its body. Each text goes in a variable, so that no text can change the
 * query.
 */
async function addReview(
  graphql: GraphqlRunner,
  pullRequestId: string,
  input: SubmitReviewInput,
  event: string | null,
): Promise<string> {
  const variables: Record<string, string> = { pr: pullRequestId, commit: input.commit };
  const declarations = ['$pr: ID!', '$commit: GitObjectID!'];
  const threads = input.threads.map((thread, index) => {
    for (const line of [thread.line, thread.startLine ?? 1])
      if (!Number.isSafeInteger(line) || line < 1) throw new Error(`${line} is no line number`);
    variables[`path${index}`] = thread.path;
    variables[`body${index}`] = thread.body;
    declarations.push(`$path${index}: String!`, `$body${index}: String!`);
    const start =
      thread.startLine === null ? '' : `, startLine: ${thread.startLine}, startSide: RIGHT`;
    return `{ path: $path${index}, line: ${thread.line}, side: RIGHT${start}, body: $body${index} }`;
  });
  let verdict = '';
  if (event) {
    variables.body = input.body;
    declarations.push('$body: String!');
    verdict = `, event: ${event}, body: $body`;
  }
  const data = (await graphql(
    `mutation(${declarations.join(', ')}) { addPullRequestReview(input: { pullRequestId: $pr, commitOID: $commit${verdict}, threads: [${threads.join(', ')}] }) { pullRequestReview { id } } }`,
    variables,
  )) as { addPullRequestReview: { pullRequestReview: { id: string } } };
  return data.addPullRequestReview.pullRequestReview.id;
}
