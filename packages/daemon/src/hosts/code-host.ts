import type {
  HostReview,
  IssueDetail,
  PullRequestDetail,
  PullRequestStatus,
  ReviewCandidate,
  ReviewEvent,
  ReviewHostData,
} from '@sessionhub/protocol';

export type PullRequestState = PullRequestStatus['state'];
export type PullRequestHead = Pick<PullRequestStatus, 'state' | 'headRefOid' | 'mergeCommitOid'> &
  Partial<Pick<PullRequestStatus, 'headRefName' | 'baseRefName' | 'baseRefOid'>>;

/** A repository on a code host. `slug` is "owner/repo" in lower case. */
export interface RepoRef {
  host: string;
  slug: string;
}

/** A pull request on a code host, as its link names it. */
export interface PullRequestRef {
  host: string;
  owner: string;
  repo: string;
  number: number;
}

/**
 * A pull request or an issue on a code host. `kind` is null for a mention, such as `#5`,
 * that does not say which of the two it names.
 */
export interface ItemRef extends PullRequestRef {
  kind: 'pr' | 'issue' | null;
}

/**
 * The same key for every link to one pull request or issue, such as `.../pull/5` and
 * `.../pull/5/files`. A pull request and an issue of one repository never share a number.
 */
export function itemKey(ref: PullRequestRef): string {
  return `${ref.host}:${ref.owner}/${ref.repo}#${ref.number}`.toLowerCase();
}

/** The `owner/repo` slug of the repository of a pull request, in lower case. */
export function slugOf(ref: PullRequestRef): string {
  return `${ref.owner}/${ref.repo}`.toLowerCase();
}

/** What the daemon knows of a pull request after a read. */
export interface PullRequestSnapshot {
  kind: 'pr';
  title: string;
  /** The summary that the Overview and the Worktrees tab show. */
  status: PullRequestStatus;
  detail: PullRequestDetail;
  /**
   * The ids of every submitted review of the owner, oldest first. `detail.viewerReviews` leaves
   * out the ones that hold nothing to show, such as a direct reply.
   */
  viewerReviewIds: string[];
  /** The host reports no body and zero comments for these reviews of the owner. */
  emptyViewerReviewIds?: string[];
  clearedReviews?: HostReview[];
  verdictOrder?: string[];
  textlessVerdicts?: ReviewHostData['textlessVerdicts'];
}

/** What the daemon knows of an issue after a read. */
export interface IssueSnapshot {
  kind: 'issue';
  title: string;
  detail: IssueDetail;
}

export type ItemSnapshot = PullRequestSnapshot | IssueSnapshot;

/**
 * The result of a read for one item: its snapshot, `missing` when the host has no such
 * item, or the error that failed the read of this item alone.
 */
export type ItemRead = ItemSnapshot | 'missing' | Error;

/** The host cannot be reached at all, such as when its tool is missing or not logged in. */
export class HostUnavailableError extends Error {}

export class CommentRefusedError extends Error {}

/** The description changed on the host after the owner started to edit it. */
export class DescriptionChangedError extends Error {
  constructor(hostName: string) {
    super(
      `The description changed on ${hostName} after you started to edit it. Your text is kept: copy it, then cancel to see the new description.`,
    );
  }
}

/** The host refuses requests until `until`, because of its rate limit. */
export class RateLimitError extends Error {
  readonly until: number;

  constructor(message: string, until: number) {
    super(message);
    this.until = until;
  }
}

/** A pull request whose head branch has the name that was asked for. */
export interface PullRequestCandidate {
  url: string;
  number: number;
  state: PullRequestStatus['state'];
  headRefOid: string;
  /** The owner of the repository that holds the head branch, lower case. */
  headOwner: string | null;
}

/** An open pull request that the owner can review, as the host gives it. */
export type HostPullRequestRow = Omit<ReviewCandidate, 'repoPath'>;

/** The open pull requests of one repository, with its current "owner/repo" in lower case. */
export interface HostRepositoryPullRequests {
  slug: string;
  pullRequests: HostPullRequestRow[];
}

/** A branch to look for in the repository `slug` of a host. */
export interface BranchQuery {
  slug: string;
  branch: string;
}

export const queryKey = (query: BranchQuery) => `${query.slug}\0${query.branch}`;

/** What happened to a remote branch that the daemon asked a host to delete. */
export type BranchDeletion = 'deleted' | 'missing' | 'moved';

/** A pull request as a review session starts on it. */
export interface PullRequestForReview {
  url: string;
  title: string;
  author: string;
  baseRefName: string;
  /** The commit of the base branch that the host compares with. A merge or a close keeps it. */
  baseRefOid: string;
  headRefName: string;
  headRefOid: string;
  state: PullRequestStatus['state'];
  /** True when the owner wrote the pull request. */
  viewerIsAuthor: boolean;
  /** True when the pull request asks the owner by name for a review. */
  reviewRequested: boolean;
}

/** The text of the error that `submitReview` rejects with while the owner has a pending review. */
export const PENDING_REVIEW_TEXT =
  'You have a pending review on this pull request on GitHub. Submit or discard it there first.';

/** A host may date a comment by a clock that is ahead of or behind this machine's. */
export const CLOCK_SKEW = 60_000;

/**
 * The text of the error that `submitReview` rejects with when it cannot tell whether the host
 * published the review.
 */
export const MAY_HAVE_PUBLISHED_TEXT =
  'GitHub may have published the review. Look at the pull request on GitHub before you submit again.';

/**
 * The text of the error that `submitReview` rejects with when the host may hold a pending
 * review that the failed call made.
 */
export const PENDING_LEFT_TEXT =
  'GitHub may hold a pending review from this Submit. Delete it on GitHub before you submit again.';

/**
 * The text of the error that `submitReview` rejects with when a comment of the review was deleted
 * on the host before the host published it.
 */
export const PENDING_CHANGED_TEXT =
  'Someone deleted a comment of this review on GitHub before it went out. Nothing was published. Submit it again.';

const plain = (text: string) => text.replace(/\r\n?/g, '\n').trim();

/** Whether two texts are the same on the host, which can change the line ends of one. */
export const isSameText = (a: string, b: string) => plain(a) === plain(b);

/** Whether `held` has only texts of `sent`, and none of them more often than `sent` has it. */
export function isPartOf(held: string[], sent: string[]): boolean {
  const left = [...sent];
  return held.every((text) => {
    const index = left.findIndex((each) => isSameText(each, text));
    return index !== -1 && left.splice(index, 1).length === 1;
  });
}

export type ReviewTarget = Pick<
  PullRequestForReview,
  'state' | 'headRefOid' | 'baseRefName' | 'baseRefOid'
>;

/** One review of a pull request, as `submitReview` sends it. */
export interface SubmitReviewInput {
  /** "owner/repo". */
  slug: string;
  number: number;
  /** The head commit that the lines of `threads` belong to. */
  commit: string;
  event: ReviewEvent;
  body: string;
  /** New threads, on lines of the new side of the file. `startLine` is null for one line. */
  threads: Array<{ path: string; line: number; startLine: number | null; body: string }>;
  /** Replies to host threads, by the id of the thread. */
  replies: Array<{ threadId: string; body: string }>;
  /** Runs after the last read, before the first write. When it rejects, nothing goes out. */
  beforeWrite?: () => Promise<void>;
  /**
   * Runs in a review with replies, which takes several requests, before the one that publishes it.
   * When it rejects, nothing goes out.
   */
  beforePublish?: () => Promise<void>;
  /** Checks the target read with the last page of pending comments. Reject to stop publication. */
  checkPendingTarget?: (target: ReviewTarget | null) => Promise<void> | void;
}

/** The part of a code host that reads links and remotes. It needs no login and no network. */
export interface HostLinks {
  /** A short name, such as `github`. */
  readonly id: string;
  /** The name that people read, such as "GitHub". */
  readonly displayName: string;
  /**
   * Matches a link to a pull request of this host anywhere in a text, with the owner, the
   * repository and the number as groups 1 to 3. Has no flags.
   */
  readonly pullRequestLink: RegExp;
  /** As `pullRequestLink`, for a link to an issue. */
  readonly issueLink: RegExp;
  /** Reads a link to a pull request of this host, or null for another link. */
  parseUrl(url: string): PullRequestRef | null;
  /** Reads a link to a pull request or an issue of this host, or null for another link. */
  parseItemUrl(url: string): ItemRef | null;
  /** The repository of a git remote URL of this host, or null. */
  matchRemote(remoteUrl: string | null): RepoRef | null;
  /**
   * The repository of a remote URL that git can fetch from safely: only the plain HTTPS
   * and SSH forms of this host. Null for each other URL.
   */
  matchFetchUrl(remoteUrl: string): RepoRef | null;
}

/**
 * A service that holds repositories and pull requests, such as GitHub. The daemon reaches
 * a host only through this interface, so that a new host needs no change outside its own
 * folder and the lists of hosts.
 */
export interface CodeHost extends HostLinks {
  /**
   * Reads the full state of the pull requests and issues `refs`, by `itemKey`, in as few requests as
   * the host allows, with the older comments and reviews only when `older` is true. A ref of unknown
   * kind reads as what the host holds. Rejects with `HostUnavailableError` or `RateLimitError` when
   * the host cannot be read now, and with another error only when no item could be read at all.
   */
  fetchItems(refs: ItemRef[], older?: boolean): Promise<Map<string, ItemRead>>;
  /**
   * The state and head commit of each pull request `refs`, by `itemKey`, without its reviews, comments and
   * checks. A pull request that the host does not find gives no entry. Rejects when the host
   * cannot be read.
   */
  pullRequestStates(refs: PullRequestRef[]): Promise<Map<string, PullRequestHead>>;
  /**
   * The owner's login on this host, as the last `fetchItems` learned it, so that the daemon
   * can tell the owner's comments from other people's. Null before a read gave it.
   */
  viewer(): string | null;
  /**
   * The pull requests whose head branch is each queried branch, newest first, by
   * `queryKey`. A repository that the host does not find gives no candidates. Rejects when
   * the search fails.
   */
  findPullRequests(queries: BranchQuery[]): Promise<Map<string, PullRequestCandidate[]>>;
  /** Posts `body` as a reply in the review thread `threadId`, and resolves with the id of the new comment. */
  reply(threadId: string, body: string): Promise<string>;
  /**
   * The id of the newest comment in the review thread `threadId` with exactly this text, by
   * the owner, made at `since` or later, that is not in `held`. Null when none is.
   */
  findOwnReply(
    threadId: string,
    body: string,
    since: number,
    held: Set<string>,
  ): Promise<string | null>;
  setResolved(threadId: string, resolved: boolean): Promise<void>;
  /**
   * Replaces the description of the pull request or issue `ref` with `body`, only when its
   * description is still `expectedBody`. Rejects with `DescriptionChangedError` when it is
   * not, and changes nothing then.
   */
  updateDescription(ref: ItemRef, body: string, expectedBody: string): Promise<void>;
  /** Returns the new PR or issue comment ID. Throw in beforeSubmit to cancel after lookup, before the write. */
  addComment(ref: ItemRef, body: string, beforeSubmit?: () => void): Promise<string>;
  /** As `findOwnReply`, for the comments on the pull request `ref` itself. */
  findOwnComment(
    ref: ItemRef,
    body: string,
    since: number,
    held: Set<string>,
  ): Promise<string | null>;
  /** True when the repository of `ref` has the commit `commit`. Rejects when it cannot be read. */
  hasCommit(ref: ItemRef, commit: string): Promise<boolean>;
  /** True while the owner has a review on the pull request `ref` that is not submitted. */
  hasPendingReview(ref: ItemRef): Promise<boolean>;
  /**
   * Deletes `branch` of the repository `slug`, only when its tip is `expectedOid`: `moved`
   * when the tip is another commit, `missing` when the branch does not exist.
   */
  deleteBranch(slug: string, branch: string, expectedOid: string): Promise<BranchDeletion>;
  /**
   * The log of one check of the repository `slug`, by the `logId` of its `HostCheck`. Rejects
   * when the host cannot give it, such as for a log that expired.
   */
  checkLog(slug: string, logId: string): Promise<string>;
  /**
   * The pull request `number` of the repository `slug`, for the start of a review session.
   * Null when the host has no such pull request. Rejects when the read fails.
   */
  pullRequestForReview(slug: string, number: number): Promise<PullRequestForReview | null>;
  /**
   * The newest open pull requests of each repository `slugs`, by the slug that was asked
   * for. Each entry and each of its rows give the slug of the repository as the host names
   * it. A repository that the host gives no data for gives no entry, as does each repository
   * of a request that failed. Rejects only when every request fails. It gives at most 100 of
   * each repository, so an older one that asks the owner can come only through
   * `reviewRequested`.
   */
  openPullRequests(slugs: string[]): Promise<Map<string, HostRepositoryPullRequests>>;
  /**
   * The slug that the host uses now for each repository `slugs`, by the slug that was asked
   * for. They differ after a rename. A repository that the host does not find gives no entry.
   * Rejects when a request fails.
   */
  currentSlugs(slugs: string[]): Promise<Map<string, string>>;
  /**
   * The open pull requests, in any repository, that ask the owner for a review. `incomplete` is
   * the message of the host when it left some out, else null. Rejects when the read fails.
   */
  reviewRequested(): Promise<{ rows: HostPullRequestRow[]; incomplete: string | null }>;
  /**
   * Deletes the review of the owner on the pull request `number` of `slug` that is not submitted,
   * when `isOurs` is true for its texts. Answers whether none is left. Rejects when it cannot find
   * out.
   */
  discardPending(
    slug: string,
    number: number,
    isOurs: (texts: string[]) => boolean,
  ): Promise<boolean>;
  /**
   * Sends one review of the owner, with its threads and replies, and resolves with its id.
   * Unless it rejects with `MAY_HAVE_PUBLISHED_TEXT`, a rejection means that the host did not
   * publish the review.
   * Rejects with an `RpcError` of the code `pending_review` and the text `PENDING_REVIEW_TEXT`
   * while the owner has a review on the pull request that is not submitted. That includes a
   * review with replies into which the owner wrote before it was published: it stays on the
   * host, with what this call added. It rejects with `unavailable` and `PENDING_CHANGED_TEXT`
   * when a comment of such a review was deleted there. It resolves when
   * the answer of the host was lost but the host has the review. It rejects with the code
   * `unavailable` and the text `MAY_HAVE_PUBLISHED_TEXT` when it cannot find out. It rejects
   * with `unavailable` and `PENDING_LEFT_TEXT` when a review with replies fails and it cannot
   * check for or remove a pending review that this call may have made, unless it rejects with
   * `MAY_HAVE_PUBLISHED_TEXT`.
   */
  submitReview(input: SubmitReviewInput): Promise<string>;
}
