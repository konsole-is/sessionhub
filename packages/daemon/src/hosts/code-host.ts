import type { PullRequestStatus } from '@sessionhub/protocol';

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

/** The same key for every link to one pull request, such as `.../pull/5` and `.../pull/5/files`. */
export function pullRequestKey(ref: PullRequestRef): string {
  return `${ref.host}:${ref.owner}/${ref.repo}#${ref.number}`.toLowerCase();
}

/** The `owner/repo` slug of the repository of a pull request, in lower case. */
export function slugOf(ref: PullRequestRef): string {
  return `${ref.owner}/${ref.repo}`.toLowerCase();
}

export interface ReviewComment {
  /** The host's id of the comment. */
  id: string;
  body: string;
  author: string;
  createdAt: number;
}

/** A review thread on lines of a file of a pull request. */
export interface ReviewThread {
  /** The host's id of the thread. */
  id: string;
  path: string;
  /** Lines in the new version of the file. Null when the host has no current position. */
  startLine: number | null;
  line: number | null;
  resolved: boolean;
  outdated: boolean;
  comments: ReviewComment[];
}

/** What the daemon knows of a pull request after a read. */
export interface PullRequestSnapshot {
  title: string;
  status: PullRequestStatus;
  threads: ReviewThread[];
}

/**
 * The result of a read for one pull request: its snapshot, `missing` when the host has no
 * such pull request, or the error that failed the read of this pull request alone.
 */
export type PullRequestRead = PullRequestSnapshot | 'missing' | Error;

/** A pull request whose head branch has the name that was asked for. */
export interface PullRequestCandidate {
  url: string;
  number: number;
  state: PullRequestStatus['state'];
  headRefOid: string;
  /** The owner of the repository that holds the head branch, lower case. */
  headOwner: string | null;
}

/** A branch to look for in the repository `slug` of a host. */
export interface BranchQuery {
  slug: string;
  branch: string;
}

export const queryKey = (query: BranchQuery) => `${query.slug}\0${query.branch}`;

/** What happened to a remote branch that the daemon asked a host to delete. */
export type BranchDeletion = 'deleted' | 'missing' | 'moved';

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
   * Reads the pull requests `refs`, by `pullRequestKey`. Rejects only when no pull request
   * could be read at all.
   */
  fetchPullRequests(refs: PullRequestRef[]): Promise<Map<string, PullRequestRead>>;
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
   * Deletes `branch` of the repository `slug`, only when its tip is `expectedOid`: `moved`
   * when the tip is another commit, `missing` when the branch does not exist.
   */
  deleteBranch(slug: string, branch: string, expectedOid: string): Promise<BranchDeletion>;
}
