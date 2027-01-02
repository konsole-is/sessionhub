import type {
  CheckSummary,
  HostCheck,
  HostReview,
  HostReviewThread,
  ReviewDecision,
} from '@sessionhub/protocol';
import type {
  ItemRef,
  PullRequestRef,
  PullRequestSnapshot,
  PullRequestState,
} from '../code-host.ts';
import {
  commentFields,
  conversationFields,
  linkFields,
  pageBefore,
  toComment,
  toConversation,
  toLink,
  toUser,
  uniqueLinks,
  userFields,
  type CommentNode,
  type ConversationNode,
  type LinkNode,
  type PageInfoBefore,
  type UserNode,
} from './comments.ts';
import { issueFields, type IssueNode } from './issues.ts';
import { mentionsIn } from './mentions.ts';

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
  /** The `type` of each error of the answer, such as "NOT_FOUND". Empty when it gave none. */
  readonly types: string[];

  constructor(message: string, data: unknown, types: string[] = []) {
    super(message);
    this.data = data;
    this.types = types;
  }
}

/** The fields of a pull request that give its state. */
export interface StateNode {
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
}

export function stateOf(node: StateNode): PullRequestState {
  if (node.state === 'MERGED') return 'merged';
  if (node.state === 'CLOSED') return 'closed';
  return node.isDraft ? 'draft' : 'open';
}

const reviewFields = `id url state body submittedAt createdAt lastEditedAt commit { oid } viewerDidAuthor comments { totalCount } ${userFields}`;
const page = 'pageInfo { hasNextPage endCursor }';
const threadFields = `id isResolved resolvedBy { login } isOutdated path line startLine originalLine originalStartLine diffSide
  comments(first: 50) { ${page} nodes { ${commentFields} state pullRequestReview { id } } }
  reviewOf: comments(first: 1) { nodes { pullRequestReview { id } } }`;

const ruleFields = 'requiredApprovingReviewCount requireLastPushApproval';

const fields = `
  id title state isDraft reviewDecision baseRefName headRefName headRefOid baseRefOid closedAt mergeCommit { oid }
  body updatedAt mergeable ${userFields}
  baseRef { branchProtectionRule { ${ruleFields} }
    rules(first: 20) { nodes { parameters { ... on PullRequestParameters { ${ruleFields} } } } } }
  latestOpinionatedReviews(first: 100) { nodes { id state author { login } } }
  commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100) { pageInfo { hasNextPage } nodes {
    __typename
    ... on CheckRun { name status conclusion detailsUrl databaseId checkSuite { app { slug } } }
    ... on StatusContext { context state targetUrl }
  } } } } } }
  history: commits(last: 100) { totalCount nodes { commit {
    oid messageHeadline committedDate author { name user { login } }
  } } }
  ${conversationFields}
  reviews(last: 100) { nodes { ${reviewFields} } ${pageBefore} }
  closingIssuesReferences(first: 25) { nodes { ${linkFields} } }
  reviewThreads(first: 100) { ${page} nodes { ${threadFields} } }
`;

// The last 100 reviews of a busy pull request can leave out those of the owner.
const ownReviewFields = `
  ownReviews: reviews(last: 100, author: $viewer, states: [APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED]) { nodes { ${reviewFields} } }
  ownPending: reviews(first: 1, author: $viewer, states: [PENDING]) { totalCount }
  ownRequest: viewerLatestReviewRequest { requestedReviewer { ... on User { login } } }
  reviewEvents: timelineItems(last: 50, itemTypes: [REVIEW_REQUESTED_EVENT, READY_FOR_REVIEW_EVENT]) { nodes {
    __typename
    ... on ReviewRequestedEvent { createdAt actor { login } requestedReviewer { ... on User { login } } }
    ... on ReadyForReviewEvent { createdAt }
  } }
`;

/** The field of a repository that reads an item of each kind, with its own fields. */
function itemField(ref: ItemRef, own: boolean): string {
  const pr = own ? fields + ownReviewFields : fields;
  if (ref.kind === 'pr') return `pullRequest(number: ${ref.number}) { ${pr} }`;
  if (ref.kind === 'issue') return `issue: issue(number: ${ref.number}) { ${issueFields} }`;
  return `item: issueOrPullRequest(number: ${ref.number}) { __typename
    ... on PullRequest { ${pr} } ... on Issue { ${issueFields} } }`;
}

/**
 * One GraphQL query for several pull requests and issues, one alias each. When `own` is true
 * and an item can be a pull request, it also reads the submitted reviews of the owner and
 * whether the owner has a pending review, and it takes the owner's login in the variable `viewer`.
 */
export function buildQuery(refs: ItemRef[], own = false): string {
  const reads = own && readsOwnReviews(refs);
  const parts = refs.map(
    (ref, index) =>
      `pr${index}: repository(owner: ${JSON.stringify(ref.owner)}, name: ${JSON.stringify(ref.repo)}) { ${itemField(ref, reads)} }`,
  );
  return `query${reads ? '($viewer: String!)' : ''} { viewer { login }\n${parts.join('\n')} }`;
}

// GitHub refuses a query that declares a variable that no field uses, and only the field of a
// pull request uses the login.
const readsOwnReviews = (refs: ItemRef[]) => refs.some((ref) => ref.kind !== 'issue');

/**
 * The query of `buildQuery` for the items `refs`, with the variables that it uses. With the
 * login `viewer` of the owner, it reads the reviews of the owner on each item that can be a
 * pull request.
 */
export function itemsQuery(
  refs: ItemRef[],
  viewer: string | null,
): { query: string; variables?: Record<string, string> } {
  const own = viewer !== null && readsOwnReviews(refs);
  return own
    ? { query: buildQuery(refs, true), variables: { viewer } }
    : { query: buildQuery(refs) };
}

interface CheckNode {
  __typename: string;
  name?: string;
  status?: string;
  conclusion?: string | null;
  detailsUrl?: string | null;
  databaseId?: number | null;
  checkSuite?: { app: { slug: string } | null } | null;
  context?: string;
  state?: string;
  targetUrl?: string | null;
}

interface PageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

export interface ThreadNode {
  id: string;
  isResolved: boolean;
  resolvedBy?: { login: string } | null;
  isOutdated: boolean;
  path: string;
  line: number | null;
  startLine: number | null;
  originalLine?: number | null;
  originalStartLine?: number | null;
  diffSide?: 'LEFT' | 'RIGHT';
  comments: { pageInfo?: PageInfo; nodes: CommentNode[] };
  /** The first comment of the thread, for the review that it belongs to. */
  reviewOf?: { nodes: Array<{ pullRequestReview: { id: string } | null }> };
}

export interface ReviewNode {
  id: string;
  url?: string;
  state: string;
  body: string;
  submittedAt: string | null;
  lastEditedAt?: string | null;
  createdAt: string;
  author: UserNode | null;
  commit?: { oid: string } | null;
  viewerDidAuthor?: boolean;
  comments?: { totalCount: number };
}

/** What a rule of the base branch says about approvals. A rule about something else is empty. */
interface RuleNode {
  requiredApprovingReviewCount?: number | null;
  requireLastPushApproval?: boolean;
}

export interface PullRequestNode {
  __typename?: 'PullRequest';
  id?: string;
  title: string;
  body?: string;
  updatedAt?: string;
  author?: UserNode | null;
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  baseRef?: {
    branchProtectionRule: RuleNode | null;
    rules?: { nodes: Array<{ parameters: RuleNode | null }> };
  } | null;
  latestOpinionatedReviews?: {
    nodes: Array<{ id: string; state: string; author: UserNode | null }>;
  };
  history?: {
    totalCount: number;
    nodes: Array<{
      commit: {
        oid: string;
        messageHeadline: string;
        committedDate: string;
        author: { name: string | null; user: { login: string } | null } | null;
      };
    }>;
  };
  comments?: ConversationNode;
  reviews?: { pageInfo?: PageInfoBefore; nodes: ReviewNode[] };
  closingIssuesReferences?: { nodes: LinkNode[] };
  /** The newest submitted reviews of the owner, when the query asked for them. */
  ownReviews?: { nodes: ReviewNode[] };
  /** The pending reviews of the owner, when the query asked for them. */
  ownPending?: { totalCount: number };
  /** The open request for a review of the owner, when the query asked for it. */
  ownRequest?: { requestedReviewer: { login?: string } | null } | null;
  reviewEvents?: { nodes: ReviewEventNode[] };
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid?: string;
  /** Set for a merged pull request too. */
  closedAt?: string | null;
  mergeCommit?: { oid: string } | null;
  baseRefOid?: string;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  commits: {
    nodes: Array<{
      commit: {
        oid?: string;
        statusCheckRollup: {
          contexts: { pageInfo?: { hasNextPage: boolean }; nodes: CheckNode[] };
        } | null;
      };
    }>;
  };
  reviewThreads: { pageInfo?: PageInfo; nodes: ThreadNode[] };
}

interface ReviewEventNode {
  __typename: 'ReviewRequestedEvent' | 'ReadyForReviewEvent';
  createdAt: string;
  actor?: { login: string } | null;
  requestedReviewer?: { login?: string } | null;
}

/**
 * The result of `buildQuery`: one entry per alias, null for a repository GitHub did not
 * find, and the login of the account that `gh` uses.
 */
export type QueryResult = { viewer?: { login: string } | null } & Record<
  `pr${number}`,
  {
    pullRequest?: PullRequestNode | null;
    issue?: IssueNode | null;
    item?: PullRequestNode | IssueNode | null;
  } | null
>;

/** Adds the comments and the reviews of `node` before those that it has. */
export async function fetchOlderPages(
  node: PullRequestNode,
  graphql: GraphqlRunner,
): Promise<void> {
  const addOlder = async <T>(
    field: string,
    selection: string,
    known: { pageInfo?: PageInfoBefore; nodes: T[] } | undefined,
  ) => {
    let at = known?.pageInfo;
    while (known && node.id && at?.hasPreviousPage && at.startCursor) {
      const data = (await graphql(
        `query($id: ID!, $before: String!) { node(id: $id) { ... on PullRequest {
          older: ${field}(last: 100, before: $before) { nodes { ${selection} } ${pageBefore} } } } }`,
        { id: node.id, before: at.startCursor },
      )) as { node: { older: { pageInfo?: PageInfoBefore; nodes: T[] } } | null };
      if (!data.node) break;
      known.nodes.unshift(...data.node.older.nodes);
      at = data.node.older.pageInfo;
    }
  };
  await addOlder('comments', commentFields, node.comments);
  await addOlder('reviews', reviewFields, node.reviews);
}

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
          comments(first: 100, after: $after) { ${page} nodes { ${commentFields} state pullRequestReview { id } } } } } }`,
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

const reviewStates: Record<string, HostReview['state']> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes_requested',
  COMMENTED: 'commented',
  DISMISSED: 'dismissed',
  PENDING: 'pending',
};

const toReview = (review: ReviewNode): HostReview => ({
  id: review.id,
  url: review.url,
  author: toUser(review.author),
  state: reviewStates[review.state] ?? 'commented',
  body: review.body,
  submittedAt: Date.parse(review.submittedAt ?? review.createdAt),
  ...(review.lastEditedAt && { editedAt: Date.parse(review.lastEditedAt) }),
  commitOid: review.commit?.oid ?? null,
  ...(review.comments ? { commentCount: review.comments.totalCount } : {}),
});

function toCheck(node: CheckNode): HostCheck {
  if (node.__typename === 'CheckRun') {
    const state =
      node.status !== 'COMPLETED'
        ? 'running'
        : node.conclusion && failing.has(node.conclusion)
          ? 'failed'
          : 'passed';
    // Only a job of GitHub Actions has a log that the jobs API gives.
    const actionsJob = node.checkSuite?.app?.slug === 'github-actions' && node.databaseId != null;
    return {
      name: node.name ?? 'check',
      state,
      url: node.detailsUrl ?? null,
      logId: actionsJob ? String(node.databaseId) : null,
    };
  }
  const state =
    node.state === 'PENDING' || node.state === 'EXPECTED'
      ? 'running'
      : node.state && failing.has(node.state)
        ? 'failed'
        : 'passed';
  return { name: node.context ?? 'status', state, url: node.targetUrl ?? null, logId: null };
}

/** The protection rule and the rulesets of the base branch, as far as GitHub shows them. */
const rulesOf = ({ baseRef }: PullRequestNode) => [
  baseRef?.branchProtectionRule,
  ...(baseRef?.rules?.nodes ?? []).map(({ parameters }) => parameters),
];

/** The approvals that the base branch requires: the most that a protection rule or a ruleset asks. */
function requiredApprovals(node: PullRequestNode): number | null {
  const counts = rulesOf(node)
    .map((rule) => rule?.requiredApprovingReviewCount)
    .filter((count) => typeof count === 'number');
  return counts.length > 0 ? Math.max(...counts) : null;
}

/** Whether a rule wants an approval of the last push, or null when GitHub shows none about it. */
function lastPushApproval(node: PullRequestNode): boolean | null {
  const answers = rulesOf(node)
    .map((rule) => rule?.requireLastPushApproval)
    .filter((answer) => typeof answer === 'boolean');
  return answers.length > 0 ? answers.includes(true) : null;
}

/** The newest event that asked the owner for the review that `node.ownRequest` still asks for. */
function openRequest({ ownRequest, reviewEvents }: PullRequestNode) {
  const login = ownRequest?.requestedReviewer?.login;
  if (!login) return null;
  const event = reviewEvents?.nodes.findLast(
    (each) => each.__typename === 'ReviewRequestedEvent' && each.requestedReviewer?.login === login,
  );
  return event ? { by: event.actor?.login ?? null, at: Date.parse(event.createdAt) } : null;
}

/** `owner` and `repo` of the pull request, which mentions of `#5` refer to. */
export function toSnapshot(
  node: PullRequestNode,
  fetchedAt: number,
  repo: { owner: string; repo: string } = { owner: '', repo: '' },
): PullRequestSnapshot {
  const state = stateOf(node);
  const checksCommit = node.commits.nodes[0]?.commit;
  const contexts = checksCommit?.statusCheckRollup?.contexts.nodes ?? [];
  const checks = summarizeChecks(contexts);
  const threads: HostReviewThread[] = node.reviewThreads.nodes.map((thread) => ({
    id: thread.id,
    path: thread.path,
    startLine: thread.startLine,
    line: thread.line,
    originalStartLine: thread.originalStartLine ?? null,
    originalLine: thread.originalLine ?? null,
    ...(thread.diffSide === 'LEFT' ? { oldSide: true } : {}),
    resolved: thread.isResolved,
    ...(thread.resolvedBy === undefined ? {} : { resolvedBy: thread.resolvedBy?.login ?? null }),
    outdated: thread.isOutdated,
    comments: thread.comments.nodes.map(toComment),
    reviewId:
      thread.reviewOf?.nodes[0]?.pullRequestReview?.id ??
      thread.comments.nodes[0]?.pullRequestReview?.id ??
      null,
  }));
  const reviewDecision = node.reviewDecision ? (decisions[node.reviewDecision] ?? null) : null;
  const history = node.history?.nodes ?? [];
  const closing = (node.closingIssuesReferences?.nodes ?? []).map((issue) => toLink(issue, true));
  const allReviews = node.reviews?.nodes ?? [];
  const readyAt = node.reviewEvents?.nodes.findLast(
    (each) => each.__typename === 'ReadyForReviewEvent',
  )?.createdAt;
  const approvals = (node.latestOpinionatedReviews?.nodes ?? []).filter(
    (review) => review.state === 'APPROVED',
  );
  const ownReviews = allReviews.filter((review) => review.viewerDidAuthor === true);
  // GitHub makes a review of each direct reply. It has no text and starts no thread.
  const startsThread = new Set(threads.map((thread) => thread.reviewId));
  // Many direct replies can push an older review out of `ownReviews`.
  const everyOwn = [...new Map(ownReviews.map((review) => [review.id, review])).values()];
  let before = everyOwn.length;
  for (const review of (node.ownReviews?.nodes ?? []).toReversed()) {
    // The login of the query can be the one of an earlier account.
    if (!review.viewerDidAuthor) continue;
    const index = everyOwn.findIndex(({ id }) => id === review.id);
    if (index < 0) everyOwn.splice(before, 0, review);
    else {
      everyOwn[index] = review;
      before = index;
    }
  }
  const submitted = everyOwn
    .filter((review) => review.state !== 'PENDING' && review.submittedAt)
    .map(toReview)
    .sort((a, b) => a.submittedAt - b.submittedAt);
  const viewerReviews = submitted.filter(
    ({ id, state, body }) => state !== 'commented' || body.trim() !== '' || startsThread.has(id),
  );
  return {
    kind: 'pr',
    title: node.title,
    status: {
      state,
      reviewDecision,
      checks,
      unresolvedThreads: threads.filter((thread) => !thread.resolved).length,
      fetchedAt,
      baseRefName: node.baseRefName,
      headRefName: node.headRefName,
      headRefOid: node.headRefOid ?? null,
      baseRefOid: node.baseRefOid ?? null,
      mergeCommitOid: state === 'merged' ? (node.mergeCommit?.oid ?? null) : undefined,
    },
    detail: {
      state,
      author: toUser(node.author),
      baseRefName: node.baseRefName,
      headRefName: node.headRefName,
      headRefOid: node.headRefOid ?? null,
      baseRefOid: node.baseRefOid ?? null,
      updatedAt: node.updatedAt ? Date.parse(node.updatedAt) : 0,
      ...(node.closedAt === undefined
        ? {}
        : { closedAt: node.closedAt ? Date.parse(node.closedAt) : null }),
      body: node.body ?? '',
      reviewDecision,
      approvals: approvals.length,
      approvalIds: approvals.map((review) => review.id),
      requiredApprovals: requiredApprovals(node),
      lastPushApproval: lastPushApproval(node),
      mergeable:
        node.mergeable === 'MERGEABLE'
          ? 'clean'
          : node.mergeable === 'CONFLICTING'
            ? 'conflicting'
            : 'unknown',
      conflictFiles: null,
      commits: history
        .map(({ commit }) => ({
          oid: commit.oid,
          message: commit.messageHeadline,
          author: commit.author?.user?.login ?? commit.author?.name ?? 'unknown',
          committedAt: Date.parse(commit.committedDate),
        }))
        .reverse(),
      commitCount: node.history?.totalCount ?? history.length,
      checksCommit: checksCommit?.oid ?? null,
      checksTruncated: checksCommit?.statusCheckRollup?.contexts.pageInfo?.hasNextPage === true,
      checks: contexts.map(toCheck),
      ...toConversation(node.comments),
      reviews: allReviews.filter((review) => review.body.trim() !== '').map(toReview),
      viewerReviews,
      viewerHasPendingReview: node.ownPending
        ? node.ownPending.totalCount > 0
        : ownReviews.some((review) => review.state === 'PENDING'),
      ...(node.reviewEvents
        ? {
            viewerReviewRequest: openRequest(node),
            readyAt: readyAt ? Date.parse(readyAt) : null,
          }
        : {}),
      threads,
      issues: uniqueLinks([...closing, ...mentionsIn(node.body ?? '', repo.owner, repo.repo)]),
    },
    viewerReviewIds: submitted.map(({ id }) => id),
    verdictOrder: allReviews
      .filter(
        ({ viewerDidAuthor, state }) =>
          (viewerDidAuthor && state !== 'PENDING') ||
          state === 'APPROVED' ||
          state === 'CHANGES_REQUESTED',
      )
      .map(({ id }) => id),
    emptyViewerReviewIds: submitted
      .filter(({ body, commentCount }) => !body.trim() && commentCount === 0)
      .map(({ id }) => id),
    clearedReviews: allReviews
      .filter(
        ({ state, body, lastEditedAt }) => state !== 'PENDING' && lastEditedAt && !body.trim(),
      )
      .map(toReview),
    textlessVerdicts: allReviews
      .filter(
        ({ viewerDidAuthor, body, state }) =>
          !viewerDidAuthor &&
          body.trim() === '' &&
          (state === 'APPROVED' || state === 'CHANGES_REQUESTED' || state === 'DISMISSED'),
      )
      .map(toReview)
      .map(({ id, state, author, submittedAt }) => ({ id, state, author, submittedAt })),
  };
}
