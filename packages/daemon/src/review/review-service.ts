import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { takesInput, withOpenQuestion } from './takes-input.ts';
import type {
  Config,
  GitView,
  HostComment,
  HostItem,
  HostState,
  IssueDetail,
  Message,
  PullRequestDetail,
  Session,
  Thread,
  WaitingEntry,
  AgentWaitingEntry,
} from '@sessionhub/protocol';
import {
  DEFAULT_AGENTS,
  isAutoFixNote,
  isGitItemUrl,
  REVIEW_QUESTION_NOTICE,
  RpcError,
} from '@sessionhub/protocol';
import { remoteUrl, repoRoot, type FetchResult } from '../git/git.ts';
import {
  CommentRefusedError,
  HostUnavailableError,
  itemKey,
  RateLimitError,
  slugOf,
  type CodeHost,
  type ItemRead,
  type PullRequestRef,
  type PullRequestSnapshot,
  type PullRequestHead,
} from '../hosts/code-host.ts';
import { repoKey } from '../hosts/links.ts';
import type { HostRegistry } from '../hosts/registry.ts';
import { checkKey, checksReran, ciResultOf, failedChecks, type CiResult } from './ci-results.ts';
import { changesRequestedText, describeChanges } from './describe-changes.ts';
import { isDue, isFinal, itemMembers, type Intervals, type ItemMember } from './items.ts';
import {
  discussionEntry,
  entryIds,
  entrySnapshot,
  hostAnswers,
  mergeStatus,
  ownReviewEntries,
  waitingEntries,
  withDiscussions,
  type DueEntry,
  type ReadMarks,
  type WaitingOptions,
} from './waiting.ts';
import { changesChanged, gitChanged, overviewChanged, type Notifier } from '../notifier.ts';
import type {
  CiResultRecord,
  HostFix,
  HostItemRecord,
  PendingComment,
  Store,
  ToldReview,
  TrackedItem,
} from '../store/store.ts';

/** How many base branches the poll fetches at the same time. */
const FETCH_CONCURRENCY = 3;

interface ReadStart {
  at: number;
  /** Orders two reads that start in the same millisecond. */
  order: number;
}

/** A fetch of one base branch, for the folders and sessions of its pull requests. */
interface BaseFetch {
  slug: string;
  branch: string;
  roots: Set<string>;
  sessionIds: Set<string>;
}

const MINUTE = 60_000;

const waitingLook = (count: number) =>
  `${count} ${count === 1 ? 'thing waits' : 'things wait'} for you in the Git tab`;
/** Whether `attention` tells of review feedback that `ref` can hold, and not of a failed check. */
const isFeedbackLook = (attention: string | null, ref: ItemMember['ref']) =>
  attention === REVIEW_QUESTION_NOTICE ||
  attention === changesRequestedText(`${ref.repo} #${ref.number}`) ||
  attention === waitingLook(Number.parseInt(attention ?? '', 10));

/** How the daemon last reached a code host. */
type HostReach = Omit<HostState, 'host' | 'hostName'>;

export interface ManualRequest {
  current(): boolean;
  beforeSubmit(): void;
  onInboxRejected(): void;
}

export interface ReviewServiceOptions {
  store: Store;
  notifier: Notifier;
  config: () => Config;
  /** The code hosts that hold the pull requests. */
  hosts: HostRegistry;
  /** Fetches the base branch `branch` of `slug`, with the origin URL of the folder `root`. Without it, the poll fetches nothing. */
  fetchBase?: (root: string, branch: string, slug: string) => Promise<FetchResult>;
  /**
   * True when the agent of the session runs and gets CI results. A check that starts to fail
   * then does not show the owning session as wanting the owner. Without it, none gets them.
   */
  getsCiResults?: (sessionId: string) => boolean;
  /**
   * True when auto-fix can reach the agent of the session. While auto-fix is on, an entry that
   * it will send there does not wait for the owner. Without it, each entry waits until it is sent.
   */
  getsAutoFix?: (sessionId: string) => boolean;
}

/** A pull request that a read found merged or closed. */
export interface EndedPullRequest {
  /** The session that owned it then. */
  sessionId: string;
  ref: PullRequestRef;
}

/** What the session that owns a pull request does not know about it yet. */
export interface PullRequestNews {
  sessionId: string;
  key: string;
  ref: PullRequestRef;
  /** 'partly approved' means that the review still needs something else. */
  event: 'merged' | 'closed' | 'approved' | 'partly approved';
  version: string | null;
  newApprovalIds?: string[];
  /** What the session knows once it hears this, null for the end of the pull request. */
  told: ToldReview | null;
}

export function sameNews(a: PullRequestNews, b: PullRequestNews): boolean {
  return (
    a.key === b.key &&
    a.sessionId === b.sessionId &&
    a.event === b.event &&
    a.version === b.version &&
    a.told?.approved === b.told?.approved &&
    isDeepStrictEqual(a.newApprovalIds, b.newApprovalIds)
  );
}

const newsVersionKey = (key: string) => 'pr-news-version:' + key;
const approvalVersionsKey = (key: string) => 'pr-approval-versions:' + key;

const reviewOf = (detail: PullRequestDetail): ToldReview => ({
  approvalIds: detail.approvalIds ?? [],
  approved: detail.reviewDecision === 'approved',
});

const hasCompleteApproval = ({ reviewDecision, approvalIds }: PullRequestDetail) =>
  reviewDecision === 'approved' || (reviewDecision === null && !!approvalIds?.length);

/** A CI result that waits to be sent to the session that owns its pull request. */
export interface DueCiResult {
  sessionId: string;
  key: string;
  ref: PullRequestRef;
  record: CiResultRecord;
  result: CiResult;
  version: string;
}

/** What the store and the settings hold about the feedback on every item, by item key. */
interface StoredFeedback extends Pick<WaitingOptions, 'waits' | 'waitingBots' | 'botReviewsFrom'> {
  marks: ReturnType<Store['hostItemMarks']>;
  fixes: ReturnType<Store['hostFixes']>;
  sent: ReturnType<Store['hostSends']>;
  /** Also holds the entries that waited when auto-fix was turned on. */
  sentOrSkipped: ReturnType<Store['hostSends']>;
  discussions: ReturnType<Store['hostDiscussions']>;
  discussionWaits: ReturnType<Store['discussionWaits']>;
  questions: ReturnType<Store['hostQuestions']>;
  ownReviewsFrom: number;
}

/**
 * Reads the pull requests and issues that sessions work on from their code hosts, keeps
 * the reads in the store, keeps the status of pull request artifacts current, and mirrors
 * their review threads into sessionhub threads.
 */
export class ReviewService {
  private readonly store: Store;
  private readonly notifier: Notifier;
  private readonly config: () => Config;
  private readonly hosts: HostRegistry;
  private readonly fetchBase: (root: string, branch: string, slug: string) => Promise<FetchResult>;
  private readonly getsCiResults: (sessionId: string) => boolean;
  private readonly getsAutoFix: (sessionId: string) => boolean;
  /**
   * Only a successful read in this run gives a start time for delivery.
   * A missing item still supersedes older reads.
   */
  private readonly readThisRun = new Map<string, { order: number; at?: number }>();
  private readsStarted = 0;
  /** How many reads of an item are stored and still copy their review threads, by item key. */
  private readonly copying = new Map<string, number>();
  /** The pull requests that merged or closed since the last takeEndedCi. */
  private endedCi: EndedPullRequest[] = [];
  private timer: NodeJS.Timeout | null = null;
  /** The poll that runs now. */
  private polling: Promise<void> | null = null;
  /** The base fetches that wait for a free slot. */
  private readonly fetchQueue: Array<[string, BaseFetch]> = [];
  /** The keys of the base fetches that wait or run, so that a poll adds no second one. */
  private readonly fetchKeys = new Set<string>();
  /** The base fetches that run now. */
  private readonly fetching = new Set<Promise<void>>();
  /** How the daemon last reached each code host, by host id. */
  private readonly reach = new Map<string, HostReach>();
  /** The owner's login on each code host, by host id. */
  private readonly viewers = new Map<string, string>();
  /** Messages whose post to the code host has not returned yet. */
  private readonly posting = new Set<number>();
  private readonly manualRequests = new Set<{
    key: string;
    ref: string;
    closed: boolean;
    provisional: boolean;
  }>();
  /**
   * Messages whose post failed, which the code host may still have taken, as after a timeout, with
   * the time the first post started.
   */
  private readonly uncertain = new Map<number, number>();

  constructor(options: ReviewServiceOptions) {
    this.store = options.store;
    this.notifier = options.notifier;
    this.config = options.config;
    this.hosts = options.hosts;
    this.fetchBase = options.fetchBase ?? (async () => 'skipped');
    // Bot reviews did not wait before this value existed, so those already on an item were
    // never read by the owner. Without it, an update would make them all wait, and auto-fix
    // would send them all.
    if (this.store.value('botReviewsFrom') === null)
      this.store.setValue('botReviewsFrom', String(Date.now()));
    // Likewise for the reviews of the owner, which auto-fix left out before this value existed.
    if (this.store.value('ownReviewsFrom') === null)
      this.store.setValue('ownReviewsFrom', String(Date.now()));
    this.getsCiResults = options.getsCiResults ?? (() => false);
    this.getsAutoFix = options.getsAutoFix ?? (() => false);
  }

  start(): void {
    this.timer = setInterval(() => void this.poll(false), MINUTE);
    void this.poll(false);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Reads every pull request and issue that is due, or all of them when `force` is true,
   * of every session or of the session `sessionId` alone. A host that limits the request
   * rate is not asked again before the time it gave, also when `force` is true.
   */
  async poll(force: boolean, sessionId?: string): Promise<void> {
    if (!this.config().hosts.github.enabled || this.polling) return;
    this.polling = this.readItems(force, sessionId).finally(() => {
      this.polling = null;
    });
    await this.polling;
  }

  /** Current heads by itemKey. Unreachable or rate-limited hosts leave no entries. */
  async readPullRequestHeads(refs: PullRequestRef[]) {
    const heads = new Map<string, PullRequestHead>();
    if (!this.config().hosts.github.enabled) return heads;
    await Promise.all(
      [...Map.groupBy(refs, (ref) => ref.host)].map(async ([hostId, asked]) => {
        const host = this.hosts.get(hostId);
        const until = this.reach.get(hostId)?.rateLimitedUntil;
        if (!host || (until && until > Date.now())) return;
        try {
          for (const [key, head] of await host.pullRequestStates(asked)) heads.set(key, head);
        } catch (error) {
          if (error instanceof RateLimitError) {
            this.unreachable(host, error);
            for (const id of this.sessionsOn(hostId)) gitChanged(this.notifier, this.store, id);
            return;
          }
          process.stderr.write(
            `${host.displayName} read of pull request states failed: ${(error as Error).message}\n`,
          );
        }
      }),
    );
    return heads;
  }

  /**
   * The state that the code host gives now for each pull request of the session `sessionId`
   * without a confirmed merge ID, by URL. A pull request whose host cannot
   * be read gives no entry. A rate limit of the host holds for this read and for the polls. When
   * a state is new, a poll of the session starts in the background.
   */
  async pullRequestStates(sessionId: string): Promise<Map<string, PullRequestHead>> {
    const states = new Map<string, PullRequestHead>();
    if (!this.config().hosts.github.enabled) return states;
    const open = this.store.trackedPullRequests().flatMap((tracked) => {
      const ref = tracked.sessionId === sessionId ? this.hosts.parseUrl(tracked.url) : null;
      const last = tracked.pr?.state ?? null;
      return ref && (last !== 'merged' || !tracked.pr?.mergeCommitOid)
        ? [{ url: tracked.url, ref, last }]
        : [];
    });
    let changed = false;
    const found = await this.readPullRequestHeads(open.map(({ ref }) => ref));
    for (const { url, ref, last } of open) {
      const snapshot = found.get(itemKey(ref));
      if (!snapshot) continue;
      states.set(url, snapshot);
      if (snapshot.state !== last) changed = true;
    }
    for (const artifact of this.store.artifactsOf([sessionId])) {
      const pr = artifact.pr;
      if (pr?.state !== 'merged' || pr.mergeCommitOid || !artifact.url) continue;
      const fresh = states.get(artifact.url);
      if (fresh?.state !== 'merged' || !fresh.mergeCommitOid || !fresh.headRefOid) continue;
      this.store.setPullRequest(artifact.id, artifact.title, {
        ...pr,
        headRefOid: fresh.headRefOid,
        baseRefOid: fresh.baseRefOid ?? pr.baseRefOid,
        mergeCommitOid: fresh.mergeCommitOid,
        headRefName: fresh.headRefName ?? pr.headRefName,
        baseRefName: fresh.baseRefName ?? pr.baseRefName,
      });
    }
    // The poll stores the states, because it reports a merge when the stored state changes.
    if (changed) void this.pollAfterCurrent(sessionId);
    return states;
  }

  /** The items of the archived sessions that a project still names. */
  private archivedMembers(rows: ReadonlyMap<string, HostItemRecord>) {
    return itemMembers(this.store.archivedProjectItems(), rows, (url) =>
      this.hosts.parseItemUrl(url),
    );
  }

  /**
   * The items that the poll reads. `tracked` are those of `itemMembers`. `archived` are those
   * that only archived sessions of a project have: they are linked items, which raise no alert,
   * because nobody answers their feedback. Deletes what the store keeps of any other item, and
   * the feedback state from before the archive.
   */
  private currentItems(rows: ReadonlyMap<string, HostItemRecord>) {
    const { members: tracked, keep } = itemMembers(this.store.trackedItems(), rows, (url) =>
      this.hosts.parseItemUrl(url),
    );
    const history = this.archivedMembers(rows);
    // Only a session that registers an item sets baselined, and the reset clears it. So the
    // owner can discuss an item that a live pull request still names, and the next poll keeps it.
    const leftByArchive = (key: string) =>
      rows.get(key)?.baselined === true &&
      history.members.get(key)?.linkedOnly === false &&
      tracked.get(key)?.linkedOnly !== false;
    const kept = new Set([...keep].filter((key) => !leftByArchive(key)));
    for (const key of rows.keys()) {
      if (kept.has(key)) continue;
      this.store.setValue(newsVersionKey(key), null);
      this.store.setValue(approvalVersionsKey(key), null);
    }
    this.store.keepHostItems(kept, history.keep);
    const archived = [...history.members.values()]
      .filter((member) => !tracked.has(member.key))
      .map((member) => ({ ...member, linkedOnly: true, artifacts: [] }));
    return { tracked, archived, viewers: (member: ItemMember) => this.viewersOf(member, history) };
  }

  /**
   * The sessions whose Git view shows the item. A project still shows it for its archived
   * sessions, so they are among them.
   */
  private viewersOf(
    { key, sessions }: ItemMember,
    history = this.archivedMembers(this.store.hostItems()),
  ): string[] {
    return [...sessions.keys(), ...(history.members.get(key)?.sessions.keys() ?? [])];
  }

  /**
   * Forgets the feedback of the items that no session tracks any more. A session that tracks
   * one later starts with nothing that waits. Call it after a session is archived.
   */
  sessionArchived(): void {
    this.currentItems(this.store.hostItems());
  }

  /**
   * The item as it is now, when a session that registered it was archived after `member` was
   * made. Null when no session has it any more.
   */
  private afterArchives(member: ItemMember): ItemMember | null {
    const archived = (id: string) => this.store.getSession(id)?.state === 'archived';
    if (member.linkedOnly || ![...member.sessions.keys()].some(archived)) return member;
    const items = this.currentItems(this.store.hostItems());
    return (
      items.tracked.get(member.key) ?? items.archived.find(({ key }) => key === member.key) ?? null
    );
  }

  /** The sessions whose Git view shows a pull request or an issue of the host. */
  private sessionsOn(hostId: string): Set<string> {
    const rows = this.store.hostItems();
    const { members } = itemMembers(this.store.trackedItems(), rows, (url) =>
      this.hosts.parseItemUrl(url),
    );
    const all = [...members.values(), ...this.archivedMembers(rows).members.values()];
    const onHost = all.filter((member) => member.ref.host === hostId);
    return new Set(onHost.flatMap((member) => [...member.sessions.keys()]));
  }

  /** Polls the session with a read that starts after this call, also while another poll runs. */
  async pollAfterCurrent(sessionId: string): Promise<void> {
    while (this.polling) await this.polling;
    await this.poll(true, sessionId);
  }

  private async readItems(force: boolean, sessionId?: string): Promise<void> {
    const fetches = new Map<string, BaseFetch>();
    const touched = new Set<string>();
    try {
      const now = Date.now();
      const rows = this.store.hostItems();
      const { tracked, archived, viewers } = this.currentItems(rows);
      for (const id of this.uncertain.keys()) {
        if (this.store.getMessage(id)?.postedToHost !== false) this.uncertain.delete(id);
      }
      const intervals = {
        liveMinutes: this.config().hosts.github.liveIntervalMinutes,
        idleMinutes: this.config().hosts.github.idleIntervalMinutes,
      };
      const live = (id: string) => {
        const session = this.store.getSession(id);
        return session !== null && session.state !== 'ended';
      };
      const idle = { ...intervals, liveMinutes: intervals.idleMinutes };
      const dueAt = (times: Intervals) => (member: ItemMember) =>
        (!sessionId || member.sessions.has(sessionId)) &&
        (force || isDue(member, rows.get(member.key), now, times, live));
      // Nobody waits for the checks of an archived session, so they do not speed up its reads.
      const due = [
        ...[...tracked.values()].filter(dueAt(intervals)),
        ...archived.filter(dueAt(idle)),
      ];
      for (const [hostId, hostMembers] of Map.groupBy(due, (member) => member.ref.host)) {
        const host = this.hosts.get(hostId);
        const until = this.reach.get(hostId)?.rateLimitedUntil;
        if (!host || (until && until > now)) continue;
        const before = JSON.stringify({ ...this.reach.get(hostId), readAt: null });
        let reads = new Map<string, ItemRead>();
        const start = this.startRead();
        try {
          reads = await host.fetchItems(hostMembers.map((member) => member.ref));
        } catch (error) {
          this.unreachable(host, error as Error);
        }
        const viewer = host.viewer();
        if (viewer) this.viewers.set(hostId, viewer);
        let blocked: Error | null = null;
        for (const member of reads.size > 0 ? hostMembers : []) {
          const read = reads.get(member.key);
          if (read instanceof HostUnavailableError || read instanceof RateLimitError) {
            blocked = read;
            continue;
          }
          try {
            if (await this.keepRead(host, member, read, start, fetches))
              for (const id of viewers(member)) touched.add(id);
          } catch (error) {
            if (rows.get(member.key)?.error !== (error as Error).message)
              for (const id of viewers(member)) touched.add(id);
            process.stderr.write(
              `${host.displayName} update of ${member.url} failed: ${(error as Error).message}\n`,
            );
          }
        }
        if (blocked) this.unreachable(host, blocked);
        else if (reads.size > 0) {
          // The poll starts only without a limit, so a limit that still holds is from a state
          // read that ran at the same time.
          const limit = this.reach.get(hostId)?.rateLimitedUntil ?? null;
          const readAt = Date.now();
          this.reach.set(hostId, {
            error: null,
            rateLimitedUntil: limit !== null && limit > readAt ? limit : null,
            readAt,
          });
        }
        // A change of how the host is reached shows in the Git tab of each of its sessions.
        if (JSON.stringify({ ...this.reach.get(hostId), readAt: null }) !== before)
          for (const member of [...tracked.values(), ...archived])
            if (member.ref.host === hostId) for (const id of viewers(member)) touched.add(id);
      }
    } catch (error) {
      process.stderr.write(`pull request poll failed: ${(error as Error).message}\n`);
    }
    for (const id of touched) gitChanged(this.notifier, this.store, id);
    // What asShown gives follows the reads.
    if (touched.size > 0) this.notifier.changed('sessions');
    this.askOwners();
    // The Changes view diffs against the base branch, so keep it current: a merge of an
    // earlier pull request then shows up without a manual fetch.
    this.fetchBases(fetches);
  }

  /** Records why `host` cannot be read now. */
  private unreachable(host: CodeHost, error: Error): void {
    const reach = this.reach.get(host.id) ?? { error: null, rateLimitedUntil: null, readAt: null };
    if (error instanceof RateLimitError) {
      this.reach.set(host.id, { ...reach, rateLimitedUntil: error.until });
      process.stderr.write(
        `${host.displayName} limits requests until ${new Date(error.until).toISOString()}\n`,
      );
    } else {
      this.reach.set(host.id, { ...reach, error: error.message });
      process.stderr.write(`${host.displayName} poll failed: ${error.message}\n`);
    }
  }

  private startRead(): ReadStart {
    return { at: Date.now(), order: ++this.readsStarted };
  }

  /**
   * Keeps one read of an item in the store, and resolves with whether the Git tab shows
   * something new. A read that the host answered always does, because the tab shows the
   * time of the last read. A pull request with
   * artifacts also updates their status and mirrors its review threads. Rejects, after it
   * keeps the error, when the read failed. `start` is the start of the request.
   */
  private async keepRead(
    host: CodeHost,
    asked: ItemMember,
    read: ItemRead | undefined,
    start: ReadStart,
    fetches: Map<string, BaseFetch>,
  ): Promise<boolean> {
    // A session can be archived while the host answers.
    const member = this.afterArchives(asked);
    if (!member) return false;
    // Reads can overlap, and one that started earlier can end later.
    if (start.order < (this.readThisRun.get(member.key)?.order ?? 0)) return false;
    const previous = this.store.hostItems().get(member.key);
    if (read === 'missing') {
      this.readThisRun.set(member.key, { order: start.order });
      this.store.setHostItemMissing(member.key, Date.now());
      return previous?.missingAt == null;
    }
    if (read === undefined || read instanceof Error) {
      const error = read ?? new Error(`${host.displayName} gave no answer`);
      this.store.setHostItemError(member.key, error.message);
      throw error;
    }
    const viewer = this.viewers.get(host.id);
    const marks = new Map(this.store.hostItemMarks().get(member.key));
    const stored = this.storedFeedback();
    const feedback = waitingOptions(member.key, stored);
    const options = { ...feedback, sent: new Set(feedback.sent) };
    const waitingBefore =
      viewer && previous?.baselined && previous.detail
        ? waitingEntries(previous.detail, viewer, marks, options)
        : [];
    // Auto-fix sent or skipped the stored text. The host can return an edit with
    // the same timestamp.
    const edited = (id: string) => {
      this.store.removeHostSend(member.key, id);
      // A fix answered the earlier text.
      this.store.removeHostFix(member.key, id);
      this.store.clearHostItemMark(member.key, id);
      marks.delete(id);
      options.sent.delete(id);
    };
    const checkComments = (before: HostComment[], after: HostComment[]) => {
      const prior = new Map(before.map((comment) => [comment.id, comment]));
      for (const comment of after) {
        const old = prior.get(comment.id);
        if (old && (old.editedAt !== comment.editedAt || old.body !== comment.body))
          edited(comment.id);
      }
    };
    const previousDetail = previous?.detail;
    if (previousDetail) checkComments(previousDetail.comments, read.detail.comments);
    if (read.kind === 'pr' && previousDetail && 'reviews' in previousDetail) {
      checkComments(
        previousDetail.threads.flatMap((t) => t.comments),
        read.detail.threads.flatMap((t) => t.comments),
      );
      const prior = new Map(previousDetail.reviews.map((review) => [review.id, review.body]));
      for (const review of read.detail.reviews) {
        if (prior.has(review.id) && prior.get(review.id) !== review.body) edited(review.id);
      }
    }
    if (viewer && previous?.detail && read.kind === 'pr') {
      const questions = this.store.answerableQuestions().get(member.key);
      if (questions?.size) {
        const answers = (detail: PullRequestDetail | IssueDetail) =>
          hostAnswers(detail, viewer, questions, (ref, c) => this.postedHere(ref, c));
        const latest = answers(read.detail);
        for (const old of answers(previous.detail)) {
          const current = latest.find((entry) => entry.id === old.id);
          if (current && current.answer?.text !== old.answer?.text)
            this.store.removeHostSend(member.key, old.id);
        }
      }
      // An entry holds each comment since the last answer, and only the last one names it.
      const latest = this.ownEntries(read.detail, viewer, stored);
      for (const old of this.ownEntries(previous.detail, viewer, stored)) {
        const current = latest.find((entry) => entry.id === old.id);
        if (current && current.own?.text !== old.own?.text) edited(old.id);
      }
    }
    if (read.kind === 'pr' && read.detail.mergeable === 'clean') {
      // A future conflict is new, even if the owner is still discussing the previous one.
      this.store.clearHostItemMark(member.key, 'conflict');
      this.store.removeHostSend(member.key, 'conflict');
      if (!this.store.hasDiscussion(member.key, 'conflict'))
        this.store.clearHostQuestion(member.key, 'conflict');
      this.store.removeHostAlert(member.key, 'entry:conflict:conflict');
    }
    this.store.saveHostItem(member.key, {
      kind: read.kind,
      title: read.title,
      detail: retainDiscussions(read.detail, previous?.detail, options.discussions),
      fetchedAt: Date.now(),
      final: isFinal(read.detail),
    });
    if (viewer && !member.linkedOnly) {
      if (!previous?.baselined) {
        // What exists at the first read counts as read, so that an old pull request does
        // not fill the counts.
        this.store.baselineHostItem(member.key, entryIds(read.detail), Date.now());
      } else {
        const seen = new Set(waitingBefore.map((entry) => `${entry.kind}:${entry.id}`));
        const fresh = waitingEntries(read.detail, viewer, marks, options).filter(
          (entry) => !seen.has(`${entry.kind}:${entry.id}`),
        );
        if (fresh.length > 0) {
          const forAgent = this.autoFixReaches(member.ownerSessionId);
          this.store.addActivity(
            member.ownerSessionId,
            describeWaiting(fresh, `${member.ref.repo} #${member.ref.number}`, forAgent),
            forAgent ? 'info' : 'attention',
          );
        }
      }
    }
    this.readThisRun.set(member.key, start);
    if (read.kind === 'pr' && !member.linkedOnly) this.keepCiResult(member, previous, read.detail);
    if (read.kind === 'pr' && member.artifacts.length > 0) {
      this.copying.set(member.key, (this.copying.get(member.key) ?? 0) + 1);
      try {
        for (const entry of member.artifacts) this.apply(entry, member, read);
        await this.mirror(
          member.artifacts.map((entry) => entry.sessionId),
          member.ref,
          member.url,
          read,
          fetches,
          () => this.readThisRun.get(member.key) === start,
        );
      } finally {
        const left = this.copying.get(member.key)! - 1;
        if (left > 0) this.copying.set(member.key, left);
        else this.copying.delete(member.key);
      }
    }
    return true;
  }

  /**
   * The pull requests and issues of the session `sessionId` and of its child sessions,
   * and how the daemon reaches their code hosts.
   */
  gitView(sessionId: string): GitView {
    const session = this.store.getSession(sessionId);
    if (!session) throw new RpcError(`no session ${sessionId}`, 'not_found');
    const archived = session.state === 'archived';
    const tree = new Set([sessionId, ...this.store.descendantsOf(sessionId).map((s) => s.id)]);
    const rows = this.store.hostItems();
    const stored = this.storedFeedback();
    const { members, entriesOf } = archived
      ? this.archivedMembers(rows)
      : itemMembers(this.store.trackedItems(), rows, (url) => this.hosts.parseItemUrl(url));
    const items: HostItem[] = [];
    for (const member of members.values()) {
      const sessionIds = [...member.sessions.keys()].filter((id) => tree.has(id));
      if (sessionIds.length === 0) continue;
      const row = rows.get(member.key);
      if (row?.kind === 'pr' && member.linkedOnly) continue;
      const kind = row?.kind ?? (member.ref.kind === 'pr' ? 'pr' : 'issue');
      const entries = (entriesOf.get(member.key) ?? []).filter((entry) =>
        tree.has(entry.sessionId),
      );
      const main = entries.filter((entry) => isGitItemUrl(entry.url));
      const candidates = main.length ? main : entries;
      const registered = candidates.find((entry) => entry.sessionId === sessionId) ?? candidates[0];
      const { waiting, withAgent } = archived
        ? { waiting: [], withAgent: [] }
        : this.openEntries(member, row, stored);
      items.push({
        key: member.key,
        url: member.url,
        ...(registered && { registration: { url: registered.url, title: registered.title } }),
        host: member.ref.host,
        hostName: this.hosts.get(member.ref)?.displayName ?? member.ref.host,
        repo: `${member.ref.owner}/${member.ref.repo}`,
        number: member.ref.number,
        kind,
        title: row?.title ?? '',
        ownerSessionId: member.ownerSessionId,
        sessionIds,
        linkedOnly: member.linkedOnly,
        fetchedAt: row?.fetchedAt ?? null,
        error: row?.error ?? null,
        pullRequest: kind === 'pr' ? ((row?.detail as PullRequestDetail | null) ?? null) : null,
        pullRequestStatus: archived
          ? null
          : (member.artifacts.find((a) => tree.has(a.sessionId) && a.pr)?.pr ?? null),
        issue: kind === 'issue' ? ((row?.detail as IssueDetail | null) ?? null) : null,
        waiting,
        withAgent,
        autoFixed: (stored.fixes.get(member.key) ?? [])
          .filter(
            (fix) =>
              fix.reviewedAt === null &&
              fix.reopenedAt === null &&
              !stored.discussions.get(member.key)?.has(fix.threadId ?? fix.entryId),
          )
          .map((fix) => ({ id: fix.entryId, threadId: fix.threadId, at: fix.fixedAt })),
        mergeStatus:
          kind === 'pr' && row?.detail ? mergeStatus(row.detail as PullRequestDetail) : null,
      });
    }
    items.sort(
      (a, b) =>
        Number(a.linkedOnly) - Number(b.linkedOnly) ||
        members.get(b.key)!.addedAt - members.get(a.key)!.addedAt,
    );
    const enabled = this.config().hosts.github.enabled;
    const hosts = [...new Set(items.map((item) => item.host))].map((id): HostState => {
      const hostName = this.hosts.get(id)?.displayName ?? id;
      const reach = this.reach.get(id) ?? { error: null, rateLimitedUntil: null, readAt: null };
      return {
        host: id,
        hostName,
        ...reach,
        error: enabled ? reach.error : `Reading ${hostName} is turned off in Settings.`,
      };
    });
    const comments = items.flatMap((item) => [
      ...(item.issue?.comments ?? item.pullRequest?.comments ?? []),
      ...(item.pullRequest?.threads.flatMap((thread) => thread.comments) ?? []),
    ]);
    const replies = this.store.postedAgentReplies(comments.map((comment) => comment.id));
    const label = (comment: HostComment): HostComment => {
      const reply = replies.get(comment.id);
      return reply
        ? { ...comment, agentLabel: agentLabel(reply.agent, reply.requestedBy) }
        : comment;
    };
    const labeled = items.map((item) => ({
      ...item,
      issue: item.issue && { ...item.issue, comments: item.issue.comments.map(label) },
      pullRequest: item.pullRequest && {
        ...item.pullRequest,
        comments: item.pullRequest.comments.map(label),
        threads: item.pullRequest.threads.map((thread) => ({
          ...thread,
          comments: thread.comments.map(label),
        })),
      },
    }));
    return { items: labeled, hosts, threads: this.askedThreads(tree, sessionId, labeled) };
  }

  /** Resolves once no base fetch waits or runs. */
  async baseFetches(): Promise<void> {
    while (this.fetching.size > 0) await Promise.all(this.fetching);
  }

  private apply(tracked: TrackedItem, member: ItemMember, snapshot: PullRequestSnapshot): void {
    const { ref } = member;
    const name = `${ref.repo} #${ref.number}`;
    // The owning session hears of failed checks from the CI result, so the owner need not.
    const toldByCi =
      tracked.sessionId === member.ownerSessionId &&
      this.tellsCi(tracked.sessionId, snapshot.detail);
    // Auto-fix sends the review that requests the changes, unless the owner turned comments off.
    const toldByAutoFix =
      tracked.sessionId === member.ownerSessionId &&
      this.config().reviews.waits.comments &&
      this.autoFixReaches(tracked.sessionId);
    const ownedByChild = !!member.artifacts
      .find((entry) => entry.sessionId === member.ownerSessionId)
      ?.ancestorIds.includes(tracked.sessionId);
    for (const event of describeChanges(name, tracked.pr, snapshot.status)) {
      this.store.addActivity(tracked.sessionId, event.text, event.tone);
      if (event.attention && !ownedByChild && !(event.checks ? toldByCi : toldByAutoFix))
        this.askOwner(tracked.sessionId, event.text);
    }
    this.store.setPullRequest(tracked.id, `#${ref.number} · ${snapshot.title}`, snapshot.status);
    overviewChanged(this.notifier, this.store, tracked.sessionId);
    changesChanged(this.notifier, this.store, tracked.sessionId);
    this.notifier.changed('sessions');
  }

  /**
   * Records the CI result that the read `detail` of a pull request finds, as due, and drops a
   * due result that is no longer worth sending: the pull request merged or closed, or its head
   * moved to another commit.
   */
  private keepCiResult(
    member: ItemMember,
    previous: HostItemRecord | undefined,
    detail: PullRequestDetail,
  ): void {
    const before = previous?.kind === 'pr' ? (previous.detail as PullRequestDetail | null) : null;
    this.keepTold(member, before, detail);
    const known = this.store.ciResult(member.key);
    if (isFinal(detail)) {
      if (known?.status === 'due') this.store.setCiResultStatus(member.key, 'dropped');
      // Logs saved before the setting was turned off are deleted too.
      if (!isFinal(before))
        this.endedCi.push({ sessionId: member.ownerSessionId, ref: member.ref });
      return;
    }
    if (known && known.commit === detail.checksCommit) this.forgetReruns(known, detail);
    if (!this.config().reviews.ciResults) return;
    if (known?.status === 'due' && known.commit !== detail.headRefOid)
      this.store.setCiResultStatus(member.key, 'dropped');
    // A rerun on the same commit is news also when it ends the same way.
    const reran = !!known && known.commit === detail.headRefOid && checksReran(before, detail);
    if (reran) this.store.removeCiResult(member.key);
    // The next read confirms the result of the rerun.
    const result = reran ? null : ciResultOf(before, detail);
    if (result)
      this.store.recordCiResult(member.key, result.commit, result.outcome, 'due', Date.now());
    const now = this.store.ciResult(member.key);
    if (now?.status === 'due')
      this.store.setCiResultConfirmed(
        member.key,
        result?.commit === now.commit && result.outcome === now.outcome,
      );
  }

  /**
   * Forgets that the agent was told of a check that runs again or passes in the read `detail`
   * of the same commit. When it fails after that, the failure is new, also when the check
   * keeps its page.
   */
  private forgetReruns(record: CiResultRecord, detail: PullRequestDetail): void {
    const { told } = record;
    if (!told) return;
    const over = new Set(detail.checks.filter(({ state }) => state !== 'failed').map(checkKey));
    const checks = told.checks.filter((key) => !over.has(key));
    if (checks.length < told.checks.length)
      this.store.setCiResultStatus(record.key, 'sent', record, { ...told, checks });
  }

  /**
   * Returns confirmed results with their owning session. A missing PR blocks new sends
   * but allows acknowledgments for the last known checks. Unconfirmed results stay
   * due. Results without an owning session are dropped.
   */
  ciDue(phase: 'send' | 'acknowledge' = 'send'): DueCiResult[] {
    const rows = this.store.hostItems();
    const { members } = itemMembers(this.store.trackedItems(), rows, (url) =>
      this.hosts.parseItemUrl(url),
    );
    const due: DueCiResult[] = [];
    for (const record of this.store.dueCiResults()) {
      // A result from before a restart waits for a new read: the head can have moved meanwhile.
      const missing = phase === 'acknowledge' && rows.get(record.key)?.missingAt != null;
      if (!record.confirmed || (!missing && !this.hasReadItem(record.key))) continue;
      const member = members.get(record.key);
      if (!member || member.linkedOnly) {
        this.store.setCiResultStatus(record.key, 'dropped');
        continue;
      }
      const detail = rows.get(record.key)?.detail as PullRequestDetail | null | undefined;
      if (!detail) continue;
      const result = ciResultOf(detail, detail);
      if (result?.commit !== record.commit || result.outcome !== record.outcome) continue;
      const checks = detail.checks
        .map(({ name, state, url, logId }) => JSON.stringify([name, state, url, logId]))
        .sort();
      due.push({
        sessionId: member.ownerSessionId,
        key: record.key,
        ref: member.ref,
        record,
        result,
        version: JSON.stringify([result.commit, checks]),
      });
    }
    return due;
  }

  /**
   * Records the current CI result of each pull request that a session owns as dropped, so that
   * only later results are sent. A stored read that does not name the commit of its checks
   * counts as a read of its head commit.
   */
  baselineCi(): void {
    const rows = this.store.hostItems();
    const { members } = itemMembers(this.store.trackedItems(), rows, (url) =>
      this.hosts.parseItemUrl(url),
    );
    for (const member of members.values()) {
      const row = rows.get(member.key);
      if (member.linkedOnly || row?.kind !== 'pr' || !row.detail) continue;
      const stored = row.detail as PullRequestDetail;
      const detail = { ...stored, checksCommit: stored.checksCommit ?? stored.headRefOid };
      const result = ciResultOf(detail, detail);
      if (!result) continue;
      const fresh = this.store.recordCiResult(
        member.key,
        result.commit,
        result.outcome,
        'dropped',
        Date.now(),
      );
      if (!fresh && this.store.ciResult(member.key)?.status === 'due')
        this.store.setCiResultStatus(member.key, 'dropped');
    }
  }

  ciTooLong({ sessionId, ref, record, key, result }: DueCiResult): void {
    this.store.setCiResultStatus(key, 'dropped', record);
    const text = `Checks on #${ref.number} ${result.outcome}. The result was too long for Gemini.`;
    this.store.addActivity(sessionId, text, 'attention');
    if (result.outcome === 'failed') this.askOwner(sessionId, text);
    overviewChanged(this.notifier, this.store, sessionId);
  }

  /**
   * The pull requests that reads found merged or closed since the last call, each once, with
   * the session that owned it then. Forgotten when the daemon stops.
   */
  takeEndedCi(): EndedPullRequest[] {
    const ended = this.endedCi;
    this.endedCi = [];
    return ended;
  }

  private approvalVersions(key: string) {
    return new Map<string, string>(JSON.parse(this.store.value(approvalVersionsKey(key)) ?? '[]'));
  }

  /**
   * Keeps what the owning session knows of a pull request in step with the read `detail`.
   * On the first read, only a merge or closure can be news.
   * An approval that is gone can be news again when it returns.
   */
  private keepTold(
    member: ItemMember,
    before: PullRequestDetail | null,
    detail: PullRequestDetail,
  ): void {
    const told = this.store.toldReview(member.key);
    if (!told) {
      const wasOpen = before && !isFinal(before);
      const first = wasOpen && (before.approvalIds || isFinal(detail)) ? before : detail;
      if (!isFinal(first)) this.store.setToldReview(member.key, reviewOf(first));
      // The clock of the code host can differ from this one.
      else if (!before && detail.updatedAt > member.addedAt - MINUTE)
        this.store.setToldReview(member.key, { approvalIds: [], approved: false });
      return;
    }
    if (isFinal(detail)) return;
    const now = reviewOf(detail);
    // A closure or approval can return with the same commit and review IDs before Gemini reconnects.
    if (
      before?.state === 'closed' ||
      (before?.reviewDecision === 'approved' && !now.approved) ||
      (before && hasCompleteApproval(before) && !hasCompleteApproval(detail))
    )
      this.store.setValue(newsVersionKey(member.key), randomUUID());
    const previousIds = before?.approvalIds ?? [];
    if (!isDeepStrictEqual(previousIds, now.approvalIds)) {
      const versions = this.approvalVersions(member.key);
      for (const id of versions.keys()) if (!now.approvalIds.includes(id)) versions.delete(id);
      for (const id of now.approvalIds)
        if (!previousIds.includes(id)) versions.set(id, randomUUID());
      this.store.setValue(
        approvalVersionsKey(member.key),
        versions.size ? JSON.stringify([...versions]) : null,
      );
    }
    this.store.setToldReview(member.key, {
      approvalIds: told.approvalIds.filter((id) => now.approvalIds.includes(id)),
      approved: told.approved && now.approved,
    });
  }

  /**
   * The end or the approvals of each pull request that its owning session was not told of, as
   * the last read gives them. An entry stays until `markTold`, also after a restart. Only
   * `acknowledge` can return news for a pull request the host reports as missing.
   */
  pullRequestNews(phase: 'send' | 'acknowledge' = 'send'): PullRequestNews[] {
    const rows = this.store.hostItems();
    const { members } = itemMembers(this.store.trackedItems(), rows, (url) =>
      this.hosts.parseItemUrl(url),
    );
    const news: PullRequestNews[] = [];
    for (const { key, ref, linkedOnly, ownerSessionId } of members.values()) {
      const row = rows.get(key);
      if (linkedOnly || row?.kind !== 'pr' || !row.detail) continue;
      if (phase === 'send' && row.missingAt !== null) continue;
      const known = this.store.toldReview(key);
      if (!known) continue;
      const detail = row.detail as PullRequestDetail;
      const entry = {
        sessionId: ownerSessionId,
        key,
        ref,
        version: this.store.value(newsVersionKey(key)),
      };
      if (isFinal(detail)) {
        const event = detail.state === 'merged' ? 'merged' : 'closed';
        news.push({ ...entry, event, told: null });
        continue;
      }
      // The review can have changed while the daemon was stopped.
      if (phase === 'send' && !this.hasReadItem(key)) continue;
      const told = reviewOf(detail);
      const newApprovalIds = told.approvalIds
        .filter((id) => !known.approvalIds.includes(id))
        .sort();
      if (!newApprovalIds.length && (known.approved || !told.approved)) continue;
      const versions = this.approvalVersions(key);
      const newVersions = newApprovalIds.map((id) => versions.get(id)).filter(Boolean);
      if (newVersions.length) entry.version = JSON.stringify([entry.version, ...newVersions]);
      news.push({
        ...entry,
        event: hasCompleteApproval(detail) ? 'approved' : 'partly approved',
        newApprovalIds,
        told,
      });
    }
    return news;
  }

  currentNews(entry: PullRequestNews): PullRequestNews | undefined {
    return this.pullRequestNews('acknowledge').find((now) => sameNews(now, entry));
  }

  /**
   * The pull requests of the session `sessionId`, such as `acme/widgets #5`, that did not merge
   * or close yet and whose news goes to another session, with the id of that session. `hears` is
   * false when a merge would not reach that session in the state that it has now.
   */
  toldToOthers(sessionId: string): Array<{ label: string; sessionId: string; hears: boolean }> {
    const rows = this.store.hostItems();
    const { members } = itemMembers(this.store.trackedItems(), rows, (url) =>
      this.hosts.parseItemUrl(url),
    );
    return [...members.values()]
      .filter(
        ({ key, ref, linkedOnly, sessions, ownerSessionId }) =>
          ref.kind === 'pr' &&
          !linkedOnly &&
          sessions.has(sessionId) &&
          ownerSessionId !== sessionId &&
          !isFinal(rows.get(key)?.detail ?? null),
      )
      .map(({ ref, ownerSessionId }) => ({
        label: `${ref.owner}/${ref.repo} #${ref.number}`,
        sessionId: ownerSessionId,
        hears:
          this.config().reviews.ciResults ||
          this.store.getSession(ownerSessionId)?.state === 'waiting',
      }));
  }

  /** Whether the parent of the session that owns the item `key` lists it too, and did not end. */
  parentHas(key: string): boolean {
    const member = this.memberOf(key);
    const parent = member && this.store.getSession(member.ownerSessionId)?.parentId;
    return (
      !!parent && member.sessions.has(parent) && this.store.getSession(parent)?.state !== 'ended'
    );
  }

  markTold({ key, told }: PullRequestNews): void {
    this.store.setToldReview(key, told);
    this.store.setValue(approvalVersionsKey(key), null);
    if (!told) this.store.setValue(newsVersionKey(key), null);
  }

  /**
   * Shows the session as wanting the owner, with `text`: an idle session waits for the
   * owner, and an ended one keeps the text for when the owner looks. A working session
   * keeps working.
   */
  private askOwner(sessionId: string, text: string): void {
    const session = this.store.getSession(sessionId);
    const look = { attention: text, attentionKind: 'review' as const };
    if (session?.state === 'idle' && !session.needsReopen)
      this.store.updateSession(session.id, { state: 'needs_you', ...look });
    else if (
      session &&
      session.state !== 'archived' &&
      session.state !== 'waiting' &&
      (session.state === 'ended' || (session.needsReopen && session.attentionKind !== 'question'))
    )
      this.store.updateSession(session.id, look);
    else return;
    this.notifier.changed('sessions');
  }

  /** What on an item waits for the owner. */
  private waitingOf(
    member: ItemMember,
    row: HostItemRecord | undefined,
    stored: StoredFeedback,
  ): WaitingEntry[] {
    return this.openEntries(member, row, stored).waiting;
  }

  /** What on an item waits for the owner, and the discussions that wait for an answer of a session. */
  private openEntries(
    member: ItemMember,
    row: HostItemRecord | undefined,
    stored: StoredFeedback,
  ): { waiting: WaitingEntry[]; withAgent: AgentWaitingEntry[] } {
    const waits = stored.discussionWaits.get(member.key);
    const waiting: WaitingEntry[] = [];
    const withAgent: AgentWaitingEntry[] = [];
    for (const entry of this.unsettled(member, row, stored)) {
      const wait = waits?.get(entry.threadId ?? entry.id);
      const session = !wait || wait.stopped ? null : this.store.getSession(wait.sessionId);
      // An agent that does not run cannot answer.
      if (session && !session.needsReopen && !['ended', 'archived'].includes(session.state))
        withAgent.push({ ...entry, agent: session.agent });
      else waiting.push(entry);
    }
    return { waiting, withAgent };
  }

  /** The entries of an item that are not settled. Only discussions count on linked items and before the first read. */
  private unsettled(
    member: ItemMember,
    row: HostItemRecord | undefined,
    stored: StoredFeedback,
  ): WaitingEntry[] {
    const viewer = this.viewers.get(member.ref.host);
    if (!row?.detail) return [];
    const read = stored.marks.get(member.key) ?? new Map();
    const options = waitingOptions(member.key, stored);
    if (member.linkedOnly || !viewer || !row.baselined)
      return withDiscussions(row.detail, read, options);
    const entries = waitingEntries(row.detail, viewer, read, options);
    const owner = member.ownerSessionId;
    if (entries.length === 0 || !this.autoFixReaches(owner)) return entries;
    const handled = stored.sentOrSkipped.get(member.key);
    return entries.filter(
      (entry) =>
        entry.discussion ||
        entry.question !== undefined ||
        handled?.has(entry.id) ||
        // Auto-fix sends a thread only to a session that has a copy of it.
        (entry.threadId !== null && this.store.findHostThread(owner, entry.threadId) === null),
    );
  }

  /** True when auto-fix is on and sends new entries to the session `sessionId`. */
  private autoFixReaches(sessionId: string): boolean {
    return (
      this.config().reviews.autoFix &&
      this.store.value('autoFix') === 'on' &&
      this.getsAutoFix(sessionId)
    );
  }

  /** Read it once for a pass over the items, not once for each item. */
  private storedFeedback(): StoredFeedback {
    const { waits, waitingBots } = this.config().reviews;
    return {
      marks: this.store.hostItemMarks(),
      fixes: this.store.hostFixes(),
      sent: this.store.hostSends(),
      sentOrSkipped: this.store.hostSends(true),
      discussions: this.store.hostDiscussions(),
      discussionWaits: this.store.discussionWaits(),
      questions: this.store.hostQuestions(),
      waits,
      waitingBots,
      botReviewsFrom: Number(this.store.value('botReviewsFrom')),
      ownReviewsFrom: Number(this.store.value('ownReviewsFrom')),
    };
  }

  async withManualRequest<T>(
    key: string,
    ref: string,
    send: (request: ManualRequest) => Promise<T>,
  ): Promise<T> {
    const request = { key, ref, closed: false, provisional: false };
    const provisional = () =>
      [...this.manualRequests].filter(
        (other) => other.key === key && other.ref === ref && !other.closed && other.provisional,
      );
    this.manualRequests.add(request);
    try {
      return await send({
        current: () => !request.closed,
        beforeSubmit: () => {
          if (request.closed) return;
          if (!this.store.hasDiscussion(key, ref)) {
            this.store.openDiscussion(key, ref, Date.now());
            request.provisional = true;
          } else {
            request.provisional = provisional().length > 0;
          }
        },
        onInboxRejected: () => {
          if (!request.provisional || request.closed) return;
          request.provisional = false;
          if (!provisional().length && !this.store.openHostQuestion(key, ref))
            this.store.closeDiscussion(key, ref);
        },
      });
    } finally {
      this.manualRequests.delete(request);
      if (request.provisional && !request.closed)
        for (const other of provisional()) other.provisional = false;
      if (this.canAutoFixEntry(key, ref)) this.notifier.changed('git');
    }
  }

  canAutoFixEntry(key: string, ref: string): boolean {
    for (const request of this.manualRequests)
      if (request.key === key && request.ref === ref) return false;
    return !this.store.hasDiscussion(key, ref);
  }

  hasReadItem(key: string) {
    return this.readThisRun.get(key)?.at !== undefined;
  }

  currentHostAnswer(key: string, entry: DueEntry) {
    const detail = this.store.hostItems().get(key)?.detail;
    if (!detail || !entry.author || !entry.answer) return false;
    return hostAnswers(
      detail,
      entry.author.login,
      this.store.answerableQuestions().get(key) ?? new Map(),
      (ref, c) => this.postedHere(ref, c),
    ).some(
      (latest) =>
        latest.id === entry.id &&
        latest.threadId === entry.threadId &&
        latest.answer?.askedAt === entry.answer?.askedAt &&
        latest.answer?.text === entry.answer?.text,
    );
  }

  /** Whether `entry`, from a review of the owner, still has the same text on the item `key`. */
  currentOwnReview(key: string, entry: DueEntry): boolean {
    const detail = this.store.hostItems().get(key)?.detail;
    if (!detail || !entry.author) return false;
    return this.ownEntries(detail, entry.author.login, this.storedFeedback()).some(
      (latest) => latest.id === entry.id && latest.own?.text === entry.own?.text,
    );
  }

  /** `ownReviewEntries` with the settings and the replies of the sessions here. */
  private ownEntries(
    detail: PullRequestDetail | IssueDetail,
    viewer: string,
    { waits, ownReviewsFrom }: StoredFeedback,
    marks: ReadMarks = new Map(),
  ): DueEntry[] {
    const agents = Object.keys({ ...DEFAULT_AGENTS, ...this.config().agents });
    return ownReviewEntries(detail, viewer, marks, {
      waits,
      from: ownReviewsFrom,
      bySession: (threadId, comment) =>
        this.postedHere(threadId, comment) || hasReplyLabel(comment.body, agents),
    });
  }

  canRetryFeedback(sessionId: string, requests: PendingComment[]) {
    const session = this.store.getSession(sessionId);
    const settings = this.config().reviews;
    if (!session) return false;
    if (
      !settings.autoFix ||
      !takesInput(session, settings.sendWhen) ||
      requests.some(
        (request) =>
          !('local' in request) &&
          !this.hasReadItem('key' in request ? request.key : request.privateAnswer.key),
      )
    )
      return 'wait' as const;
    const candidates = this.candidates();
    return (
      requests.length > 0 &&
      requests.every((request) => {
        if ('local' in request) return false;
        const target = 'privateAnswer' in request ? request.privateAnswer : request;
        const auto = 'privateAnswer' in request ? request.privateAnswer : request.auto;
        if (!auto || !this.store.hasHostReservation(target.key, auto.id, auto.attempt))
          return false;
        const prompt = auto.instructions;
        if (!prompt) return false;
        const settles = prompt.answers ? 'an answer of the owner' : null;
        if (prompt.text !== withOpenQuestion(settings.instructions, session, settles)) return false;
        return candidates.some(
          ({ member, entries, detail }) =>
            member.key === target.key &&
            entries.some(
              (entry) =>
                entry.id === auto.id &&
                entry.at === auto.at &&
                (entry.answer ||
                  entry.own ||
                  entry.kind === 'conflict' ||
                  ('quote' in auto &&
                    entrySnapshot(detail, target.ref)?.body === auto.quote.text)) &&
                entry.answer?.text === auto.answer &&
                entry.own?.text === ('own' in auto ? auto.own : undefined) &&
                (entry.answer?.askedAt ?? null) === target.askedAt &&
                (entry.answer?.sessionId ?? member.ownerSessionId) === sessionId &&
                (!!entry.answer || this.canAutoFixEntry(target.key, target.ref)),
            ),
        );
      })
    );
  }

  /**
   * The entries that auto-fix can send, by owning session: those that wait for the owner, the
   * owner's reviews of their own pull requests, and the owner's answers on the code host, each
   * for the session that asked. Leaves out what auto-fix sent or found waiting when it was turned
   * on, and items whose review threads are not copied yet.
   */
  autoFixDue(): Map<string, Array<{ key: string; entries: DueEntry[] }>> {
    const due = new Map<string, Array<{ key: string; entries: DueEntry[] }>>();
    const sends = this.store.hostSends(true);
    for (const { member, entries } of this.candidates()) {
      if (this.copying.has(member.key)) continue;
      const sent = sends.get(member.key);
      const fresh = entries.filter(
        (entry) =>
          !sent?.has(entry.id) &&
          (entry.answer !== undefined ||
            this.canAutoFixEntry(member.key, entry.threadId ?? entry.id)),
      );
      const bySession = Map.groupBy(
        fresh,
        ({ answer }) => answer?.sessionId ?? member.ownerSessionId,
      );
      for (const [id, entries] of bySession)
        due.set(id, [...(due.get(id) ?? []), { key: member.key, entries }]);
    }
    return due;
  }

  /** Owned items with feedback waiting. With keys, include matches even when nothing waits. */
  ownedWaiting(keys?: ReadonlySet<string>): Array<{
    offline: boolean;
    key: string;
    sessionId: string;
    label: string;
    detail: PullRequestDetail | IssueDetail;
    entries: WaitingEntry[];
  }> {
    const rows = this.store.hostItems();
    const stored = this.storedFeedback();
    const { members } = itemMembers(this.store.trackedItems(), rows, (url) =>
      this.hosts.parseItemUrl(url),
    );
    const found = [];
    for (const member of members.values()) {
      if (keys && !keys.has(member.key)) continue;
      const row = rows.get(member.key);
      if (!row?.detail) continue;
      const entries = this.waitingOf(member, row, stored);
      if (!keys && !entries.length) continue;
      found.push({
        offline: !this.viewers.has(member.ref.host) || !row.baselined,
        key: member.key,
        sessionId: member.ownerSessionId,
        label: `${member.ref.owner}/${member.ref.repo} #${member.ref.number}`,
        detail: row.detail,
        entries,
      });
    }
    return found;
  }

  /** True once a code host answered who the owner is, so that what waits on it is known. */
  readOnce(): boolean {
    return this.viewers.size > 0;
  }

  /** Whether the stored read of the item `key` started after the time `at`. */
  readAfter(key: string, at: number): boolean {
    return (this.readThisRun.get(key)?.at ?? 0) > at;
  }

  /** Records what waits now as found at the turn-on of auto-fix, which then never sends it. */
  skipWaiting(): void {
    const skips = new Map<string, string[]>();
    for (const { member, entries } of this.candidates())
      skips.set(
        member.key,
        entries.map((entry) => entry.id),
      );
    this.store.replaceHostSkips(skips, Date.now());
  }

  /**
   * The entries of each owned item that would wait for the owner if auto-fix sent nothing, the
   * owner's reviews of their own pull requests, and the owner's answers on the code host.
   */
  private candidates() {
    const rows = this.store.hostItems();
    const stored = this.storedFeedback();
    const { members } = itemMembers(this.store.trackedItems(), rows, (url) =>
      this.hosts.parseItemUrl(url),
    );
    const questions = this.store.answerableQuestions();
    const found: Array<{
      member: ItemMember;
      entries: DueEntry[];
      detail: PullRequestDetail | IssueDetail;
    }> = [];
    for (const member of members.values()) {
      const row = rows.get(member.key);
      const viewer = this.viewers.get(member.ref.host);
      if (member.linkedOnly || !viewer || !row?.detail || row.missingAt !== null || !row.baselined)
        continue;
      const marks = stored.marks.get(member.key) ?? new Map();
      const waiting = waitingEntries(row.detail, viewer, marks, waitingRules(member.key, stored));
      const answers = hostAnswers(
        row.detail,
        viewer,
        questions.get(member.key) ?? new Map(),
        (threadId, comment) => this.postedHere(threadId, comment),
      );
      const entries: DueEntry[] = [...waiting, ...answers];
      const known = new Set(entries.map((entry) => entry.id));
      const own = this.ownEntries(row.detail, viewer, stored, marks);
      entries.push(...own.filter((entry) => !known.has(entry.id)));
      if (entries.length > 0) found.push({ member, entries, detail: row.detail });
    }
    return found;
  }

  /** Whether sessionhub posted `comment` in the review thread `hostThreadId` of a code host. */
  private postedHere(hostThreadId: string, comment: HostComment): boolean {
    if (this.store.postedHostIds(hostThreadId).has(comment.id)) return true;
    // A post that still runs, or that failed after the host took it, has no id here. A restart
    // forgets both, but the label of an agent's post still tells it from the owner's text.
    return this.store
      .hostThreadCopies(hostThreadId)
      .some((thread) =>
        thread.messages.some(
          (message) =>
            message.hostId === undefined &&
            (message.author === 'agent' ||
              this.posting.has(message.id) ||
              this.uncertain.has(message.id)) &&
            publicReply(thread, message) === comment.body,
        ),
      );
  }

  /** Tells the views of the item `key` that it changed, after a write outside this service. */
  touch(key: string): void {
    const member = this.memberOf(key);
    if (member) this.settle(member);
  }

  /** Shows the owning session of the item `key` as wanting the owner for the session's question. */
  questionAsked(key: string): void {
    const member = this.memberOf(key);
    if (!member) return;
    this.settle(member);
    this.askOwner(member.ownerSessionId, REVIEW_QUESTION_NOTICE);
  }

  /**
   * The sessions as the apps show them. A session needs the owner, whatever its own state
   * says, while a discussion waits for the owner. A session that waits on
   * outside work or is idle also does while other entries wait for the owner, and a session
   * that waits does while a check failed that its agent does not hear of. The stored state
   * does not change, because the CI results and the end of a wait depend on it.
   */
  asShown<T extends Session>(sessions: T[]): T[] {
    const covered = sessions.filter(
      ({ state, needsReopen }) =>
        !needsReopen && (state === 'working' || state === 'waiting' || state === 'idle'),
    );
    if (covered.length === 0) return sessions;
    const looks = this.looksOf(new Map(covered.map((session) => [session.id, session])));
    return sessions.map((session) => {
      const attention = looks.get(session.id);
      if (attention === undefined) return session;
      return {
        ...session,
        state: 'needs_you',
        attention,
        attentionKind: 'review',
        attentionOptions: null,
        waitingSince: null,
      };
    });
  }

  /** Why each of `sessions` needs the owner despite its state, by session id. */
  private looksOf(sessions: ReadonlyMap<string, Session>): Map<string, string> {
    const rows = this.store.hostItems();
    const stored = this.storedFeedback();
    const { members } = itemMembers(this.store.trackedItems(), rows, (url) =>
      this.hosts.parseItemUrl(url),
    );
    const asking = new Set<string>();
    const counts = new Map<string, number>();
    const failures = new Map<string, string>();
    for (const member of members.values()) {
      const session = sessions.get(member.ownerSessionId);
      if (!session) continue;
      const row = rows.get(member.key);
      const entries = this.waitingOf(member, row, stored);
      if (entries.some((entry) => entry.question !== undefined)) asking.add(session.id);
      if (session.state === 'working' && !entries.some((entry) => entry.discussion)) continue;
      if (entries.length > 0)
        counts.set(session.id, (counts.get(session.id) ?? 0) + entries.length);
      const failure = this.unattendedFailure(session, member, row);
      if (failure) failures.set(session.id, failure);
    }
    const looks = new Map(failures);
    for (const [id, count] of counts) looks.set(id, waitingLook(count));
    for (const id of asking) looks.set(id, REVIEW_QUESTION_NOTICE);
    return looks;
  }

  /**
   * The failed checks of the item `member` as a line for the owner, when `session` waits on
   * outside work and its agent does not hear of them. Otherwise null.
   */
  private unattendedFailure(
    session: Session,
    member: ItemMember,
    row: HostItemRecord | undefined,
  ): string | null {
    if (session.state !== 'waiting' || member.linkedOnly || row?.kind !== 'pr') return null;
    const detail = row.detail as PullRequestDetail | null;
    if (!detail || isFinal(detail)) return null;
    const failed = failedChecks(detail);
    if (failed.length === 0) return null;
    const since = session.waitingSince ?? 0;
    // The agent can push a fix just before it waits. A read that started before the wait can
    // miss that fix, also when the read ended later.
    const readAt = this.readThisRun.get(member.key)?.at ?? row.fetchedAt ?? 0;
    if (readAt <= since) return null;
    const last = this.store.ciResult(member.key);
    const result = last?.commit === detail.headRefOid && last.outcome === 'failed' ? last : null;
    // Once told, the agent can wait again before it pushes a fix, such as for a local test run.
    if (result?.status === 'sent') {
      const { told } = result;
      if (!told) return null;
      const knows = failed.every((check) => told.checks.includes(checkKey(check)));
      if (knows && told.sessionId === session.id) return null;
    }
    if (this.tellsCi(session.id, detail) && (!result || result.status === 'due')) return null;
    const what = failed.length === 1 ? failed[0]!.name : `${failed.length} checks`;
    return `${member.ref.repo} #${member.ref.number}: ${what} failed`;
  }

  /** True when the agent of the session `sessionId` hears of the CI result of `detail`. */
  private tellsCi(sessionId: string, detail: PullRequestDetail): boolean {
    return (
      this.config().reviews.ciResults && !detail.checksTruncated && this.getsCiResults(sessionId)
    );
  }

  /** How many entries wait for each owning session. */
  private waitingByOwner(): Map<string, number> {
    const rows = this.store.hostItems();
    const stored = this.storedFeedback();
    const { members } = itemMembers(this.store.trackedItems(), rows, (url) =>
      this.hosts.parseItemUrl(url),
    );
    const counts = new Map<string, number>();
    for (const member of members.values()) {
      const waiting = this.waitingOf(member, rows.get(member.key), stored).length;
      if (waiting > 0)
        counts.set(member.ownerSessionId, (counts.get(member.ownerSessionId) ?? 0) + waiting);
    }
    return counts;
  }

  /** Shows each owning session that has entries waiting, and wants the owner for nothing else, as wanting the owner. */
  private askOwners(): void {
    for (const [sessionId, count] of this.waitingByOwner()) {
      if (this.store.getSession(sessionId)?.attention != null) continue;
      this.askOwner(sessionId, waitingLook(count));
    }
  }

  /**
   * Marks comments and reviews of the item `key` as read at the time `at`, which keeps a
   * later read mark. An edit after the time `at` waits again. When nothing waits for its
   * owning session any more, the session stops showing review feedback as wanting the
   * owner.
   */
  markRead(key: string, ids: string[], at = Date.now()): void {
    this.store.markHostItemRead(key, ids, at);
    const member = this.memberOf(key);
    if (member) this.settle(member);
  }

  /** Closes the local discussion without changing the thread on the code host. */
  resolveDiscussion(key: string, ref: string, askedAt?: number | null): void {
    if (
      askedAt !== undefined &&
      (this.store.openHostQuestion(key, ref)?.askedAt ?? null) !== askedAt
    )
      throw new RpcError('This question changed. Look at the current question in Git.', 'outdated');
    if (!this.store.hasDiscussion(key, ref)) return;
    this.store.transaction(() => this.finishDiscussion(key, ref, askedAt ?? Date.now()));
    this.touch(key);
  }

  /** Inside a transaction, keep any feedback newer than the answer unread. Call touch after the write. */
  finishDiscussion(key: string, ref: string, readAt: number): void {
    const detail = this.store.hostItems().get(key)?.detail;
    const now = Date.now();
    const entry = detail && discussionEntry(detail, ref, now);
    const question = entry?.threadId ? this.store.openHostQuestion(key, ref) : null;
    for (const request of this.manualRequests)
      if (request.key === key && request.ref === ref) request.closed = true;
    this.store.closeDiscussion(key, ref);
    this.store.closeHostQuestion(key, ref, now);
    if (detail && 'threads' in detail && entry?.threadId) {
      if (question?.replyId) {
        this.store.markHostItemRead(key, [question.replyId], readAt);
        return;
      }
      const last = detail.threads.find((t) => t.id === entry.threadId)?.comments.at(-1);
      // Older questions lack a reply id. GitHub rounds reply times down to the second.
      const cutoff = question ? Math.floor(question.askedAt / 1000) * 1000 : readAt + 1;
      if (last && last.createdAt >= cutoff) return;
    }
    if (
      entry &&
      (entry.kind !== 'conflict' ||
        (detail && 'mergeable' in detail && detail.mergeable === 'conflicting'))
    )
      this.store.markHostItemRead(key, [entry.id], readAt);
  }

  private memberOf(key: string): ItemMember | undefined {
    return itemMembers(this.store.trackedItems(), this.store.hostItems(), (url) =>
      this.hosts.parseItemUrl(url),
    ).members.get(key);
  }

  /**
   * Tells the Git tabs of the item's sessions that it changed. When nothing waits for its
   * owning session any more, the session stops showing review feedback as wanting the owner.
   * So does a session that owned the item before, unless its notice is about something else.
   */
  private settle(member: ItemMember): void {
    for (const id of this.viewersOf(member)) gitChanged(this.notifier, this.store, id);
    this.notifier.changed('sessions');
    this.settleLook(member.ownerSessionId);
    for (const id of member.sessions.keys())
      if (
        id !== member.ownerSessionId &&
        isFeedbackLook(this.store.getSession(id)?.attention ?? null, member.ref)
      )
        this.settleLook(id);
  }

  private settleLook(sessionId: string): void {
    const owner = this.store.getSession(sessionId);
    if (owner?.attentionKind !== 'review') return;
    const attention = this.looksOf(new Map([[owner.id, owner]])).get(owner.id);
    if (attention) {
      if (attention !== owner.attention)
        this.store.updateSession(owner.id, { attention, attentionKind: 'review' });
      return;
    }
    this.store.updateSession(owner.id, {
      attention: null,
      ...(owner.state === 'needs_you' ? { state: 'idle' as const } : {}),
    });
  }

  /** The listed item `key` and its code host. Rejects when the item is no longer listed. */
  private listed(key: string): { member: ItemMember; host: CodeHost } {
    const member = this.memberOf(key);
    const host = member && this.hosts.get(member.ref.host);
    if (!member || !host) throw new RpcError('This pull request or issue is no longer listed.');
    return { member, host };
  }

  /** Reads the item again after a write, so the Git tab shows the host's new state at once. */
  private async reread(member: ItemMember, host: CodeHost): Promise<void> {
    try {
      const start = this.startRead();
      const reads = await host.fetchItems([member.ref]);
      await this.keepRead(host, member, reads.get(member.key), start, new Map());
    } catch (error) {
      // The write worked; the next poll brings the new state.
      process.stderr.write(
        `${host.displayName} read of ${member.url} failed: ${(error as Error).message}\n`,
      );
    }
    this.settle(member);
  }

  /**
   * Posts the owner's `body` on the code host: in a review thread, as a comment that quotes
   * the start of the comment it answers, or as a comment on the item. The answered comment
   * then counts as read.
   */
  async reply(
    key: string,
    target:
      | { kind: 'thread'; threadId: string }
      | { kind: 'comment'; commentId: string }
      | { kind: 'item' },
    body: string,
  ): Promise<void> {
    const { member, host } = this.listed(key);
    if (!body.trim()) throw new RpcError('The reply is empty.');
    if (target.kind === 'thread') await host.reply(target.threadId, body);
    else if (target.kind === 'item') await host.addComment(member.ref, body);
    else {
      const detail = this.store.hostItems().get(key)?.detail;
      // A review text cannot hold replies either, so it is answered as a comment is.
      const answered = [
        ...(detail?.comments ?? []),
        ...(detail && 'reviews' in detail ? detail.reviews : []),
      ].find((comment) => comment.id === target.commentId);
      await host.addComment(
        member.ref,
        answered ? quoteStart(answered.author.login, answered.body, body) : body,
      );
      this.store.markHostItemRead(key, [target.commentId], Date.now());
    }
    await this.reread(member, host);
  }

  /** Resolves or unresolves the review thread `threadId` of the item `key` on its code host. */
  async resolve(key: string, threadId: string, resolved: boolean, askedAt?: number): Promise<void> {
    const { member, host } = this.listed(key);
    await this.resolveForOwner(key, threadId, resolved, host, askedAt);
    await this.reread(member, host);
  }

  matchesFeedback(key: string, entryId: string, quote: Message): boolean {
    const current = entrySnapshot(this.store.hostItems().get(key)?.detail, entryId);
    return current?.body === quote.body && current.at === quote.at;
  }

  /**
   * Shows the entry as Auto-fixed until the owner reviews it. Pass the original
   * quote for comments and reviews so a reply leaves any newer text waiting.
   */
  recordFix(key: string, entryId: string, threadId: string | null, quote?: Message): void {
    if (!quote || this.matchesFeedback(key, entryId, quote))
      this.store.recordHostFix(key, entryId, threadId, Date.now());
    const member = this.memberOf(key);
    if (member) this.settle(member);
  }

  /**
   * Ends the owner's review of the Auto-fixed entry `id`. Reopen unresolves its review thread
   * on the code host, and the thread then waits for the owner again.
   */
  async reviewFix(key: string, id: string, reopen: boolean): Promise<void> {
    const { member, host } = this.listed(key);
    const fix = this.store
      .hostFixes()
      .get(key)
      ?.find((entry) => entry.entryId === id);
    if (!fix) throw new RpcError('This entry is not Auto-fixed.');
    if (reopen && fix.threadId) await host.setResolved(fix.threadId, false);
    this.store.reviewHostFix(key, id, Date.now(), reopen);
    if (reopen) await this.reread(member, host);
    else this.settle(member);
  }

  /**
   * Replaces the description of the item `key` on its code host with `body`, only when it is
   * still `expectedBody` there, the description that the owner started to edit. Rejects with
   * the host's message when it changed or the host refuses.
   */
  async updateDescription(key: string, body: string, expectedBody: string): Promise<void> {
    const { member, host } = this.listed(key);
    await host.updateDescription(member.ref, body, expectedBody);
    this.store.setHostItemBody(key, body);
    for (const id of this.viewersOf(member)) gitChanged(this.notifier, this.store, id);
  }

  /** Finds the folder of the session whose remote is the pull request's repository. */
  private async rootFor(sessionId: string, ref: PullRequestRef): Promise<string | null> {
    const session = this.store.getSession(sessionId);
    if (!session) return null;
    const wanted = repoKey({ host: ref.host, slug: slugOf(ref) });
    for (const dir of [session.cwd, ...session.workspaces]) {
      const root = await repoRoot(dir);
      const repo = root ? this.hosts.matchRemote(await remoteUrl(root)) : null;
      if (repo && repoKey(repo) === wanted) return root;
    }
    return null;
  }

  /**
   * Mirrors the review threads of a pull request into each session that tracks it and has
   * a folder of its repository, and adds a fetch of its base branch to `fetches`. Leaves the
   * threads alone once `isNewest` gives false.
   */
  private async mirror(
    sessionIds: string[],
    ref: PullRequestRef,
    prUrl: string,
    snapshot: PullRequestSnapshot,
    fetches: Map<string, BaseFetch>,
    isNewest: () => boolean,
  ): Promise<void> {
    const slug = slugOf(ref);
    const roots = new Set<string>();
    const tracking: string[] = [];
    for (const sessionId of new Set(sessionIds)) {
      const root = await this.rootFor(sessionId, ref);
      if (!root) continue;
      roots.add(root);
      tracking.push(sessionId);
      if (isNewest()) this.syncThreads(sessionId, root, ref, prUrl, snapshot);
      changesChanged(this.notifier, this.store, sessionId);
    }
    if (!snapshot.status.baseRefName || roots.size === 0) return;
    const key = `${ref.host}:${slug}\0${snapshot.status.baseRefName}`;
    const fetch = fetches.get(key) ?? {
      slug,
      branch: snapshot.status.baseRefName,
      roots: new Set<string>(),
      sessionIds: new Set<string>(),
    };
    for (const root of roots) fetch.roots.add(root);
    for (const sessionId of tracking) fetch.sessionIds.add(sessionId);
    fetches.set(key, fetch);
  }

  /**
   * Fetches each base branch into the mirror of its repository, a few at a time, so one
   * slow repository does not hold up the others. One folder that fetches is enough, since
   * all folders of a repository share its mirror.
   */
  private fetchBases(fetches: Map<string, BaseFetch>): void {
    for (const [key, fetch] of fetches) {
      if (this.fetchKeys.has(key)) continue;
      this.fetchKeys.add(key);
      this.fetchQueue.push([key, fetch]);
    }
    while (this.fetching.size < FETCH_CONCURRENCY && this.fetchQueue.length > 0) {
      const [key, fetch] = this.fetchQueue.shift()!;
      const job = this.runBaseFetch(fetch)
        .catch((error: Error) => {
          process.stderr.write(`fetch of ${fetch.slug} ${fetch.branch} failed: ${error.message}\n`);
        })
        .finally(() => {
          this.fetching.delete(job);
          this.fetchKeys.delete(key);
          this.fetchBases(new Map());
        });
      this.fetching.add(job);
    }
  }

  private async runBaseFetch(fetch: BaseFetch): Promise<void> {
    // Only a folder that cannot fetch moves on to the next one: a timeout or a network
    // error would fail the same way in each folder of the repository.
    let result: FetchResult = 'skipped';
    for (const root of fetch.roots) {
      result = await this.fetchBase(root, fetch.branch, fetch.slug);
      if (result !== 'skipped') break;
    }
    if (result !== 'fetched') return;
    for (const sessionId of fetch.sessionIds) changesChanged(this.notifier, this.store, sessionId);
  }

  private syncThreads(
    sessionId: string,
    root: string,
    ref: PullRequestRef,
    prUrl: string,
    snapshot: PullRequestSnapshot,
  ): void {
    for (const thread of snapshot.detail.threads) {
      const host = {
        host: ref.host,
        hostName: this.hosts.get(ref)?.displayName ?? ref.host,
        prUrl,
        threadId: thread.id,
        outdated: thread.outdated,
      };
      let threadId = this.store.findHostThread(sessionId, thread.id);
      const toLine = thread.line;
      const fromLine = thread.startLine ?? thread.line;
      if (threadId === null) {
        threadId = this.store.createThread({
          sessionId,
          root,
          path: thread.path,
          fromLine,
          toLine,
          host,
          resolved: thread.resolved,
        });
      } else {
        this.store.updateThread(threadId, { resolved: thread.resolved, host, fromLine, toLine });
      }
      for (const comment of thread.comments) {
        this.store.addMessage({
          threadId,
          author: 'host',
          authorName: comment.author.login,
          body: comment.body,
          at: comment.createdAt,
          posted: true,
          hostId: comment.id,
        });
      }
    }
  }

  /** The code host of a review thread, or null for an owner's own thread or an unreachable host. */
  private hostOf(thread: { host: { prUrl: string } | null } | null): CodeHost | null {
    const ref = thread?.host ? this.hosts.parseItemUrl(thread.host.prUrl) : null;
    return ref ? this.hosts.get(ref) : null;
  }

  /** The key of the pull request or issue at `url`, or null when no code host knows it. */
  keyOf(url: string): string | null {
    const ref = this.hosts.parseItemUrl(url);
    return ref ? itemKey(ref) : null;
  }

  /**
   * The threads of the sessions in `tree` that the owner wrote in, on the items of a Git view:
   * one per review thread or entry, the copy of `viewerId` first, else the copy with the most
   * messages.
   */
  private askedThreads(tree: Set<string>, viewerId: string, items: HostItem[]): Thread[] {
    const urls = new Set(items.map((item) => item.url));
    const chosen = new Map<string, Thread>();
    for (const sessionId of tree) {
      for (const thread of this.store.threadsOf(sessionId)) {
        if (!thread.host || !urls.has(thread.host.prUrl)) continue;
        if (!thread.messages.some((message) => message.author === 'you')) continue;
        const id = `${thread.host.prUrl}\0${thread.host.threadId}`;
        const other = chosen.get(id);
        const better =
          !other ||
          (other.sessionId !== viewerId &&
            (thread.sessionId === viewerId || thread.messages.length > other.messages.length));
        if (better) chosen.set(id, thread);
      }
    }
    return [...chosen.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  /**
   * Posts a sessionhub message as a reply in its review thread on the code host. A call for
   * a message that is already posted does nothing. Throws while an earlier post of the same
   * message has not returned. A retry after a failed post can post a second reply if the
   * first post reached the host but is no longer among the thread's last 100 comments, or if
   * the daemon restarted in between.
   */
  async postReply(messageId: number): Promise<void> {
    const message = this.store.getMessage(messageId);
    if (!message) throw new RpcError(`no message ${messageId}`, 'not_found');
    const thread = this.store.getThread(message.threadId);
    const host = this.hostOf(thread);
    if (!thread?.host || !host)
      throw new RpcError('this thread is not a review thread of a code host', 'invalid');
    if (thread.host.entry === 'conflict')
      throw new RpcError('a merge conflict has no thread to post to', 'invalid');
    if (message.postedToHost) return;
    if (this.posting.has(messageId))
      throw new RpcError(`this message is being posted to ${host.displayName} already`, 'invalid');
    let release: ReturnType<Store['holdGeminiReply']>;
    const beforeSubmit = () => {
      if (!message.fromTranscript) return;
      if (!this.store.getMessage(messageId))
        throw new RpcError(`no message ${messageId}`, 'not_found');
      release = this.store.holdGeminiReply(thread.sessionId, messageId);
    };
    this.posting.add(messageId);
    const firstStart = this.uncertain.get(messageId);
    try {
      const body = publicReply(thread, message);
      let posted: string;
      if (thread.host.entry) {
        const ref = this.hosts.parseItemUrl(thread.host.prUrl)!;
        posted = await host.addComment(ref, body, beforeSubmit);
      } else {
        const earlier =
          firstStart === undefined
            ? null
            : await host.findOwnReply(
                thread.host.threadId,
                body,
                firstStart,
                this.store.postedHostIds(thread.host.threadId),
              );
        beforeSubmit();
        posted = earlier ?? (await host.reply(thread.host.threadId, body));
      }
      this.store.markPosted(messageId, posted);
      this.uncertain.delete(messageId);
    } catch (error) {
      if (
        error instanceof RateLimitError ||
        error instanceof HostUnavailableError ||
        error instanceof CommentRefusedError
      ) {
        if (release?.(true)) {
          changesChanged(this.notifier, this.store, thread.sessionId);
          gitChanged(this.notifier, this.store, thread.sessionId);
        }
        release = undefined;
      } else this.uncertain.set(messageId, firstStart ?? Date.now());
      throw error;
    } finally {
      release?.(false);
      this.posting.delete(messageId);
    }
    changesChanged(this.notifier, this.store, thread.sessionId);
    gitChanged(this.notifier, this.store, thread.sessionId);
  }

  private async resolveForOwner(
    key: string,
    threadId: string,
    resolved: boolean,
    host: CodeHost,
    askedAt?: number,
  ): Promise<void> {
    await host.setResolved(threadId, resolved);
    if (
      resolved &&
      askedAt !== undefined &&
      this.store.openHostQuestion(key, threadId)?.askedAt === askedAt
    )
      this.resolveDiscussion(key, threadId, askedAt);
  }

  /** Resolves a review thread on its code host. An entry that is not on code has nothing to resolve. */
  async setResolved(threadId: number, resolved: boolean, askedAt?: number): Promise<void> {
    const thread = this.store.getThread(threadId);
    const host = this.hostOf(thread);
    if (!thread?.host || thread.host.entry || !host) return;
    const key = this.keyOf(thread.host.prUrl);
    if (key && askedAt !== undefined)
      await this.resolveForOwner(key, thread.host.threadId, resolved, host, askedAt);
    else await host.setResolved(thread.host.threadId, resolved);
    if (key) this.store.setHostThreadResolved(key, thread.host.threadId, resolved);
  }
}

function publicReply(thread: Thread, message: Message): string {
  // A top-level comment or review cannot hold replies, so the answer quotes it.
  const answered =
    thread.host?.entry &&
    (message.quoteId === undefined
      ? lastHostText(thread.messages, message.requestId ?? message.id)
      : thread.messages.find((m) => m.id === message.quoteId));
  const body = answered
    ? quoteStart(answered.authorName, answered.body, message.body)
    : message.body;
  if (message.author !== 'agent') return body;
  const request = thread.messages.findLast(
    (m) =>
      (message.requestId === undefined ? m.id < message.id : m.id === message.requestId) &&
      m.author === 'you' &&
      m.privateReplyPending === undefined,
  );
  const label = agentLabel(
    message.authorName,
    message.privateReplyPending === undefined ? request?.authorName : null,
  );
  return `[${label}]\n\n${body}`;
}

/**
 * Whether `body` starts with the label of a reply that a session posted. It tells such a reply
 * from the owner's text after the session is deleted here.
 */
function hasReplyLabel(body: string, agents: string[]): boolean {
  const [first] = body.split(/\r?\n/, 1);
  // The label of auto-fix is clear without the name, so it counts for an agent that is gone too.
  return (
    /^\[.+ Autofix\]$/.test(first!) ||
    agents.some((agent) => first === `[${agentLabel(agent, null)}]`)
  );
}

function agentLabel(agent: string, requestedBy: string | null | undefined): string {
  const name = agent.charAt(0).toUpperCase() + agent.slice(1);
  return requestedBy && isAutoFixNote({ author: 'you', authorName: requestedBy })
    ? `${name} Autofix`
    : name;
}

function retainDiscussions(
  detail: PullRequestDetail | IssueDetail,
  previous: PullRequestDetail | IssueDetail | null | undefined,
  open: ReadonlyMap<string, number> | undefined,
): PullRequestDetail | IssueDetail {
  if (!previous || !open?.size) return detail;
  const retain = <T extends { id: string }>(fresh: T[], old: T[], at: (entry: T) => number) => {
    const ids = new Set(fresh.map((entry) => entry.id));
    const missing = old
      .filter((entry) => open.has(entry.id) && !ids.has(entry.id))
      .map((entry) => ({ ...entry, retainedForDiscussion: true }));
    return missing.length ? [...missing, ...fresh].sort((a, b) => at(a) - at(b)) : fresh;
  };
  const comments = retain(detail.comments, previous.comments, (comment) => comment.createdAt);
  if ('reviews' in detail && 'reviews' in previous)
    return {
      ...detail,
      comments,
      reviews: retain(detail.reviews, previous.reviews, (review) => review.submittedAt),
    };
  return { ...detail, comments };
}

/** The activity line for new entries on the item `name`, which auto-fix sends when `forAgent` is true. */
function describeWaiting(entries: WaitingEntry[], name: string, forAgent: boolean): string {
  if (entries.length > 1)
    return forAgent
      ? `${entries.length} new entries of review feedback for the agent on ${name}`
      : `${entries.length} new things wait for you on ${name}`;
  const [entry] = entries;
  const who = entry!.author?.login ?? 'someone';
  if (entry!.kind === 'conflict') return `${name} has merge conflicts`;
  if (entry!.kind === 'thread') return `${who} wrote in a review thread on ${name}`;
  if (entry!.kind === 'review') return `${who} reviewed ${name}`;
  return `${who} commented on ${name}`;
}

/** What makes an entry of the item `key` wait, without what auto-fix and the agents did with it. */
function waitingRules(key: string, stored: StoredFeedback): WaitingOptions {
  const { waits, waitingBots, botReviewsFrom } = stored;
  return { reopened: reopenedOf(stored.fixes.get(key)), waits, waitingBots, botReviewsFrom };
}

/** What decides which entries of the item `key` wait for the owner. */
function waitingOptions(key: string, stored: StoredFeedback): WaitingOptions {
  return {
    ...waitingRules(key, stored),
    sent: stored.sent.get(key),
    discussions: stored.discussions.get(key),
    questions: stored.questions.get(key),
  };
}

/** The review threads that the owner reopened after a fix, with the time of the reopen. */
function reopenedOf(fixes: readonly HostFix[] | undefined): Map<string, number> {
  const reopened = new Map<string, number>();
  for (const fix of fixes ?? [])
    if (fix.threadId && fix.reopenedAt !== null) reopened.set(fix.threadId, fix.reopenedAt);
  return reopened;
}

/**
 * The newest text of the code host in a thread, of the messages before the message `before`
 * when it is given. The thread holds each revision of an edited comment that the agent got.
 */
export function lastHostText(messages: readonly Message[], before?: number): Message | undefined {
  return messages
    .filter((m) => m.author === 'host' && (before === undefined || m.id < before))
    .sort((a, b) => a.id - b.id)
    .at(-1);
}

/**
 * The text of a reply to a comment that is not on code: the comment it answers cannot hold
 * replies on the host, so the reply quotes the author and the first line of that comment.
 */
export function quoteStart(author: string, answered: string, body: string): string {
  const first = answered
    .trim()
    .replace(/^(\[[^\]\r\n]+\])\r?\n\s*/, '$1 ')
    .split('\n')[0]!
    .trim();
  const start = first.length > 80 ? `${first.slice(0, 80).trimEnd()}…` : first;
  return `> @${author}: ${start}\n\n${body}`;
}
