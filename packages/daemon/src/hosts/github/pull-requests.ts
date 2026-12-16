import type { CheckSummary, ReviewDecision } from '@sessionhub/protocol';
import type { PullRequestRef, PullRequestSnapshot, ReviewThread } from '../code-host.ts';

/** A link to a pull request on github.com, anywhere in a text. */
export const PULL_REQUEST_URL = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/;

/** The largest number GraphQL's Int holds. */
const MAX_NUMBER = 2 ** 31 - 1;

/** Reads a pull request link. Null for another link, or a number GitHub cannot have. */
export function parsePullRequestUrl(url: string): PullRequestRef | null {
  const match = url.match(new RegExp(`^${PULL_REQUEST_URL.source}(?:[/?#]|$)`));
  if (!match) return null;
  const number = Number(match[3]);
  if (number < 1 || number > MAX_NUMBER) return null;
  return { host: 'github', owner: match[1]!, repo: match[2]!, number };
}

/**
 * Runs a GraphQL request and resolves with its `data`. Rejects with a `GraphqlError` when
 * GitHub answers with errors.
 */
export type GraphqlRunner = (query: string, variables?: Record<string, string>) => Promise<unknown>;

/** GitHub's error messages, and the `data` that came with them, which can be partial. */
export class GraphqlError extends Error {
  readonly data: unknown;

  constructor(message: string, data: unknown) {
    super(message);
    this.data = data;
  }
}

const page = 'pageInfo { hasNextPage endCursor }';
const commentFields = 'id body createdAt author { login }';
const threadFields = `id isResolved isOutdated path line startLine
  comments(first: 50) { ${page} nodes { ${commentFields} } }`;

const fields = `
  id title state isDraft reviewDecision baseRefName headRefName headRefOid
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
    __typename
    ... on CheckRun { name status conclusion }
    ... on StatusContext { context state }
  } } } } } }
  reviewThreads(first: 100) { ${page} nodes { ${threadFields} } }
`;

/** One GraphQL query for several pull requests, one alias each. */
export function buildQuery(refs: PullRequestRef[]): string {
  const parts = refs.map(
    (ref, index) =>
      `pr${index}: repository(owner: ${JSON.stringify(ref.owner)}, name: ${JSON.stringify(ref.repo)}) { pullRequest(number: ${ref.number}) { ${fields} } }`,
  );
  return `query { ${parts.join('\n')} }`;
}

interface CheckNode {
  __typename: string;
  name?: string;
  status?: string;
  conclusion?: string | null;
  context?: string;
  state?: string;
}

interface PageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

interface CommentNode {
  id: string;
  body: string;
  createdAt: string;
  author: { login: string } | null;
}

interface ThreadNode {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  line: number | null;
  startLine: number | null;
  comments: { pageInfo?: PageInfo; nodes: CommentNode[] };
}

export interface PullRequestNode {
  id?: string;
  title: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid?: string;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  commits: {
    nodes: Array<{ commit: { statusCheckRollup: { contexts: { nodes: CheckNode[] } } | null } }>;
  };
  reviewThreads: { pageInfo?: PageInfo; nodes: ThreadNode[] };
}

/** The result of `buildQuery`: one entry per alias, null for a repository GitHub did not find. */
export type QueryResult = Record<string, { pullRequest: PullRequestNode | null } | null>;

/**
 * Adds the review threads and comments past the first page of `node`, so a pull request
 * with many threads or a long thread loses none.
 */
export async function fetchRemainingPages(
  node: PullRequestNode,
  graphql: GraphqlRunner,
): Promise<void> {
  let threads = node.reviewThreads.pageInfo;
  while (node.id && threads?.hasNextPage && threads.endCursor) {
    const data = (await graphql(
      `query($id: ID!, $after: String!) { node(id: $id) { ... on PullRequest {
        reviewThreads(first: 100, after: $after) { ${page} nodes { ${threadFields} } } } } }`,
      { id: node.id, after: threads.endCursor },
    )) as { node: { reviewThreads: PullRequestNode['reviewThreads'] } | null };
    if (!data.node) break;
    node.reviewThreads.nodes.push(...data.node.reviewThreads.nodes);
    threads = data.node.reviewThreads.pageInfo;
  }
  for (const thread of node.reviewThreads.nodes) {
    let comments = thread.comments.pageInfo;
    while (comments?.hasNextPage && comments.endCursor) {
      const data = (await graphql(
        `query($id: ID!, $after: String!) { node(id: $id) { ... on PullRequestReviewThread {
          comments(first: 100, after: $after) { ${page} nodes { ${commentFields} } } } } }`,
        { id: thread.id, after: comments.endCursor },
      )) as { node: { comments: ThreadNode['comments'] } | null };
      if (!data.node) break;
      thread.comments.nodes.push(...data.node.comments.nodes);
      comments = data.node.comments.pageInfo;
    }
  }
}

const passing = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const failing = new Set([
  'FAILURE',
  'TIMED_OUT',
  'CANCELLED',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
  'ERROR',
]);

export function summarizeChecks(nodes: CheckNode[]): CheckSummary {
  const summary: CheckSummary = { total: 0, passed: 0, failed: 0, running: 0, failing: [] };
  for (const node of nodes) {
    summary.total++;
    if (node.__typename === 'CheckRun') {
      if (node.status !== 'COMPLETED') summary.running++;
      else if (node.conclusion && failing.has(node.conclusion)) {
        summary.failed++;
        summary.failing.push(node.name ?? 'check');
      } else summary.passed++;
    } else {
      if (node.state === 'PENDING' || node.state === 'EXPECTED') summary.running++;
      else if (node.state && failing.has(node.state)) {
        summary.failed++;
        summary.failing.push(node.context ?? 'status');
      } else if (node.state && passing.has(node.state)) summary.passed++;
      else summary.passed++;
    }
  }
  return summary;
}

const decisions: Record<string, ReviewDecision> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes_requested',
  REVIEW_REQUIRED: 'review_required',
};

export function toSnapshot(node: PullRequestNode, fetchedAt: number): PullRequestSnapshot {
  const state =
    node.state === 'MERGED'
      ? 'merged'
      : node.state === 'CLOSED'
        ? 'closed'
        : node.isDraft
          ? 'draft'
          : 'open';
  const checks = summarizeChecks(
    node.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? [],
  );
  const threads: ReviewThread[] = node.reviewThreads.nodes.map((thread) => ({
    id: thread.id,
    path: thread.path,
    startLine: thread.startLine,
    line: thread.line,
    resolved: thread.isResolved,
    outdated: thread.isOutdated,
    comments: thread.comments.nodes.map((comment) => ({
      id: comment.id,
      body: comment.body,
      author: comment.author?.login ?? 'ghost',
      createdAt: Date.parse(comment.createdAt),
    })),
  }));
  return {
    title: node.title,
    status: {
      state,
      reviewDecision: node.reviewDecision ? (decisions[node.reviewDecision] ?? null) : null,
      checks,
      unresolvedThreads: threads.filter((thread) => !thread.resolved).length,
      fetchedAt,
      baseRefName: node.baseRefName,
      headRefName: node.headRefName,
      headRefOid: node.headRefOid ?? null,
    },
    threads,
  };
}
