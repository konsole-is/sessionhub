import type { CheckSummary, PullRequestStatus, ReviewDecision } from '@sessionhub/protocol';

export interface PullRequestRef {
  owner: string;
  repo: string;
  number: number;
}

export function parsePullRequestUrl(url: string): PullRequestRef | null {
  const match = url.match(/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/);
  return match ? { owner: match[1]!, repo: match[2]!, number: Number(match[3]) } : null;
}

export interface ReviewComment {
  id: string;
  body: string;
  author: string;
  createdAt: number;
}

export interface ReviewThread {
  id: string;
  path: string;
  /** Lines in the new version of the file. Null when GitHub has no current position. */
  startLine: number | null;
  line: number | null;
  resolved: boolean;
  outdated: boolean;
  comments: ReviewComment[];
}

export interface PullRequestSnapshot {
  title: string;
  status: PullRequestStatus;
  threads: ReviewThread[];
}

const fields = `
  title state isDraft reviewDecision baseRefName headRefName
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
    __typename
    ... on CheckRun { name status conclusion }
    ... on StatusContext { context state }
  } } } } } }
  reviewThreads(first: 100) { nodes {
    id isResolved isOutdated path line startLine
    comments(first: 50) { nodes { id body createdAt author { login } } }
  } }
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

interface PullRequestNode {
  title: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  baseRefName: string;
  headRefName: string;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  commits: {
    nodes: Array<{ commit: { statusCheckRollup: { contexts: { nodes: CheckNode[] } } | null } }>;
  };
  reviewThreads: {
    nodes: Array<{
      id: string;
      isResolved: boolean;
      isOutdated: boolean;
      path: string;
      line: number | null;
      startLine: number | null;
      comments: {
        nodes: Array<{
          id: string;
          body: string;
          createdAt: string;
          author: { login: string } | null;
        }>;
      };
    }>;
  };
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
    },
    threads,
  };
}

export function parseQueryResult(
  data: Record<string, { pullRequest: PullRequestNode | null } | null>,
  count: number,
  fetchedAt: number,
): Array<PullRequestSnapshot | null> {
  const snapshots: Array<PullRequestSnapshot | null> = [];
  for (let index = 0; index < count; index++) {
    const node = data[`pr${index}`]?.pullRequest;
    snapshots.push(node ? toSnapshot(node, fetchedAt) : null);
  }
  return snapshots;
}

/** What changed between two snapshots that the owner wants to hear about. */
export function describeChanges(
  name: string,
  before: PullRequestStatus | null,
  after: PullRequestStatus,
): Array<{ text: string; tone: 'info' | 'attention' | 'done'; attention: boolean }> {
  const events: Array<{ text: string; tone: 'info' | 'attention' | 'done'; attention: boolean }> =
    [];
  const newlyFailing = after.checks.failing.filter(
    (check) => !before?.checks.failing.includes(check),
  );
  if (newlyFailing.length > 0) {
    events.push({
      text: `${name}: ${newlyFailing.join(', ')} failed`,
      tone: 'attention',
      attention: true,
    });
  }
  if (after.reviewDecision !== before?.reviewDecision) {
    if (after.reviewDecision === 'approved')
      events.push({ text: `${name} was approved`, tone: 'done', attention: false });
    if (after.reviewDecision === 'changes_requested') {
      events.push({
        text: `${name}: a reviewer requested changes`,
        tone: 'attention',
        attention: true,
      });
    }
  }
  if (after.unresolvedThreads > (before?.unresolvedThreads ?? 0)) {
    const added = after.unresolvedThreads - (before?.unresolvedThreads ?? 0);
    events.push({
      text: `${name}: ${added} new unresolved review ${added === 1 ? 'thread' : 'threads'}`,
      tone: 'info',
      attention: false,
    });
  }
  if (after.state !== before?.state && (after.state === 'merged' || after.state === 'closed')) {
    events.push({ text: `${name} was ${after.state}`, tone: 'done', attention: false });
  }
  return events;
}
