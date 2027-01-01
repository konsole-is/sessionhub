import { issueNode, prNode } from './github-answers.ts';
import {
  DescriptionChangedError,
  itemKey,
  type CodeHost,
  type HostPullRequestRow,
  type HostRepositoryPullRequests,
  type ItemRead,
  type ItemRef,
  type PullRequestForReview,
  type PullRequestRef,
  type PullRequestHead,
  type SubmitReviewInput,
} from '../src/hosts/code-host.ts';
import { toIssueSnapshot, type IssueNode } from '../src/hosts/github/issues.ts';
import { githubLinks } from '../src/hosts/github/links.ts';
import { toSnapshot, type PullRequestNode } from '../src/hosts/github/pull-requests.ts';

/** A read of the pull request of prNode, with `patch` on its node. */
export const prRead = (patch: Partial<ReturnType<typeof prNode>> = {}) =>
  toSnapshot({ ...prNode(), ...patch } as PullRequestNode, Date.now(), {
    owner: 'acme',
    repo: 'widgets',
  });
/** A read of the issue of issueNode, with the title `title`. */
export const issueRead = (title = 'Export widgets') =>
  toIssueSnapshot({ ...issueNode(), title } as IssueNode);

/** A code host that answers from `answer`, and records each read. */
export class FakeCodeHost implements CodeHost {
  readonly id = githubLinks.id;
  readonly displayName = githubLinks.displayName;
  readonly pullRequestLink = githubLinks.pullRequestLink;
  readonly issueLink = githubLinks.issueLink;
  readonly parseUrl = githubLinks.parseUrl;
  readonly parseItemUrl = githubLinks.parseItemUrl;
  readonly matchRemote = githubLinks.matchRemote;
  readonly matchFetchUrl = githubLinks.matchFetchUrl;
  readonly reads: ItemRef[][] = [];
  answer: (ref: ItemRef) => ItemRead = (ref) => (ref.kind === 'pr' ? prRead() : issueRead());
  fail: Error | null = null;

  async fetchItems(refs: ItemRef[]): Promise<Map<string, ItemRead>> {
    this.reads.push(refs);
    if (this.fail) throw this.fail;
    return new Map(refs.map((ref) => [itemKey(ref), this.answer(ref)]));
  }
  login: string | null = 'owner';
  viewer(): string | null {
    return this.login;
  }
  /** The pull requests that each `pullRequestStates` call asked for. */
  readonly stateReads: PullRequestRef[][] = [];
  async pullRequestStates(refs: PullRequestRef[]): Promise<Map<string, PullRequestHead>> {
    this.stateReads.push(refs);
    if (this.fail) throw this.fail;
    return new Map(
      refs.flatMap((ref) => {
        const read = this.answer({ ...ref, kind: 'pr' });
        return typeof read === 'object' && 'status' in read
          ? [
              [
                itemKey(ref),
                { state: read.status.state, headRefOid: read.status.headRefOid },
              ] as const,
            ]
          : [];
      }),
    );
  }
  findPullRequests(): never {
    throw new Error('not in this test');
  }
  async reply(threadId: string, body: string): Promise<string> {
    return this.post('C_posted', `reply ${threadId}: ${body}`);
  }
  private readonly posts: Array<{ id: string; write: string }> = [];
  /** The first post of each kind has the id `kind`, and each later one an id of its own. */
  private post(kind: string, write: string): string {
    this.writes.push(write);
    const id = this.posts.some((each) => each.id === kind) ? `${kind}_${this.posts.length}` : kind;
    this.posts.push({ id, write });
    if (this.loseAnswer) throw new Error('timeout');
    return id;
  }
  private findPost(write: string, held: Set<string>): string | null {
    return this.posts.findLast((each) => each.write === write && !held.has(each.id))?.id ?? null;
  }
  /** True while the host takes each comment, but its answer does not arrive. */
  loseAnswer = false;
  async findOwnReply(
    threadId: string,
    body: string,
    _since: number,
    held: Set<string>,
  ): Promise<string | null> {
    return this.findPost(`reply ${threadId}: ${body}`, held);
  }
  async findOwnComment(
    ref: ItemRef,
    body: string,
    _since: number,
    held: Set<string>,
  ): Promise<string | null> {
    return this.findPost(`comment ${itemKey(ref)}: ${body}`, held);
  }
  /** Whether the host has a commit that git cannot fetch, or the error of the question. */
  commitThere: boolean | Error = false;
  async hasCommit(): Promise<boolean> {
    if (this.commitThere instanceof Error) throw this.commitThere;
    return this.commitThere;
  }
  pendingReview = false;
  async hasPendingReview(): Promise<boolean> {
    return this.pendingReview;
  }
  async setResolved(threadId: string, resolved: boolean): Promise<void> {
    this.writes.push(`${resolved ? 'resolve' : 'unresolve'} ${threadId}`);
  }
  deleteBranch(): never {
    throw new Error('not in this test');
  }
  /** The writes that the daemon sent, in order. */
  readonly writes: string[] = [];
  async addComment(ref: ItemRef, body: string, beforeSubmit?: () => void): Promise<string> {
    beforeSubmit?.();
    return this.post('IC_posted', `comment ${itemKey(ref)}: ${body}`);
  }
  /** The log of each check, by log id. A missing id rejects as a failed download. */
  readonly logs = new Map<string, string>();
  /** The log ids that `checkLog` was asked for, in order. */
  readonly logReads: string[] = [];
  async checkLog(_slug: string, logId: string): Promise<string> {
    this.logReads.push(logId);
    const log = this.logs.get(logId);
    if (log === undefined) throw new Error(`no log ${logId}`);
    return log;
  }
  /** The pull requests that `pullRequestForReview` finds, by "slug#number". */
  readonly reviewable = new Map<string, PullRequestForReview>();
  /** The reads of `pullRequestForReview`, as "slug#number". */
  readonly reviewReads: string[] = [];
  /** The error that `pullRequestForReview` rejects with, or null. */
  reviewFail: Error | null = null;
  async pullRequestForReview(slug: string, number: number): Promise<PullRequestForReview | null> {
    this.reviewReads.push(`${slug}#${number}`);
    if (this.reviewFail) throw this.reviewFail;
    return this.reviewable.get(`${slug}#${number}`) ?? null;
  }
  /** The description of each item on the host, by key; the read's when not set. */
  readonly bodies = new Map<string, string>();
  async updateDescription(ref: ItemRef, body: string, expectedBody: string): Promise<void> {
    const key = itemKey(ref);
    const read = this.answer(ref);
    const now =
      this.bodies.get(key) ??
      (typeof read === 'object' && 'detail' in read ? read.detail.body : '');
    if (now !== expectedBody) throw new DescriptionChangedError(this.displayName);
    this.bodies.set(key, body);
  }
  /** The open pull requests of each repository, by its current slug. */
  readonly open = new Map<string, HostPullRequestRow[]>();
  /** The current slug of each renamed repository, by an old slug. */
  readonly renamed = new Map<string, string>();
  /** The slugs that each `openPullRequests` call asked for. */
  readonly openReads: string[][] = [];
  openFail: Error | null = null;
  async openPullRequests(slugs: string[]): Promise<Map<string, HostRepositoryPullRequests>> {
    this.openReads.push(slugs);
    if (this.openFail) throw this.openFail;
    return new Map(
      slugs.map((asked) => {
        const slug = this.renamed.get(asked) ?? asked;
        return [asked, { slug, pullRequests: this.open.get(slug) ?? [] }];
      }),
    );
  }
  /** The slugs that each `currentSlugs` call asked for. */
  readonly nameReads: string[][] = [];
  async currentSlugs(slugs: string[]): Promise<Map<string, string>> {
    this.nameReads.push(slugs);
    return new Map(slugs.map((asked) => [asked, this.renamed.get(asked) ?? asked]));
  }
  /** The open pull requests that ask the owner for a review. */
  requested: HostPullRequestRow[] = [];
  requestedFail: Error | null = null;
  requestedIncomplete: string | null = null;
  async reviewRequested() {
    if (this.requestedFail) throw this.requestedFail;
    return { rows: this.requested, incomplete: this.requestedIncomplete };
  }
  /** The texts of the review of the owner that nobody submitted, or null without one. */
  pendingTexts: string[] | null = null;
  async discardPending(
    _slug: string,
    _number: number,
    isOurs: (texts: string[]) => boolean,
  ): Promise<boolean> {
    if (this.pendingTexts && !isOurs(this.pendingTexts)) return false;
    this.pendingTexts = null;
    return true;
  }
  /** The reviews that `submitReview` sent, in order. */
  readonly submitted: SubmitReviewInput[] = [];
  /** The error that `submitReview` rejects with, or null. */
  submitFail: Error | null = null;
  /** What `submitReview` waits for before it answers, or null. */
  submitGate: Promise<void> | null = null;
  /** The review with replies that waits for `beforePublish`, or null. Only the owner sees it. */
  unpublished: Pick<SubmitReviewInput, 'threads' | 'replies'> | null = null;
  async submitReview({
    beforeWrite,
    beforePublish,
    checkPendingTarget,
    ...input
  }: SubmitReviewInput): Promise<string> {
    await beforeWrite?.();
    await this.submitGate;
    if (this.submitFail) throw this.submitFail;
    if (input.replies.length > 0) {
      this.unpublished = input;
      try {
        await beforePublish?.();
        await checkPendingTarget?.(this.reviewable.get(`${input.slug}#${input.number}`) ?? null);
      } finally {
        this.unpublished = null;
      }
    }
    this.submitted.push(input);
    return `PRR_${this.submitted.length}`;
  }
}
