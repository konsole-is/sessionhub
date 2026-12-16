import type { IssueDetail } from '@sessionhub/protocol';
import type { IssueSnapshot } from '../code-host.ts';
import {
  conversationFields,
  linkFields,
  toConversation,
  toLink,
  toUser,
  uniqueLinks,
  userFields,
  type ConversationNode,
  type LinkNode,
  type UserNode,
} from './comments.ts';

export const issueFields = `
  id title state stateReason body updatedAt ${userFields}
  labels(first: 30) { nodes { name } }
  ${conversationFields}
  closedByPullRequestsReferences(first: 25, includeClosedPrs: true) { nodes { ${linkFields} } }
  timelineItems(last: 50, itemTypes: [CROSS_REFERENCED_EVENT]) { nodes {
    ... on CrossReferencedEvent { willCloseTarget source { __typename ... on PullRequest { ${linkFields} } } }
  } }
`;

export interface IssueNode {
  __typename?: 'Issue';
  title: string;
  state: 'OPEN' | 'CLOSED';
  stateReason?: 'COMPLETED' | 'NOT_PLANNED' | 'DUPLICATE' | 'REOPENED' | null;
  body?: string;
  updatedAt?: string;
  author?: UserNode | null;
  labels?: { nodes: Array<{ name: string }> };
  comments?: ConversationNode;
  closedByPullRequestsReferences?: { nodes: LinkNode[] };
  timelineItems?: {
    nodes: Array<{
      willCloseTarget?: boolean;
      source?: (LinkNode & { __typename: string }) | null;
    }>;
  };
}

export function toIssueSnapshot(node: IssueNode): IssueSnapshot {
  const closing = (node.closedByPullRequestsReferences?.nodes ?? []).map((pr) => toLink(pr, true));
  const mentions = (node.timelineItems?.nodes ?? [])
    .filter((event) => event.source?.__typename === 'PullRequest')
    .reverse()
    .map((event) => toLink(event.source!, event.willCloseTarget === true));
  return {
    kind: 'issue',
    title: node.title,
    detail: {
      state: node.state === 'CLOSED' ? 'closed' : 'open',
      stateReason: closeReason(node.stateReason),
      author: toUser(node.author),
      labels: (node.labels?.nodes ?? []).map((label) => label.name),
      updatedAt: node.updatedAt ? Date.parse(node.updatedAt) : 0,
      body: node.body ?? '',
      ...toConversation(node.comments),
      pullRequests: uniqueLinks([...closing, ...mentions]),
    },
  };
}

/** GitHub closes a duplicate as not planned in its own view, so it reads as not planned here. */
function closeReason(reason: IssueNode['stateReason']): IssueDetail['stateReason'] {
  if (reason === 'COMPLETED') return 'completed';
  if (reason === 'NOT_PLANNED' || reason === 'DUPLICATE') return 'not_planned';
  return null;
}
