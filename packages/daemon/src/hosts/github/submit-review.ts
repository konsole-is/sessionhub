import { RpcError, type ReviewEvent } from '@sessionhub/protocol';
import {
  HostUnavailableError,
  MAY_HAVE_PUBLISHED_TEXT,
  PENDING_REVIEW_TEXT,
  RateLimitError,
  type SubmitReviewInput,
} from '../code-host.ts';
import { GraphqlError, type GraphqlRunner } from './pull-requests.ts';

/** GitHub may date a review by a clock that is ahead of or behind this machine's. */
const CLOCK_SKEW = 60_000;

const EVENTS: Record<ReviewEvent, string> = {
  approve: 'APPROVE',
  request_changes: 'REQUEST_CHANGES',
  comment: 'COMMENT',
};

/**
 * Sends one review with `addPullRequestReview`. GitHub's draft threads cannot answer a thread
 * that exists, so a review with replies starts pending, gets each reply, and is submitted
 * then. See `CodeHost.submitReview`.
 */
export async function submitReview(
  graphql: GraphqlRunner,
  input: SubmitReviewInput,
): Promise<void> {
  const event = EVENTS[input.event];
  if (!event) throw new RpcError(`unknown review event ${String(input.event)}`, 'invalid');
  const startedAt = Date.now();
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
  const publish = async (send: () => Promise<unknown>) => {
    try {
      await send();
    } catch (error) {
      if (
        error instanceof GraphqlError ||
        error instanceof RateLimitError ||
        error instanceof HostUnavailableError
      )
        throw error;
      const found = await hasPublished(graphql, input, startedAt).catch(() => {
        throw new RpcError(MAY_HAVE_PUBLISHED_TEXT, 'unavailable');
      });
      if (!found) throw error;
    }
  };
  if (!pending) {
    await publish(() => addReview(graphql, pullRequestId, input, event)).catch(pendingReview);
    return;
  }
  const reviewId = await addReview(graphql, pullRequestId, input, null).catch(pendingReview);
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
    await publish(() =>
      graphql(
        `mutation($review: ID!, $body: String!) { submitPullRequestReview(input: { pullRequestReviewId: $review, event: ${event}, body: $body }) { pullRequestReview { id } } }`,
        { review: reviewId, body: input.body },
      ),
    );
  } catch (error) {
    // GitHub deletes only a pending review, so a review that it published stays.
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
    ).catch(() => {});
    throw error;
  }
}

/**
 * True when the owner has a review of the pull request of `input` that GitHub published at
 * its commit with its body, at `since` or later. Rejects when the read fails.
 */
async function hasPublished(
  graphql: GraphqlRunner,
  input: SubmitReviewInput,
  since: number,
): Promise<boolean> {
  const [owner, name] = input.slug.split('/');
  const data = (await graphql(
    `query { viewer { login } repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${input.number}) { reviews(last: 50) { nodes { state body submittedAt commit { oid } author { login } } } } } }`,
  )) as {
    viewer: { login: string };
    repository: {
      pullRequest: {
        reviews: {
          nodes: Array<{
            state: string;
            body: string;
            submittedAt: string | null;
            commit: { oid: string } | null;
            author: { login: string } | null;
          }>;
        };
      } | null;
    } | null;
  };
  const reviews = data.repository?.pullRequest?.reviews.nodes;
  if (!reviews) throw new Error(`GitHub has no pull request #${input.number} of ${input.slug}`);
  return reviews.some(
    (review) =>
      review.state !== 'PENDING' &&
      review.author?.login === data.viewer.login &&
      review.commit?.oid === input.commit &&
      review.body === input.body &&
      review.submittedAt !== null &&
      Date.parse(review.submittedAt) >= since - CLOCK_SKEW,
  );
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
