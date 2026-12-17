import { RpcError, type ReviewEvent } from '@sessionhub/protocol';
import { PENDING_REVIEW_TEXT, type SubmitReviewInput } from '../code-host.ts';
import type { GraphqlRunner } from './pull-requests.ts';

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
  const pullRequestId = await pullRequestNodeId(graphql, input.slug, input.number);
  const pending = input.replies.length > 0;
  const reviewId = await addReview(graphql, pullRequestId, input, pending ? null : event).catch(
    (error: unknown) => {
      // GitHub: "User can only have one pending review per pull request".
      if (error instanceof Error && /pending review/i.test(error.message))
        throw new RpcError(PENDING_REVIEW_TEXT, 'pending_review');
      throw error;
    },
  );
  if (!pending) return;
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
    await graphql(
      `mutation($review: ID!, $body: String!) { submitPullRequestReview(input: { pullRequestReviewId: $review, event: ${event}, body: $body }) { pullRequestReview { id } } }`,
      { review: reviewId, body: input.body },
    );
  } catch (error) {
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
