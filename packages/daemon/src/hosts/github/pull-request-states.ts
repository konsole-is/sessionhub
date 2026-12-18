import { itemKey, type PullRequestRef, type PullRequestState } from '../code-host.ts';
import { GraphqlError, stateOf, type GraphqlRunner, type StateNode } from './pull-requests.ts';

type Result = Record<string, { pullRequest: StateNode | null } | null>;

/**
 * The state of each pull request `refs`, by `itemKey`, with one GraphQL query. A pull request
 * that GitHub does not find gives no entry. Rejects when the query gives no data.
 */
export async function pullRequestStates(
  graphql: GraphqlRunner,
  refs: PullRequestRef[],
): Promise<Map<string, PullRequestState>> {
  const states = new Map<string, PullRequestState>();
  if (refs.length === 0) return states;
  const parts = refs.map(
    (ref, index) =>
      `pr${index}: repository(owner: ${JSON.stringify(ref.owner)}, name: ${JSON.stringify(ref.repo)}) { pullRequest(number: ${ref.number}) { state isDraft } }`,
  );
  let data: Result;
  try {
    data = (await graphql(`query { ${parts.join('\n')} }`)) as Result;
  } catch (error) {
    if (!(error instanceof GraphqlError) || !error.data) throw error;
    data = error.data as Result;
  }
  refs.forEach((ref, index) => {
    const node = data[`pr${index}`]?.pullRequest;
    if (node) states.set(itemKey(ref), stateOf(node));
  });
  return states;
}
