import { lastPublicMessage } from '@sessionhub/protocol';
import type {
  Briefing,
  Activity,
  ActivityFilter,
  ActivityKind,
  ActivityPage,
  ActivitySummary,
  ActivityTone,
  Artifact,
  ArtifactKind,
  ArtifactRequest,
  CreatedWorktree,
  DoneReport,
  LineNote,
  Message,
  MessageAuthor,
  PendingPlanChange,
  Phase,
  PhaseLink,
  PhaseState,
  Project,
  ProjectAutopilot,
  ProjectDesign,
  ProjectRepository,
  ProjectStep,
  StepRecommendation,
  StepWait,
  PullRequestStatus,
  Session,
  SessionState,
  StatusReport,
  TestLinkCheck,
  Thread,
  ThreadAbout,
  HostThreadRef,
  IssueDetail,
  PullRequestDetail,
  HostReviewThread,
  ProposedReview,
  ReviewComment,
  ReviewHostData,
  ReviewOverall,
  SessionReview,
  SuggestionRequest,
} from '@sessionhub/protocol';
import type { ProjectEvent, ProjectEventBody, ProjectState } from '../projects/project-events.ts';
import type { ConcernMarks } from '../review-sessions/concerns.ts';
import { NOT_FOLLOWED, reviewsByClosure, type Following } from '../review-sessions/following.ts';
import { json, type Database } from './db.ts';
import { TableCache, type RowSource } from './table-cache.ts';

type Row = Record<string, unknown>;

// A delayed Post request must never select a replacement for a withdrawn reply.
const nextMessageId = `1 + max(
  coalesce((SELECT max(id) FROM messages), 0),
  coalesce((SELECT CAST(value AS INTEGER) FROM daemon_values WHERE name = 'retired-message-id'), 0)
)`;

/**
 * Who chose the title of a session: 'folder' when it is the name of its folder, 'agent'
 * when an agent named it, 'owner' when the owner typed it. An agent can name a session
 * until the owner does.
 */
export type TitleBy = 'folder' | 'agent' | 'owner';

export interface SessionRecord extends Session {
  /** Original tree counted against the independent launch limit. Confers no parent rights. */
  independentOrigin?: string;
  ancestors: number[];
  titleBy: TitleBy;
  /**
   * True once the agent replaced its first title, or once sessionhub asked if the title still
   * names the work. sessionhub does not ask after that.
   */
  titleSettled: boolean;
  /** The worktree that sessionhub created for the session when it started, if it did. */
  createdWorktree: CreatedWorktree | null;
}

/** The last read of a pull request or an issue on a code host. */
/** An entry that the session fixed on its own, and what the owner did with the fix. */
export interface HostFix {
  entryId: string;
  /** The review thread of the entry, or null for a comment or a conflict. */
  threadId: string | null;
  fixedAt: number;
  reviewedAt: number | null;
  reopenedAt: number | null;
}

export type PendingComment =
  | PendingFix
  | { local: string; at?: number; earlier?: Array<{ body: string; at: number }> }
  | {
      privateAnswer: {
        key: string;
        ref: string;
        id: string;
        askedAt: number;
        answer: string;
        at: number;
        attempt: number;
        instructions?: { text: string; answers: boolean };
      };
    };

export interface RecoveredGeminiReply {
  commentId: number;
  requestId: number;
  responseAt: number;
  withdrawn?: boolean;
  answeredDirectly?: boolean;
  possibleReplyAt?: number;
  promptAt: number;
  nextPromptAt?: number;
  messageId: number;
  stoppedAt?: number;
  latest: boolean;
}

export function afterGeminiTurn(at: number, nextPromptAt = Infinity, stoppedAt = Infinity) {
  return at >= nextPromptAt || at > stoppedAt;
}

export interface PendingFix {
  at?: number;
  newThread?: true;
  receivedAt?: number;
  key: string;
  ref: string;
  askedAt: number | null;
  body: string;
  auto?: {
    id: string;
    attempt: number;
    at: number;
    answer?: string;
    /** What the owner wrote in a review of their own pull request. */
    own?: string;
    instructions?: { text: string; answers: boolean };
    quote: { author: string; text: string; at: number; hostId?: string };
  };
}

interface OpenQuestion {
  text: string;
  at: number;
}

/** A question of a session that a reply of the owner on the code host can answer. */
export interface DiscussionWait {
  sessionId: string;
  stopped: boolean;
}

export interface AnswerableQuestion {
  askedAt: number;
  text: string;
  sessionId: string;
  /** The id of the private message that the session asked about, negative, or null. */
  privateId: number | null;
  /** The time of the first question that the owner did not answer yet. */
  from: number;
  /** When the owner closed the question in the app, or null while it is open. */
  closedAt: number | null;
}

/** An artifact of a session that is a pull request or an issue with a link. */
export interface TrackedItem {
  id: number;
  sessionId: string;
  kind: 'pr' | 'issue';
  title: string;
  url: string;
  createdAt: number;
  pr: PullRequestStatus | null;
  /** The parent of the session, its parent, and so on, nearest first. */
  ancestorIds: string[];
  /** Whether the session ended. */
  ended: boolean;
}

export interface HostItemRecord {
  key: string;
  /** Null before the first read of an item of unknown kind. */
  kind: 'pr' | 'issue' | null;
  title: string;
  detail: PullRequestDetail | IssueDetail | null;
  fetchedAt: number | null;
  /** Why the last read failed, or null. */
  error: string | null;
  /** When the host last said that it has no such item, or null. */
  missingAt: number | null;
  /** Whether a read ever found it open. */
  seenOpen: boolean;
  /** The reads in a row that found it merged or closed. */
  finalReads: number;
  /** Whether its first read marked everything on it as read. */
  baselined: boolean;
}

/** The last CI result of one pull request. */
/** What the session that owns an open pull request was told of its approvals. */
export interface ToldReview {
  approvalIds: string[];
  /** Whether the code host counted the review as complete. */
  approved: boolean;
}

/** Who got a CI result. */
export interface ToldCiResult {
  sessionId: string;
  /** The failed checks that the result named, each as `checkKey` gives it. */
  checks: string[];
}

export interface CiResultRecord {
  /** The item key of the pull request. */
  key: string;
  commit: string;
  outcome: 'passed' | 'failed';
  /** "due" until the owning session gets it, then "sent", or "dropped" unsent. */
  status: 'due' | 'sent' | 'dropped';
  /** Null for a result that was not sent, or that an older sessionhub sent. */
  told: ToldCiResult | null;
  foundAt: number;
  /** False while the last read did not find this result again, such as during a rerun. */
  confirmed: boolean;
}

export interface TerminalRecord {
  id: string;
  sessionId: string;
  kind: 'agent' | 'shell';
  title: string;
  cwd: string;
}

export interface ExplanationFile {
  path: string;
  role?: 'core' | 'generated' | 'mechanical' | 'test' | undefined;
  readOrder?: number | undefined;
  note?: string | undefined;
}

export interface Explanation {
  id: number;
  root: string;
  position: number;
  title: string;
  summary: string;
  files: ExplanationFile[];
}

export interface TestLinkRecord {
  root: string;
  codePath: string;
  testPath: string;
  notes: LineNote[];
  coveragePath: string | null;
  check: TestLinkCheck;
  checkedAt: number | null;
}

export interface CoverageRecord {
  id: number;
  root: string;
  path: string;
  format: string;
  /** Modification time of each covered file when the report was read. */
  fileTimes: Record<string, number>;
  /** Lines that ran and lines that did not, per path relative to the root. */
  lines: Record<string, { ran: number[]; missed: number[] }>;
  at: number;
}

/** The review of a review session: its pull request and the commits that its diff reads. */
export interface ReviewRecord {
  sessionId: string;
  /** "owner/repo". */
  slug: string;
  number: number;
  url: string;
  title: string;
  author: string;
  baseRefName: string;
  headRefName: string;
  /** The real path of the main checkout that holds the pinned refs. */
  mainCheckout: string;
  /** The pinned head commit. */
  head: string;
  /** The head that the review session last heard of. A message about the pinned head is owed until it is the same. */
  notifiedHead: string;
  /** The pinned merge base of the head and the base branch. */
  base: string;
  /** The commit the owner last reviewed, or null before the first review. Replies do not count. */
  reviewedHead: string | null;
  /**
   * The merge base at that review, or null while it is unknown. While git lacks `reviewedHead`,
   * it is the tip of the base branch at that review.
   */
  reviewedBase: string | null;
  /** The host ID of the last review of the diff, or null before the first or if unknown. */
  coveredReview: string | null;
  state: PullRequestStatus['state'];
  isOwn: boolean;
  proposedOnce: boolean;
  pendingReview: boolean;
  hostThreads: HostReviewThread[];
  /** The overall text and verdict that the review session proposes, until a Submit sends one. */
  proposedReview: ProposedReview | null;
  overall: ReviewOverall | null;
  suggestions: SuggestionRequest | null;
  hostData: ReviewHostData;
  /** Comments on the host from before this time, in milliseconds, are not new to the owner. */
  newSince: number;
  /** The ids of the comments on the host that the owner saw. */
  seenComments: string[];
  /** The ids of the comments on the host that a notification covered. */
  notifiedComments: string[];
  /** When sessionhub found the pull request merged or closed. Null while it is open. */
  endedAt: number | null;
  /** What the owner decided about their concerns. */
  concernMarks: ConcernMarks;
  following: Following;
  createdAt: number;
}

/** A comment of a review, with its session and the pinned head that its lines belong to. */
export interface ReviewCommentRecord extends ReviewComment {
  sessionId: string;
  writtenAt: string;
  /** The state before the rejection, until a Submit makes the rejection final. */
  rejectedFrom: ReviewComment['state'] | null;
  /** The id of the review on the host that the comment went out with. */
  hostReviewId: string | null;
}

/** The host data of a review before the first read of it. */
export const NO_HOST_DATA: ReviewHostData = {
  viewer: null,
  comments: [],
  reviews: [],
  sentReviews: [],
};

const reviewColumns: Record<keyof Omit<ReviewRecord, 'sessionId'>, string> = {
  slug: 'slug',
  number: 'number',
  url: 'url',
  title: 'title',
  author: 'author',
  baseRefName: 'base_ref_name',
  headRefName: 'head_ref_name',
  mainCheckout: 'main_checkout',
  head: 'head',
  notifiedHead: 'notified_head',
  base: 'base',
  reviewedHead: 'reviewed_head',
  reviewedBase: 'reviewed_base',
  coveredReview: 'covered_review',
  state: 'state',
  isOwn: 'is_own',
  proposedOnce: 'proposed_once',
  pendingReview: 'pending_review',
  hostThreads: 'host_threads',
  hostData: 'host_data',
  newSince: 'new_since',
  seenComments: 'seen_comments',
  notifiedComments: 'notified_comments',
  proposedReview: 'proposed_review',
  overall: 'overall',
  suggestions: 'suggestions',
  endedAt: 'ended_at',
  concernMarks: 'concern_marks',
  following: 'following',
  createdAt: 'created_at',
};

const reviewCommentColumns: Record<
  keyof Omit<ReviewCommentRecord, 'id' | 'sessionId' | 'createdAt'>,
  string
> = {
  path: 'path',
  fromLine: 'from_line',
  toLine: 'to_line',
  replyTo: 'reply_to',
  body: 'body',
  origin: 'origin',
  state: 'state',
  outdated: 'outdated',
  writtenAt: 'written_at',
  rejectedFrom: 'rejected_from',
  hostReviewId: 'host_review_id',
  previous: 'previous',
  updatedAt: 'updated_at',
};

function toReview(row: Row): ReviewRecord {
  const review: ReviewRecord = {
    sessionId: row.session_id as string,
    slug: row.slug as string,
    number: row.number as number,
    url: row.url as string,
    title: row.title as string,
    author: row.author as string,
    baseRefName: row.base_ref_name as string,
    headRefName: row.head_ref_name as string,
    mainCheckout: row.main_checkout as string,
    head: row.head as string,
    notifiedHead: (row.notified_head as string | null) ?? (row.head as string),
    base: row.base as string,
    reviewedHead: (row.reviewed_head as string | null) ?? null,
    reviewedBase: (row.reviewed_base as string | null) ?? null,
    coveredReview: (row.covered_review as string | null) ?? null,
    state: row.state as PullRequestStatus['state'],
    isOwn: row.is_own === 1,
    proposedOnce: row.proposed_once === 1,
    pendingReview: row.pending_review === 1,
    hostThreads: json<HostReviewThread[]>(row.host_threads, []),
    hostData: json<ReviewHostData>(row.host_data, NO_HOST_DATA),
    newSince: row.new_since as number,
    seenComments: json<string[]>(row.seen_comments, []),
    notifiedComments: json<string[]>(row.notified_comments, []),
    proposedReview: json<ProposedReview | null>(row.proposed_review, null),
    overall: json<ReviewOverall | null>(row.overall, null),
    suggestions: json<SuggestionRequest | null>(row.suggestions, null),
    endedAt: (row.ended_at as number | null) ?? null,
    concernMarks: Object.fromEntries(
      Object.entries(json<ConcernMarks>(row.concern_marks, {})).map(([id, mark]) => [
        id,
        // Older versions did not store these.
        { ...mark, at: mark.at ?? 0, code: mark.code ?? '' },
      ]),
    ),
    following: { ...NOT_FOLLOWED, ...json<Partial<Following>>(row.following, {}) },
    createdAt: row.created_at as number,
  };
  // In older records only coveredReview ties an approval to the diff the owner saw.
  const { following, coveredReview, reviewedHead, reviewedBase } = review;
  const { reviewedBaseRef } = following;
  if (
    !following.approvedDiff &&
    coveredReview &&
    reviewedHead &&
    reviewedBase &&
    reviewedBaseRef &&
    reviewsByClosure(review).some(({ id, state }) => id === coveredReview && state === 'approved')
  )
    following.approvedDiff = {
      reviewId: coveredReview,
      head: reviewedHead,
      base: reviewedBase,
      baseRefName: reviewedBaseRef,
    };
  return review;
}

function toHostItem(row: Row): HostItemRecord {
  return {
    key: row.key as string,
    kind: (row.kind as 'pr' | 'issue' | null) ?? null,
    title: row.title as string,
    detail: json<PullRequestDetail | IssueDetail | null>(row.detail, null),
    fetchedAt: (row.fetched_at as number | null) ?? null,
    error: str(row.error),
    missingAt: (row.missing_at as number | null) ?? null,
    seenOpen: row.seen_open === 1,
    finalReads: row.final_reads as number,
    baselined: row.baselined === 1,
  };
}

function toReviewComment(row: Row): ReviewCommentRecord {
  return {
    id: row.id as number,
    sessionId: row.session_id as string,
    path: row.path as string,
    fromLine: (row.from_line as number | null) ?? null,
    toLine: (row.to_line as number | null) ?? null,
    replyTo: (row.reply_to as string | null) ?? null,
    body: row.body as string,
    previous: (row.previous as string | null) ?? null,
    origin: row.origin as ReviewCommentRecord['origin'],
    state: row.state as ReviewCommentRecord['state'],
    outdated: row.outdated === 1,
    writtenAt: row.written_at as string,
    rejectedFrom: (row.rejected_from as ReviewCommentRecord['rejectedFrom']) ?? null,
    hostReviewId: (row.host_review_id as string | null) ?? null,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
  };
}

/**
 * The columns of a session row with the pull request of its review and the id of its project,
 * if it has them. Name the session columns as `s.<column>`.
 */
const SESSION_ROWS = `SELECT s.*, r.slug AS review_slug, r.number AS review_number,
  r.title AS review_title, r.author AS review_author, r.state AS review_state,
  ps.project_id AS project_id
  FROM sessions s LEFT JOIN reviews r ON r.session_id = s.id
  LEFT JOIN project_sessions ps ON ps.session_id = s.id`;

const SESSIONS: RowSource = {
  select: SESSION_ROWS,
  key: 's.id',
  tables: ['sessions', 'reviews', 'project_sessions'],
};

const HOST_ITEMS: RowSource = {
  select: 'SELECT * FROM host_items',
  key: 'key',
  tables: ['host_items'],
};

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function toSession(row: Row): SessionRecord {
  return {
    id: row.id as string,
    title: row.title as string,
    cwd: row.cwd as string,
    agent: row.agent as string,
    model: str(row.model),
    state: row.state as SessionState,
    outside: row.outside === 1,
    parentId: str(row.parent_id),
    ...(typeof row.independent_origin === 'string'
      ? { independentOrigin: row.independent_origin }
      : {}),
    agentSessionId: str(row.agent_session_id),
    configDir: str(row.config_dir),
    transcriptPath: str(row.transcript_path),
    attention: str(row.attention),
    // Undefined, not null, when nothing set a kind: the renderer then guesses it from the text.
    attentionKind:
      row.attention === null
        ? null
        : ((str(row.attention_kind) ?? undefined) as SessionRecord['attentionKind']),
    waitingSince: typeof row.waiting_since === 'number' ? row.waiting_since : null,
    attentionOptions: json<string[] | null>(row.attention_options, null),
    done: json<DoneReport | null>(row.done, null),
    needsReopen: row.needs_reopen === 1,
    hooksSeen: row.hooks_seen === 1,
    ...(row.uses_codex == null ? {} : { usesCodex: row.uses_codex === 1 }),
    workspaces: json<string[]>(row.workspaces, []),
    ancestors: json<number[]>(row.ancestors, []),
    titleBy: row.title_by as TitleBy,
    titleSettled: row.title_settled === 1,
    createdWorktree: json<CreatedWorktree | null>(row.created_worktree, null),
    review:
      typeof row.review_slug === 'string'
        ? ({
            slug: row.review_slug,
            number: row.review_number as number,
            title: row.review_title as string,
            author: row.review_author as string,
            ...(row.review_state === 'merged' || row.review_state === 'closed'
              ? { ended: row.review_state }
              : {}),
          } satisfies SessionReview)
        : null,
    projectId: str(row.project_id),
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
    endedAt: (row.ended_at as number | null) ?? null,
  };
}

// The daemon looks the repository up from the folder, and the review and the project up in their
// own tables; the sessions table stores none of them.
type StoredSession = Omit<
  SessionRecord,
  'id' | 'repository' | 'review' | 'projectId' | 'geminiUnconfirmed' | 'questionId' | 'startId'
>;

const sessionColumns: Record<keyof StoredSession, string> = {
  title: 'title',
  cwd: 'cwd',
  agent: 'agent',
  model: 'model',
  state: 'state',
  outside: 'outside',
  parentId: 'parent_id',
  independentOrigin: 'independent_origin',
  agentSessionId: 'agent_session_id',
  configDir: 'config_dir',
  transcriptPath: 'transcript_path',
  attention: 'attention',
  attentionKind: 'attention_kind',
  waitingSince: 'waiting_since',
  attentionOptions: 'attention_options',
  done: 'done',
  needsReopen: 'needs_reopen',
  hooksSeen: 'hooks_seen',
  usesCodex: 'uses_codex',
  workspaces: 'workspaces',
  ancestors: 'ancestors',
  titleBy: 'title_by',
  titleSettled: 'title_settled',
  createdWorktree: 'created_worktree',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  endedAt: 'ended_at',
};

function toColumnValue(value: unknown): string | number | null {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'object' && value !== null) return JSON.stringify(value);
  if (value === undefined) return null;
  return value as string | number | null;
}

/** The number of activity entries of each kind that a session keeps. */
export const ACTIVITY_KEPT: Record<ActivityKind, number> = { event: 200, message: 500 };
const ACTIVITY_PAGE_SIZE = 50;

function toActivity(row: Row): Activity {
  return {
    id: row.id as number,
    sessionId: row.session_id as string,
    at: row.at as number,
    text: row.text as string,
    tone: row.tone as ActivityTone,
    kind: row.kind as ActivityKind,
  };
}

function toCiResult(row: Row): CiResultRecord {
  return {
    key: row.key as string,
    commit: row.commit_oid as string,
    outcome: row.outcome as CiResultRecord['outcome'],
    status: row.status as CiResultRecord['status'],
    told: json<ToldCiResult | null>(row.told, null),
    foundAt: row.found_at as number,
    confirmed: row.confirmed === 1,
  };
}

function toTerminal(row: Row): TerminalRecord {
  return {
    id: row.id as string,
    sessionId: row.session_id as string,
    kind: row.kind as 'agent' | 'shell',
    title: row.title as string,
    cwd: row.cwd as string,
  };
}

function toMessage(row: Row): Message {
  return {
    id: row.id as number,
    threadId: row.thread_id as number,
    author: row.author as MessageAuthor,
    authorName: row.author_name as string,
    body: row.body as string,
    at: row.at as number,
    postedToHost: row.posted === 1,
    ...(typeof row.host_id === 'string' ? { hostId: row.host_id } : {}),
    ...(typeof row.private_reply_pending === 'number'
      ? { privateReplyPending: row.private_reply_pending === 1 }
      : {}),
    ...(typeof row.quote_id === 'number' ? { quoteId: row.quote_id } : {}),
    ...(typeof row.request_id === 'number' ? { requestId: row.request_id } : {}),
    fromTranscript: row.from_transcript === 1,
  };
}

/** The most levels of parent links that a walk follows. */
const MAX_DEPTH = 50;

/** All reads and writes of the database. Only the daemon opens it. */
export class Store {
  readonly db: Database;
  private readonly cache: TableCache;
  /** How many calls of `transaction` run now, one inside the other. */
  private depth = 0;
  private readonly geminiPosts = new Map<
    number,
    {
      sessionId: string;
      reply: RecoveredGeminiReply;
      revision?: { text: string; at: number } | null;
      answered?: boolean;
    }
  >();

  constructor(db: Database) {
    this.db = db;
    this.cache = new TableCache(db, {
      sessions: 'id',
      reviews: 'session_id',
      project_sessions: 'session_id',
      host_items: 'key',
      host_item_marks: 'key',
      host_fixes: 'key',
      host_sends: 'key',
      host_questions: 'key',
      host_discussions: 'key',
    });
  }

  /**
   * Runs the work in one transaction. Work inside the work of another call is part of the outer
   * transaction. A throw undoes the writes of the work that threw, and the throw goes on to
   * the caller.
   */
  transaction<T>(work: () => T): T {
    const level = this.depth;
    const savepoint = `work_${level}`;
    this.db.exec(level === 0 ? 'BEGIN' : `SAVEPOINT ${savepoint}`);
    this.depth = level + 1;
    try {
      const result = work();
      this.db.exec(level === 0 ? 'COMMIT' : `RELEASE ${savepoint}`);
      return result;
    } catch (error) {
      this.cache.clear();
      this.db.exec(level === 0 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
      throw error;
    } finally {
      this.depth = level;
    }
  }

  // Sessions

  insertSession(session: SessionRecord): void {
    const keys = Object.keys(sessionColumns) as Array<keyof typeof sessionColumns>;
    const columns = ['id', ...keys.map((key) => sessionColumns[key])];
    const values = [session.id, ...keys.map((key) => toColumnValue(session[key]))];
    this.db
      .prepare(
        `INSERT INTO sessions (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      )
      .run(...values);
  }

  /**
   * Clears attentionKind too when the patch clears attention, attentionOptions when the patch
   * sets attention without options, and waitingSince when the patch sets a state other than
   * waiting.
   */
  updateSession(id: string, patch: Partial<StoredSession>): void {
    const full = {
      ...(patch.attention === null ? { attentionKind: null } : {}),
      ...(patch.attention !== undefined ? { attentionOptions: null } : {}),
      ...(patch.state !== undefined && patch.state !== 'waiting' ? { waitingSince: null } : {}),
      ...patch,
    };
    const entries = Object.entries({ ...full, updatedAt: patch.updatedAt ?? Date.now() }) as Array<
      [keyof typeof sessionColumns, unknown]
    >;
    const sets = entries.map(([key]) => `${sessionColumns[key]} = ?`).join(', ');
    this.db
      .prepare(`UPDATE sessions SET ${sets} WHERE id = ?`)
      .run(...entries.map(([, value]) => toColumnValue(value)), id);
  }

  getSession(id: string): SessionRecord | null {
    const row = this.db.prepare(`${SESSION_ROWS} WHERE s.id = ?`).get(id) as Row | undefined;
    return row ? toSession(row) : null;
  }

  findSessionByAgentId(agent: string, agentSessionId: string): SessionRecord | null {
    const row = this.db
      .prepare(`${SESSION_ROWS} WHERE s.agent = ? AND s.agent_session_id = ?`)
      .get(agent, agentSessionId) as Row | undefined;
    return row ? toSession(row) : null;
  }

  /** All sessions, oldest first. The records are frozen. */
  listSessions(): SessionRecord[] {
    const sessions = [...this.cache.rows(SESSIONS, toSession).values()];
    return sessions.sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Prompts that need the owner. Git sends its own alerts for review feedback. */
  sessionPrompts(): SessionRecord[] {
    const rows = this.db
      .prepare(`${SESSION_ROWS} WHERE s.state = 'needs_you' AND s.attention_kind IS NOT 'review'`)
      .all() as Row[];
    return rows.map(toSession);
  }

  liveIndependentCount(origin: string): number {
    const row = this.db
      .prepare(
        "SELECT count(*) AS total FROM sessions WHERE independent_origin = ? AND state NOT IN ('ended', 'archived')",
      )
      .get(origin);
    return row!.total as number;
  }

  childrenOf(parentId: string): SessionRecord[] {
    return (
      this.db
        .prepare(`${SESSION_ROWS} WHERE s.parent_id = ? ORDER BY s.created_at`)
        .all(parentId) as Row[]
    ).map(toSession);
  }

  /**
   * The children of a session, their children, and so on, nearest first. Stops at
   * `MAX_DEPTH` levels, so a cycle in the parent links cannot loop.
   */
  descendantsOf(id: string): SessionRecord[] {
    return (
      this.db
        .prepare(
          `WITH RECURSIVE tree(id, depth) AS (
             SELECT id, 1 FROM sessions WHERE parent_id = ?
             UNION SELECT s.id, tree.depth + 1 FROM sessions s JOIN tree ON s.parent_id = tree.id
             WHERE tree.depth < ?)
           ${SESSION_ROWS} JOIN (SELECT id, MIN(depth) AS depth FROM tree GROUP BY id) t
           ON s.id = t.id WHERE s.id != ? ORDER BY t.depth, s.created_at`,
        )
        .all(id, MAX_DEPTH, id) as Row[]
    ).map(toSession);
  }

  /** The ids of the parent of a session, its parent, and so on, nearest first, up to `MAX_DEPTH`. */
  ancestorsOf(id: string): string[] {
    const ids: string[] = [];
    let current = this.getSession(id)?.parentId ?? null;
    while (current !== null && current !== id && ids.length < MAX_DEPTH && !ids.includes(current)) {
      ids.push(current);
      current = this.getSession(current)?.parentId ?? null;
    }
    return ids;
  }

  // Terminals

  insertTerminal(terminal: TerminalRecord): void {
    this.db
      .prepare(
        'INSERT INTO terminals (id, session_id, kind, title, cwd, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        terminal.id,
        terminal.sessionId,
        terminal.kind,
        terminal.title,
        terminal.cwd,
        Date.now(),
      );
  }

  terminalsOf(sessionId: string): TerminalRecord[] {
    return (
      this.db
        .prepare('SELECT * FROM terminals WHERE session_id = ? ORDER BY created_at')
        .all(sessionId) as Row[]
    ).map(toTerminal);
  }

  agentTerminal(sessionId: string): TerminalRecord | null {
    return this.terminalsOf(sessionId).find((terminal) => terminal.kind === 'agent') ?? null;
  }

  getTerminal(id: string): TerminalRecord | null {
    const row = this.db.prepare('SELECT * FROM terminals WHERE id = ?').get(id) as Row | undefined;
    return row ? toTerminal(row) : null;
  }

  deleteTerminal(id: string): void {
    this.db.prepare('DELETE FROM terminals WHERE id = ?').run(id);
  }

  // Status and activity

  /** Stores the report of the session. A null diagram or briefing keeps the stored one. */
  setStatus(
    sessionId: string,
    summary: string,
    phases: Phase[],
    diagram: string | null,
    briefing: Briefing | null = null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO status_reports (session_id, summary, phases, diagram, briefing, at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (session_id) DO UPDATE SET summary = excluded.summary, phases = excluded.phases,
         diagram = COALESCE(excluded.diagram, status_reports.diagram),
         briefing = COALESCE(excluded.briefing, status_reports.briefing), at = excluded.at`,
      )
      .run(
        sessionId,
        summary,
        JSON.stringify(phases),
        diagram,
        briefing && JSON.stringify(briefing),
        Date.now(),
      );
  }

  /** Saves phases even before the first report, keeping any existing summary, diagram and time. */
  setStatusPhases(sessionId: string, phases: Phase[]): void {
    this.db
      .prepare(
        `INSERT INTO status_reports (session_id, summary, phases, at) VALUES (?, '', ?, 0)
         ON CONFLICT (session_id) DO UPDATE SET phases = excluded.phases`,
      )
      .run(sessionId, JSON.stringify(phases));
  }

  /** Only the agent's report. A review can already have phases before it has a summary. */
  getReport(sessionId: string): StatusReport | null {
    const status = this.getStatus(sessionId);
    return status?.summary ? status : null;
  }

  getStatus(sessionId: string): StatusReport | null {
    const row = this.db
      .prepare('SELECT * FROM status_reports WHERE session_id = ?')
      .get(sessionId) as Row | undefined;
    if (!row) return null;
    return {
      summary: row.summary as string,
      phases: json<Phase[]>(row.phases, []),
      diagram: str(row.diagram),
      briefing: json<Briefing | null>(row.briefing, null),
      at: row.at as number,
    };
  }

  addActivity(sessionId: string, text: string, tone: ActivityTone = 'info', at = Date.now()): void {
    this.insertActivity(sessionId, 'event', text, tone, at);
  }

  /** Adds a message that the owner sent to the agent of the session. */
  addOwnerMessage(sessionId: string, text: string, at = Date.now()): void {
    this.insertActivity(sessionId, 'message', text, 'info', at);
  }

  private insertActivity(
    sessionId: string,
    kind: ActivityKind,
    text: string,
    tone: ActivityTone,
    at: number,
  ): void {
    this.db
      .prepare('INSERT INTO activity (session_id, at, text, tone, kind) VALUES (?, ?, ?, ?, ?)')
      .run(sessionId, at, text, tone, kind);
    this.db
      .prepare(
        `DELETE FROM activity WHERE session_id = ? AND kind = ? AND id NOT IN
         (SELECT id FROM activity WHERE session_id = ? AND kind = ?
          ORDER BY at DESC, id DESC LIMIT ?)`,
      )
      .run(sessionId, kind, sessionId, kind, ACTIVITY_KEPT[kind]);
  }

  /** The newest entries of the sessions, newest first. */
  activityOf(sessionIds: string[], limit = 50): Activity[] {
    if (sessionIds.length === 0) return [];
    const marks = sessionIds.map(() => '?').join(', ');
    return (
      this.db
        .prepare(
          `SELECT * FROM activity WHERE session_id IN (${marks}) ORDER BY at DESC, id DESC LIMIT ?`,
        )
        .all(...sessionIds, limit) as Row[]
    ).map(toActivity);
  }

  private ownerMessageMaxId(sessionId: string): number | null {
    const row = this.db
      .prepare("SELECT MAX(id) AS id FROM activity WHERE session_id = ? AND kind = 'message'")
      .get(sessionId) as { id: number | null };
    return row.id;
  }

  activitySummary(sessionId: string, attention: string | null): ActivitySummary {
    const summary = this.db
      .prepare(
        `SELECT
           (SELECT id FROM activity WHERE session_id = ? AND kind = 'message'
            ORDER BY at DESC, id DESC LIMIT 1) AS latestOwnerMessageId,
           (SELECT at FROM activity WHERE ? IS NOT NULL AND session_id = ?
            AND tone = 'attention' AND text = ?
            ORDER BY at DESC, id DESC LIMIT 1) AS attentionAt`,
      )
      .get(sessionId, attention, sessionId, attention) as ActivitySummary;
    return { ...summary, ownerMessageMaxId: this.ownerMessageMaxId(sessionId) };
  }

  /**
   * All includes the sessions below this one. Mine only includes messages to this session.
   * Each page starts strictly before the given entry, newest first.
   */
  activityPage(
    sessionId: string,
    below: string[],
    filter: ActivityFilter,
    before?: Pick<Activity, 'at' | 'id'>,
  ): ActivityPage {
    const sessions = filter === 'mine' ? [sessionId] : [sessionId, ...below];
    const marks = sessions.map(() => '?').join(', ');
    const scope = `session_id IN (${marks}) ${filter === 'mine' ? "AND kind = 'message'" : ''}`;
    const rows = this.db
      .prepare(
        `SELECT * FROM activity WHERE ${scope}
         ${before ? 'AND (at, id) < (?, ?)' : ''}
         ORDER BY at DESC, id DESC LIMIT ?`,
      )
      .all(...sessions, ...(before ? [before.at, before.id] : []), ACTIVITY_PAGE_SIZE + 1);
    const page: ActivityPage = {
      entries: rows.slice(0, ACTIVITY_PAGE_SIZE).map(toActivity),
      hasOlder: rows.length > ACTIVITY_PAGE_SIZE,
    };
    if (before) return page;
    page.ownerMessageMaxId = this.ownerMessageMaxId(sessionId);
    if (page.hasOlder) {
      page.retention = ACTIVITY_KEPT;
      const last = page.entries.at(-1)!;
      const row = this.db
        .prepare(`SELECT MAX(id) AS id FROM activity WHERE ${scope} AND (at, id) < (?, ?)`)
        .get(...sessions, last.at, last.id) as { id: number };
      page.olderMaxId = row.id;
    }
    return page;
  }

  /**
   * Older clients and agent hooks need every retained owner message. The limit applies
   * only to other entries from this session and its children.
   */
  activityShown(sessionId: string, below: string[], limit = 50): Activity[] {
    const marks = [sessionId, ...below].map(() => '?').join(', ');
    return (
      this.db
        .prepare(
          `SELECT * FROM activity WHERE session_id = ? AND kind = 'message' OR id IN
           (SELECT id FROM activity WHERE session_id IN (${marks})
            AND NOT (session_id = ? AND kind = 'message') ORDER BY at DESC, id DESC LIMIT ?)
           ORDER BY at DESC, id DESC`,
        )
        .all(sessionId, sessionId, ...below, sessionId, limit) as Row[]
    ).map(toActivity);
  }

  // Artifacts

  /** Adds an artifact unless the session already has one with the same URL or path. */
  addArtifact(
    sessionId: string,
    artifact: {
      kind: ArtifactKind;
      title: string;
      url?: string | null;
      path?: string | null;
      savedCopy?: boolean;
    },
  ): { id: number; created: boolean } {
    const result = this.db
      .prepare(
        `INSERT INTO artifacts (session_id, kind, title, url, path, saved_copy, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      )
      .run(
        sessionId,
        artifact.kind,
        artifact.title,
        artifact.url ?? null,
        artifact.path ?? null,
        artifact.savedCopy ? 1 : 0,
        Date.now(),
      );
    if (result.changes > 0) return { id: Number(result.lastInsertRowid), created: true };
    const existing = this.db
      .prepare('SELECT id FROM artifacts WHERE session_id = ? AND (url = ? OR path = ?)')
      .get(sessionId, artifact.url ?? null, artifact.path ?? null) as Row | undefined;
    return { id: (existing?.id as number) ?? 0, created: false };
  }

  fileArtifactPaths(ids: number[]): Pick<Artifact, 'id' | 'path' | 'url'>[] {
    if (ids.length === 0) return [];
    return this.db
      .prepare(
        'SELECT id, path, url FROM artifacts WHERE path IS NOT NULL AND id IN (SELECT value FROM json_each(?))',
      )
      .all(JSON.stringify(ids)) as Pick<Artifact, 'id' | 'path' | 'url'>[];
  }

  artifactsOf(sessionIds: string[]): Artifact[] {
    if (sessionIds.length === 0) return [];
    const marks = sessionIds.map(() => '?').join(', ');
    return (
      this.db
        .prepare(`SELECT * FROM artifacts WHERE session_id IN (${marks}) ORDER BY created_at DESC`)
        .all(...sessionIds) as Row[]
    ).map((row) => ({
      id: row.id as number,
      sessionId: row.session_id as string,
      kind: row.kind as ArtifactKind,
      ...(row.url && !(row.kind === 'file' && row.path) ? { listed: row.shown === 1 } : {}),
      title: row.title as string,
      url: str(row.url),
      path: str(row.path),
      savedCopy: row.saved_copy === 1,
      createdAt: row.created_at as number,
      pr: pullRequestStatus(row.pr),
    }));
  }

  /** Replaces the active request. Links from earlier requests stay in Artifacts. */
  setArtifactRequest(sessionId: string, artifactIds: number[], note: string | null): void {
    const ids = JSON.stringify(artifactIds);
    this.transaction(() => {
      this.db
        .prepare(
          'INSERT OR REPLACE INTO artifact_requests (session_id, artifact_ids, note, at) VALUES (?, ?, ?, ?)',
        )
        .run(sessionId, ids, note, Date.now());
      this.db
        .prepare(
          `UPDATE artifacts SET shown = 1
           WHERE session_id = ? AND id IN (SELECT value FROM json_each(?))`,
        )
        .run(sessionId, ids);
    });
  }

  artifactRequest(sessionId: string): ArtifactRequest | null {
    const row = this.db
      .prepare('SELECT * FROM artifact_requests WHERE session_id = ?')
      .get(sessionId) as Row | undefined;
    if (!row) return null;
    return {
      id: row.id as number,
      sessionId,
      artifactIds: JSON.parse(row.artifact_ids as string) as number[],
      note: str(row.note),
      at: row.at as number,
    };
  }

  /** False when the request already ended, or a new one replaced it. */
  endArtifactRequest(sessionId: string, requestId: number): boolean {
    return (
      this.db
        .prepare('DELETE FROM artifact_requests WHERE session_id = ? AND id = ?')
        .run(sessionId, requestId).changes > 0
    );
  }

  /** Pull request artifacts of sessions that are not archived. */
  trackedPullRequests(): Array<{
    id: number;
    sessionId: string;
    url: string;
    title: string;
    pr: PullRequestStatus | null;
  }> {
    return (
      this.db
        .prepare(
          `SELECT a.id, a.session_id, a.url, a.title, a.pr FROM artifacts a JOIN sessions s ON s.id = a.session_id
           WHERE a.kind = 'pr' AND a.url IS NOT NULL AND s.state != 'archived'`,
        )
        .all() as Row[]
    ).map((row) => ({
      id: row.id as number,
      sessionId: row.session_id as string,
      url: row.url as string,
      title: row.title as string,
      pr: pullRequestStatus(row.pr),
    }));
  }

  /** Pull request and issue artifacts with a link, of sessions that are not archived. */
  trackedItems(): TrackedItem[] {
    return this.itemArtifacts("s.state != 'archived'");
  }

  /** Pull request and issue artifacts with a link, of sessions archived while in a project. */
  archivedProjectItems(): TrackedItem[] {
    return this.itemArtifacts(
      `s.state = 'archived' AND s.id IN
         (SELECT archived.value FROM projects p, json_each(p.archived_sessions) archived)`,
    );
  }

  private itemArtifacts(where: string): TrackedItem[] {
    return (
      this.db
        .prepare(
          `SELECT a.id, a.session_id, a.kind, a.title, a.url, a.created_at, a.pr, s.parent_id, s.state
           FROM artifacts a
           JOIN sessions s ON s.id = a.session_id
           WHERE a.kind IN ('pr', 'issue') AND a.url IS NOT NULL AND ${where}`,
        )
        .all() as Row[]
    ).map((row) => ({
      id: row.id as number,
      sessionId: row.session_id as string,
      kind: row.kind as 'pr' | 'issue',
      title: row.title as string,
      url: row.url as string,
      createdAt: row.created_at as number,
      pr: pullRequestStatus(row.pr),
      ancestorIds: row.parent_id === null ? [] : this.ancestorsOf(row.session_id as string),
      ended: row.state === 'ended',
    }));
  }

  setPullRequest(artifactId: number, title: string, pr: PullRequestStatus): void {
    this.db
      .prepare('UPDATE artifacts SET pr = ?, title = ? WHERE id = ?')
      .run(JSON.stringify(pr), title, artifactId);
  }

  // Code host items

  /** The items by key. The records are frozen. */
  hostItems(): ReadonlyMap<string, HostItemRecord> {
    return this.cache.rows(HOST_ITEMS, toHostItem);
  }

  /**
   * Keeps a read of an item. `final` is true when the read found it merged or closed. The
   * read clears the error and the missing mark of the item.
   */
  saveHostItem(
    key: string,
    read: {
      kind: 'pr' | 'issue';
      title: string;
      detail: PullRequestDetail | IssueDetail;
      fetchedAt: number;
      final: boolean;
    },
  ): void {
    this.db
      .prepare(
        `INSERT INTO host_items (key, kind, title, detail, fetched_at, seen_open, final_reads)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT (key) DO UPDATE SET kind = ?2, title = ?3, detail = ?4, fetched_at = ?5,
           error = NULL, missing_at = NULL, seen_open = max(seen_open, ?6),
           final_reads = CASE WHEN ?6 = 1 THEN 0 ELSE final_reads + 1 END`,
      )
      .run(
        key,
        read.kind,
        read.title,
        JSON.stringify(read.detail),
        read.fetchedAt,
        read.final ? 0 : 1,
        read.final ? 1 : 0,
      );
  }

  /**
   * Records that the session fixed the entry `entryId` of the item `key` on its own, and that
   * it waits for the owner's review. A new fix of the same entry starts a new review.
   */
  recordHostFix(key: string, entryId: string, threadId: string | null, at: number): void {
    this.db
      .prepare(
        `INSERT INTO host_fixes (key, entry_id, thread_id, fixed_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (key, entry_id) DO UPDATE SET thread_id = excluded.thread_id,
           fixed_at = excluded.fixed_at, reviewed_at = NULL, reopened_at = NULL`,
      )
      .run(key, entryId, threadId, at);
  }

  /** Forgets the fix of the entry `entryId` of the item `key`. */
  removeHostFix(key: string, entryId: string): void {
    this.db.prepare('DELETE FROM host_fixes WHERE key = ? AND entry_id = ?').run(key, entryId);
  }

  /** Marks the fix of an entry as reviewed by the owner, or as reopened when `reopen` is true. */
  reviewHostFix(key: string, entryId: string, at: number, reopen: boolean): void {
    this.db
      .prepare(
        `UPDATE host_fixes SET ${reopen ? 'reopened_at' : 'reviewed_at'} = ? WHERE key = ? AND entry_id = ?`,
      )
      .run(at, key, entryId);
  }

  /** The fixes of every item, by item key. */
  hostFixes(): ReadonlyMap<string, readonly Readonly<HostFix>[]> {
    return this.cache.read('host_fixes', 'hostFixes', () => {
      const fixes = new Map<string, HostFix[]>();
      for (const row of this.db
        .prepare('SELECT * FROM host_fixes ORDER BY fixed_at')
        .all() as Row[]) {
        const key = row.key as string;
        fixes.set(key, [
          ...(fixes.get(key) ?? []),
          {
            entryId: row.entry_id as string,
            threadId: (row.thread_id as string | null) ?? null,
            fixedAt: row.fixed_at as number,
            reviewedAt: (row.reviewed_at as number | null) ?? null,
            reopenedAt: (row.reopened_at as number | null) ?? null,
          },
        ]);
      }
      return fixes;
    });
  }

  /** Replaces the description in the last read of the item `key`, after the owner saved it. */
  setHostItemBody(key: string, body: string): void {
    this.db
      .prepare(`UPDATE host_items SET detail = json_set(detail, '$.body', ?) WHERE key = ?`)
      .run(body, key);
  }

  setHostThreadResolved(key: string, threadId: string, resolved: boolean): void {
    const detail = this.hostItems().get(key)?.detail;
    if (!detail || !('threads' in detail)) return;
    const index = detail.threads.findIndex((thread) => thread.id === threadId);
    if (index < 0) return;
    this.db
      .prepare('UPDATE host_items SET detail = json_set(detail, ?, json(?)) WHERE key = ?')
      .run('$.threads[' + index + '].resolved', JSON.stringify(resolved), key);
  }

  /** Marks that the host has no such item, at `at`. */
  setHostItemMissing(key: string, at: number): void {
    this.db
      .prepare(
        `INSERT INTO host_items (key, missing_at, error) VALUES (?1, ?2, NULL)
         ON CONFLICT (key) DO UPDATE SET missing_at = ?2, error = NULL`,
      )
      .run(key, at);
  }

  /** Keeps why the last read of an item failed. Its last good read stays. */
  setHostItemError(key: string, error: string): void {
    this.db
      .prepare(
        `INSERT INTO host_items (key, error) VALUES (?1, ?2)
         ON CONFLICT (key) DO UPDATE SET error = ?2`,
      )
      .run(key, error);
  }

  /**
   * Deletes the reads, read marks, fixes, sends and questions of the items whose key is not
   * in `keys`. An item in `readOnly` keeps its read alone. When a session tracks it later, the
   * next read counts as its first.
   */
  keepHostItems(keys: Set<string>, readOnly: ReadonlySet<string> = new Set()): void {
    const stale = [...this.hostItems().keys()].filter((key) => !keys.has(key));
    const tables = [
      'host_item_marks',
      'host_fixes',
      'host_sends',
      'host_questions',
      'host_discussions',
      'host_alerts',
      'ci_results',
      'told_reviews',
    ];
    const removes = tables.map((table) => this.db.prepare(`DELETE FROM ${table} WHERE key = ?`));
    const removeRead = this.db.prepare('DELETE FROM host_items WHERE key = ?');
    const forgetFirstRead = this.db.prepare(
      'UPDATE host_items SET baselined = 0 WHERE key = ? AND baselined = 1',
    );
    this.transaction(() => {
      for (const key of stale) {
        for (const remove of removes) remove.run(key);
        (readOnly.has(key) ? forgetFirstRead : removeRead).run(key);
      }
    });
  }

  /** Blocks a second attempt across restarts without claiming delivery. Throws on a duplicate. */
  reserveHostSend(key: string, id: string, at: number): void {
    this.db
      .prepare('INSERT INTO host_sends (key, entry_id, sent_at, skipped) VALUES (?, ?, ?, 2)')
      .run(key, id, at);
  }

  /** Confirms or releases the matching attempt. Leave it reserved if the outcome is unknown. */
  finishHostSend(key: string, id: string, at: number, accepted: boolean): void {
    const action = accepted ? 'UPDATE host_sends SET skipped = 0' : 'DELETE FROM host_sends';
    this.db
      .prepare(action + ' WHERE key = ? AND entry_id = ? AND sent_at = ? AND skipped = 2')
      .run(key, id, at);
  }

  hasHostReservation(key: string, id: string, at: number): boolean {
    return !!this.db
      .prepare(
        'SELECT 1 FROM host_sends WHERE key = ? AND entry_id = ? AND sent_at = ? AND skipped = 2',
      )
      .get(key, id, at);
  }

  /** Forgets that auto-fix sent the entry `id`, so that it can send it again. */
  removeHostSend(key: string, id: string): void {
    this.db.prepare('DELETE FROM host_sends WHERE key = ? AND entry_id = ?').run(key, id);
  }

  skipHostSend(key: string, id: string, at: number): void {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO host_sends (key, entry_id, sent_at, skipped) VALUES (?, ?, ?, 1)',
      )
      .run(key, id, at);
  }

  /**
   * Records the entries that wait when auto-fix is turned on, by item key, in place of the
   * ones recorded at an earlier turn-on, so that auto-fix sends only later entries.
   */
  replaceHostSkips(entries: Map<string, string[]>, at: number): void {
    this.transaction(() => {
      this.db.prepare('DELETE FROM host_sends WHERE skipped = 1').run();
      for (const [key, ids] of entries) for (const id of ids) this.skipHostSend(key, id, at);
    });
  }

  /**
   * Entries sent by item key. With `skipped`, include entries waiting at turn-on and
   * attempts whose delivery is still uncertain.
   */
  hostSends(skipped = false): ReadonlyMap<string, ReadonlySet<string>> {
    const sends = this.cache.read('host_sends', 'hostSends', () => {
      const all = new Map<string, Set<string>>();
      const sent = new Map<string, Set<string>>();
      const sql = 'SELECT key, entry_id, skipped FROM host_sends';
      for (const row of this.db.prepare(sql).all() as Row[]) {
        const key = row.key as string;
        for (const sets of row.skipped === 0 ? [all, sent] : [all])
          sets.set(key, (sets.get(key) ?? new Set()).add(row.entry_id as string));
      }
      return { all, sent };
    });
    return skipped ? sends.all : sends.sent;
  }

  /**
   * Opens a discussion, or keeps an open one with the time it opened. The ref is a review
   * thread, comment or review id, or "conflict". `waitsFor` is the session that owes the owner
   * an answer, or null when it is the turn of the owner.
   */
  openDiscussion(key: string, ref: string, at: number, waitsFor: string | null = null): void {
    this.db
      .prepare(
        `INSERT INTO host_discussions (key, ref, opened_at, waits_for) VALUES (?, ?, ?, ?)
         ON CONFLICT (key, ref) DO UPDATE SET waits_for = excluded.waits_for, stopped = 0`,
      )
      .run(key, ref, at, waitsFor);
  }

  /** Changes whose turn it is in an open discussion. Does nothing when none is open. */
  setDiscussionWait(key: string, ref: string, waitsFor: string | null, stopped = false): void {
    this.db
      .prepare('UPDATE host_discussions SET waits_for = ?, stopped = ? WHERE key = ? AND ref = ?')
      .run(waitsFor, Number(stopped), key, ref);
  }

  /** Marks each discussion that waits for the session as stopped, and returns the item keys. */
  stopDiscussionWaits(sessionId: string): string[] {
    const rows = this.db
      .prepare(
        'UPDATE host_discussions SET stopped = 1 WHERE waits_for = ? AND stopped = 0 RETURNING key',
      )
      .all(sessionId) as Row[];
    return [...new Set(rows.map((row) => row.key as string))];
  }

  hasDiscussion(key: string, ref: string): boolean {
    return this.hostDiscussions().get(key)?.has(ref) ?? false;
  }

  /** The time each open discussion started, by item key and then by ref. */
  hostDiscussions(): ReadonlyMap<string, ReadonlyMap<string, number>> {
    return this.discussions().open;
  }

  /**
   * The session that owes the owner an answer in each open discussion, by item key and then by
   * ref. `stopped` is true when its turn ended without the answer.
   */
  discussionWaits(): ReadonlyMap<string, ReadonlyMap<string, Readonly<DiscussionWait>>> {
    return this.discussions().waits;
  }

  private discussions() {
    return this.cache.read('host_discussions', 'discussions', () => {
      const open = new Map<string, Map<string, number>>();
      const waits = new Map<string, Map<string, DiscussionWait>>();
      for (const row of this.db.prepare('SELECT * FROM host_discussions').all() as Row[]) {
        const key = row.key as string;
        const ref = row.ref as string;
        open.set(key, (open.get(key) ?? new Map()).set(ref, row.opened_at as number));
        if (row.waits_for === null) continue;
        const wait = { sessionId: row.waits_for as string, stopped: row.stopped === 1 };
        waits.set(key, (waits.get(key) ?? new Map()).set(ref, wait));
      }
      return { open, waits };
    });
  }

  clearHostItemMark(key: string, id: string): void {
    this.db.prepare('DELETE FROM host_item_marks WHERE key = ? AND entry_id = ?').run(key, id);
  }

  closeDiscussion(key: string, ref: string): void {
    this.db.prepare('DELETE FROM host_discussions WHERE key = ? AND ref = ?').run(key, ref);
  }

  /**
   * Records the question that a session asked the owner about an entry of the item `key`.
   * `ref` is the id of the review thread, of the comment or review, or "conflict". It takes
   * the place of an earlier question about that entry, and an answer to an earlier question
   * that is still open answers this one.
   */
  setHostQuestion(
    key: string,
    ref: string,
    question: string,
    at: number,
    by: { sessionId: string; commentId: number } | null = null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO host_questions (key, ref, question, asked_at, answers_from, session_id, comment_id, reply_id)
         VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6, (
           SELECT json_extract(t.value, '$.comments[#-1].id')
           FROM host_items i, json_each(i.detail, '$.threads') t
           WHERE i.key = ?1 AND json_extract(t.value, '$.id') = ?2
         ))
         ON CONFLICT (key, ref) DO UPDATE SET question = ?3, asked_at = ?4, session_id = ?5,
           comment_id = ?6, reply_id = excluded.reply_id,
           answers_from = CASE WHEN closed_at IS NULL THEN COALESCE(answers_from, asked_at) ELSE ?4 END,
           closed_at = NULL`,
      )
      .run(key, ref, question, at, by?.sessionId ?? null, by?.commentId ?? null);
  }

  /**
   * Closes an open question at the time `at` without an answer in the app. A reply that the owner
   * wrote on the code host before that time still answers it.
   */
  closeHostQuestion(key: string, ref: string, at: number): void {
    this.db
      .prepare(
        'UPDATE host_questions SET closed_at = ? WHERE key = ? AND ref = ? AND closed_at IS NULL',
      )
      .run(at, key, ref);
  }

  openHostQuestion(key: string, ref: string) {
    const row = this.db
      .prepare('SELECT * FROM host_questions WHERE key = ? AND ref = ? AND closed_at IS NULL')
      .get(key, ref);
    if (!row) return null;
    return {
      question: row.question as string,
      askedAt: row.asked_at as number,
      replyId: str(row.reply_id),
      sessionId: row.session_id as string | null,
      commentId: row.comment_id as number | null,
    };
  }

  /** Only the asking session can acknowledge a terminal answer to a current question. */
  pendingQuestions(sessionId: string) {
    return this.db
      .prepare(
        'SELECT key, ref, question, comment_id, asked_at FROM host_questions WHERE session_id = ? AND closed_at IS NULL',
      )
      .all(sessionId)
      .map((row) => ({
        key: row.key as string,
        ref: row.ref as string,
        question: row.question as string,
        commentId: row.comment_id as number,
        askedAt: row.asked_at as number,
      }));
  }

  /** The open and closed questions whose asker is known, by item key and then by ref. */
  answerableQuestions(): ReadonlyMap<string, ReadonlyMap<string, Readonly<AnswerableQuestion>>> {
    return this.questions().answerable;
  }

  acceptsHostAnswer(key: string, ref: string, askedAt: number, answeredAt: number): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM host_questions WHERE key = ?1 AND ref = ?2 AND asked_at = ?3
       AND COALESCE(answers_from, asked_at) <= ?4 AND (closed_at IS NULL OR closed_at >= ?4)`,
      )
      .get(key, ref, askedAt, answeredAt);
  }

  clearHostQuestion(key: string, ref: string): void {
    this.db.prepare('DELETE FROM host_questions WHERE key = ? AND ref = ?').run(key, ref);
  }

  /** The open questions of the sessions, by item key and then by ref. */
  hostQuestions(): ReadonlyMap<string, ReadonlyMap<string, Readonly<OpenQuestion>>> {
    return this.questions().open;
  }

  private questions() {
    return this.cache.read('host_questions', 'questions', () => {
      const open = new Map<string, Map<string, OpenQuestion>>();
      const answerable = new Map<string, Map<string, AnswerableQuestion>>();
      for (const row of this.db.prepare('SELECT * FROM host_questions').all() as Row[]) {
        const key = row.key as string;
        const ref = row.ref as string;
        const text = row.question as string;
        const closedAt = (row.closed_at as number | null) ?? null;
        if (closedAt === null) {
          const item = open.get(key) ?? new Map<string, OpenQuestion>();
          open.set(key, item.set(ref, { text, at: row.asked_at as number }));
        }
        // A question from before the column can be private, so its answer must not start a fix.
        if (row.session_id === null) continue;
        const item = answerable.get(key) ?? new Map<string, AnswerableQuestion>();
        const asked = {
          text,
          askedAt: row.asked_at as number,
          sessionId: row.session_id as string,
          privateId: (row.comment_id as number) < 0 ? (row.comment_id as number) : null,
          from: (row.answers_from ?? row.asked_at) as number,
          closedAt,
        };
        answerable.set(key, item.set(ref, asked));
      }
      return { open, answerable };
    });
  }

  /** Records the alerts `ids` of the item `key` as sent. */
  addHostAlerts(key: string, ids: string[], at: number): void {
    const insert = this.db.prepare(
      'INSERT OR IGNORE INTO host_alerts (key, alert_id, at) VALUES (?, ?, ?)',
    );
    this.transaction(() => {
      for (const id of ids) insert.run(key, id, at);
    });
  }

  removeHostAlert(key: string, id: string): void {
    this.db.prepare('DELETE FROM host_alerts WHERE key = ? AND alert_id = ?').run(key, id);
  }

  /** The ids of the alerts that were sent, by item key. */
  hostAlerts(): Map<string, Set<string>> {
    const alerts = new Map<string, Set<string>>();
    for (const row of this.db.prepare('SELECT key, alert_id FROM host_alerts').all() as Row[]) {
      const key = row.key as string;
      alerts.set(key, (alerts.get(key) ?? new Set()).add(row.alert_id as string));
    }
    return alerts;
  }

  /**
   * Records the CI result `outcome` on the commit `commit` of the pull request `key` with the
   * status `status`, in place of its earlier result. False, and no change, when that commit and
   * outcome is already recorded, whatever its status.
   */
  recordCiResult(
    key: string,
    commit: string,
    outcome: CiResultRecord['outcome'],
    status: CiResultRecord['status'],
    at: number,
  ): boolean {
    const known = this.ciResult(key);
    if (known && known.commit === commit && known.outcome === outcome) return false;
    this.db
      .prepare(
        `INSERT INTO ci_results (key, commit_oid, outcome, status, found_at, confirmed)
         VALUES (?, ?, ?, ?, ?, 1)
         ON CONFLICT (key) DO UPDATE SET commit_oid = excluded.commit_oid,
           outcome = excluded.outcome, status = excluded.status, found_at = excluded.found_at,
           confirmed = 1, told = NULL`,
      )
      .run(key, commit, outcome, status, at);
    return true;
  }

  /** The last CI result of the pull request `key`, or null when none is recorded. */
  ciResult(key: string): CiResultRecord | null {
    const row = this.db.prepare('SELECT * FROM ci_results WHERE key = ?').get(key) as
      Row | undefined;
    return row ? toCiResult(row) : null;
  }

  /** Forgets the CI result of the pull request `key`, so that the next one counts as new. */
  removeCiResult(key: string): void {
    this.db.prepare('DELETE FROM ci_results WHERE key = ?').run(key);
  }

  /** What the session of the pull request `key` knows of its review, or null when nothing is kept. */
  toldReview(key: string): ToldReview | null {
    const row = this.db.prepare('SELECT * FROM told_reviews WHERE key = ?').get(key) as
      Row | undefined;
    return row
      ? { approvalIds: json<string[]>(row.approval_ids, []), approved: row.approved === 1 }
      : null;
  }

  setToldReview(key: string, told: ToldReview | null): void {
    if (!told) this.db.prepare('DELETE FROM told_reviews WHERE key = ?').run(key);
    else
      this.db
        .prepare(
          'INSERT OR REPLACE INTO told_reviews (key, approval_ids, approved) VALUES (?, ?, ?)',
        )
        .run(key, JSON.stringify(told.approvalIds), Number(told.approved));
  }

  dueCiResults(): CiResultRecord[] {
    const rows = this.db.prepare(`SELECT * FROM ci_results WHERE status = 'due'`).all() as Row[];
    return rows.map(toCiResult);
  }

  /**
   * Sets the status of the CI result of the pull request `key`. With `of`, only while that
   * result is still the one recorded, so that a newer result keeps its own status. With
   * the status "sent", give `told`, which says who got the result.
   */
  setCiResultStatus(
    key: string,
    status: 'sent' | 'dropped',
    of?: { commit: string; outcome: CiResultRecord['outcome'] },
    told: ToldCiResult | null = null,
  ): void {
    const toldJson = told && JSON.stringify(told);
    const set = 'UPDATE ci_results SET status = ?, told = ? WHERE key = ?';
    if (!of) {
      this.db.prepare(set).run(status, toldJson, key);
      return;
    }
    this.db
      .prepare(`${set} AND commit_oid = ? AND outcome = ?`)
      .run(status, toldJson, key, of.commit, of.outcome);
  }

  setCiResultConfirmed(key: string, confirmed: boolean): void {
    this.db
      .prepare('UPDATE ci_results SET confirmed = ? WHERE key = ?')
      .run(confirmed ? 1 : 0, key);
  }

  /**
   * Stores the value under the name unless the name has a value, and returns the value that the
   * name holds then. Of two daemons that call it at once, both get the same value.
   */
  valueOnce(name: string, value: string): string {
    this.db
      .prepare(
        'INSERT INTO daemon_values (name, value) VALUES (?, ?) ON CONFLICT (name) DO NOTHING',
      )
      .run(name, value);
    return this.value(name)!;
  }

  hasTurnResult(sessionId: string, key: string, at: number): boolean {
    return !!this.db
      .prepare('SELECT 1 FROM turn_results WHERE session_id = ? AND request_key = ? AND at >= ?')
      .get(sessionId, key, at);
  }

  saveTurnResult(sessionId: string, key: string, at: number): void {
    this.db
      .prepare(
        `INSERT INTO turn_results (session_id, request_key, at) VALUES (?, ?, ?)
       ON CONFLICT (session_id, request_key) DO UPDATE SET at = max(at, excluded.at)`,
      )
      .run(sessionId, key, at);
  }

  clearTurnResults(sessionId: string, before: number, delayed: boolean): void {
    this.db
      .prepare(
        `DELETE FROM turn_results WHERE session_id = ?
         AND (at < ? OR (? = 0 AND request_key GLOB 'tool:*'))`,
      )
      .run(sessionId, before, Number(delayed));
  }

  /** A value that the daemon keeps for itself, or null. */
  value(name: string): string | null {
    const row = this.db.prepare('SELECT value FROM daemon_values WHERE name = ?').get(name) as
      Row | undefined;
    return (row?.value as string | undefined) ?? null;
  }

  /** Sets a value that the daemon keeps for itself, or deletes it with null. */
  setValue(name: string, value: string | null): void {
    if (value === null) this.db.prepare('DELETE FROM daemon_values WHERE name = ?').run(name);
    else
      this.db
        .prepare(
          'INSERT INTO daemon_values (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value',
        )
        .run(name, value);
  }

  /** Marks the comments and reviews `ids` of the item `key` as read at `at`. */
  markHostItemRead(key: string, ids: string[], at: number): void {
    this.transaction(() => this.insertMarks(key, ids, at));
  }

  /** Marks the ids of everything on an item at its first read as read, once. */
  baselineHostItem(key: string, ids: string[], at: number): void {
    this.transaction(() => {
      this.insertMarks(key, ids, at);
      this.db.prepare('UPDATE host_items SET baselined = 1 WHERE key = ?').run(key);
    });
  }

  private insertMarks(key: string, ids: string[], at: number): void {
    const mark = this.db.prepare(
      `INSERT INTO host_item_marks (key, entry_id, read_at) VALUES (?, ?, ?)
       ON CONFLICT (key, entry_id) DO UPDATE SET read_at = MAX(read_at, excluded.read_at)`,
    );
    for (const id of ids) mark.run(key, id, at);
  }

  /** The owner's read marks of every item: by item key, the time each id was read. */
  hostItemMarks(): ReadonlyMap<string, ReadonlyMap<string, number>> {
    return this.cache.read('host_item_marks', 'hostItemMarks', () => {
      const marks = new Map<string, Map<string, number>>();
      for (const row of this.db.prepare('SELECT * FROM host_item_marks').all() as Row[]) {
        const key = row.key as string;
        const item = marks.get(key) ?? new Map<string, number>();
        item.set(row.entry_id as string, row.read_at as number);
        marks.set(key, item);
      }
      return marks;
    });
  }

  // Explanations

  replaceExplanations(
    sessionId: string,
    root: string,
    changes: Array<{ title: string; summary: string; files: ExplanationFile[] }>,
  ): void {
    this.transaction(() => {
      this.db
        .prepare('DELETE FROM explanations WHERE session_id = ? AND root = ?')
        .run(sessionId, root);
      const insert = this.db.prepare(
        'INSERT INTO explanations (session_id, root, position, title, summary, files, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      changes.forEach((change, position) =>
        insert.run(
          sessionId,
          root,
          position,
          change.title,
          change.summary,
          JSON.stringify(change.files),
          Date.now(),
        ),
      );
    });
  }

  explanationsOf(sessionId: string, root: string): Explanation[] {
    return (
      this.db
        .prepare('SELECT * FROM explanations WHERE session_id = ? AND root = ? ORDER BY position')
        .all(sessionId, root) as Row[]
    ).map((row) => ({
      id: row.id as number,
      root: row.root as string,
      position: row.position as number,
      title: row.title as string,
      summary: row.summary as string,
      files: json<ExplanationFile[]>(row.files, []),
    }));
  }

  // Test links and coverage

  upsertTestLink(sessionId: string, link: Omit<TestLinkRecord, 'check' | 'checkedAt'>): void {
    this.db
      .prepare(
        `INSERT INTO test_links (session_id, root, code_path, test_path, notes, coverage_path)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (session_id, root, code_path, test_path) DO UPDATE SET notes = excluded.notes,
         coverage_path = excluded.coverage_path, "check" = 'unchecked', checked_at = NULL`,
      )
      .run(
        sessionId,
        link.root,
        link.codePath,
        link.testPath,
        JSON.stringify(link.notes),
        link.coveragePath,
      );
  }

  setTestLinkCheck(
    sessionId: string,
    root: string,
    codePath: string,
    testPath: string,
    check: TestLinkCheck,
  ): void {
    this.db
      .prepare(
        `UPDATE test_links SET "check" = ?, checked_at = ? WHERE session_id = ? AND root = ? AND code_path = ? AND test_path = ?`,
      )
      .run(check, Date.now(), sessionId, root, codePath, testPath);
  }

  testLinksOf(sessionId: string, root: string): TestLinkRecord[] {
    return (
      this.db
        .prepare('SELECT * FROM test_links WHERE session_id = ? AND root = ?')
        .all(sessionId, root) as Row[]
    ).map((row) => ({
      root: row.root as string,
      codePath: row.code_path as string,
      testPath: row.test_path as string,
      notes: json<LineNote[]>(row.notes, []),
      coveragePath: str(row.coverage_path),
      check: row.check as TestLinkCheck,
      checkedAt: (row.checked_at as number | null) ?? null,
    }));
  }

  /** Adds a report and replaces the earlier reports of the session for the same root. */
  addCoverage(sessionId: string, report: Omit<CoverageRecord, 'id' | 'at'>): number {
    const result = this.db
      .prepare(
        'INSERT INTO coverage_reports (session_id, root, path, format, file_times, lines, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        sessionId,
        report.root,
        report.path,
        report.format,
        JSON.stringify(report.fileTimes),
        JSON.stringify(report.lines),
        Date.now(),
      );
    const id = Number(result.lastInsertRowid);
    this.db
      .prepare('DELETE FROM coverage_reports WHERE session_id = ? AND root = ? AND id <> ?')
      .run(sessionId, report.root, id);
    return id;
  }

  latestCoverageId(sessionId: string, root: string): number | null {
    const row = this.db
      .prepare(
        'SELECT id FROM coverage_reports WHERE session_id = ? AND root = ? ORDER BY at DESC, id DESC LIMIT 1',
      )
      .get(sessionId, root);
    return row ? Number(row.id) : null;
  }

  latestCoverage(sessionId: string, root: string): CoverageRecord | null {
    const row = this.db
      .prepare(
        'SELECT * FROM coverage_reports WHERE session_id = ? AND root = ? ORDER BY at DESC, id DESC LIMIT 1',
      )
      .get(sessionId, root) as Row | undefined;
    if (!row) return null;
    return {
      id: row.id as number,
      root: row.root as string,
      path: row.path as string,
      format: row.format as string,
      fileTimes: json<Record<string, number>>(row.file_times, {}),
      lines: json<Record<string, { ran: number[]; missed: number[] }>>(row.lines, {}),
      at: row.at as number,
    };
  }

  // Threads

  createThread(input: {
    sessionId: string;
    root: string;
    path: string;
    fromLine: number | null;
    toLine: number | null;
    host?: HostThreadRef | null;
    resolved?: boolean;
    /** The pinned head that the lines belong to, for a private thread of a review session. */
    writtenAt?: string | null;
    about?: ThreadAbout;
  }): number {
    const { last: id } = this.db
      .prepare('UPDATE thread_ids SET last = last + 1 RETURNING last')
      .get() as { last: number };
    this.db
      .prepare(
        'INSERT INTO threads (id, session_id, root, path, from_line, to_line, resolved, host_ref, written_at, about, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id,
        input.sessionId,
        input.root,
        input.path,
        input.fromLine,
        input.toLine,
        input.resolved ? 1 : 0,
        input.host ? JSON.stringify(input.host) : null,
        input.writtenAt ?? null,
        input.about ? JSON.stringify(input.about) : null,
        Date.now(),
      );
    return id;
  }

  findHostThread(sessionId: string, threadId: string): number | null {
    const row = this.db
      .prepare(
        `SELECT id FROM threads WHERE session_id = ? AND json_extract(host_ref, '$.threadId') = ?`,
      )
      .get(sessionId, threadId) as Row | undefined;
    return (row?.id as number | undefined) ?? null;
  }

  localComment(threadId: number, body: string): PendingComment {
    const prior = this.pendingComment(threadId);
    const at = Date.now();
    const earlier =
      prior && 'local' in prior
        ? [...(prior.earlier ?? []), { body: prior.local, at: prior.at ?? at }]
        : undefined;
    return { local: body, at, ...(earlier && { earlier }) };
  }

  pendingComment(id: number): PendingComment | null {
    const sql =
      id < 0
        ? 'SELECT pending_answer AS data FROM messages WHERE id = ?'
        : 'SELECT pending_comment AS data FROM threads WHERE id = ?';
    return json<PendingComment | null>(this.db.prepare(sql).get(Math.abs(id))?.data, null);
  }

  setPendingComment(id: number, pending: PendingComment | null): void {
    const sql =
      id < 0
        ? 'UPDATE messages SET pending_answer = ? WHERE id = ?'
        : 'UPDATE threads SET pending_comment = ? WHERE id = ?';
    this.db.prepare(sql).run(pending ? JSON.stringify(pending) : null, Math.abs(id));
  }

  updateThread(
    id: number,
    patch: {
      resolved?: boolean;
      host?: HostThreadRef;
      path?: string;
      fromLine?: number | null;
      toLine?: number | null;
      fix?: boolean;
      /** Null when the lines follow no head any more. */
      writtenAt?: string | null;
      about?: ThreadAbout;
      appliedAt?: number;
    },
  ): void {
    const columns: Array<[string, string | number | null]> = [];
    if (patch.resolved !== undefined) columns.push(['resolved', patch.resolved ? 1 : 0]);
    if (patch.fix !== undefined) columns.push(['fix', patch.fix ? 1 : 0]);
    if (patch.host !== undefined) columns.push(['host_ref', JSON.stringify(patch.host)]);
    if (patch.path !== undefined) columns.push(['path', patch.path]);
    if (patch.fromLine !== undefined) columns.push(['from_line', patch.fromLine]);
    if (patch.toLine !== undefined) columns.push(['to_line', patch.toLine]);
    if (patch.writtenAt !== undefined) columns.push(['written_at', patch.writtenAt]);
    if (patch.about !== undefined) columns.push(['about', JSON.stringify(patch.about)]);
    if (patch.appliedAt !== undefined) columns.push(['applied_at', patch.appliedAt]);
    if (columns.length === 0) return;
    const sets = columns.map(([column]) => `${column} = ?`).join(', ');
    this.db
      .prepare(`UPDATE threads SET ${sets} WHERE id = ?`)
      .run(...columns.map(([, value]) => value), id);
  }

  addMessage(input: {
    threadId: number;
    author: MessageAuthor;
    authorName: string;
    body: string;
    at?: number;
    posted?: boolean;
    fromTranscript?: boolean;
    hostId?: string | null;
    quoteId?: number | undefined;
    requestId?: number;
    privateReplyPending?: boolean;
  }): number {
    const result = this.db
      .prepare(
        `INSERT INTO messages (id, thread_id, author, author_name, body, at, posted, from_transcript, host_id, quote_id, request_id, private_reply_pending)
         VALUES (${nextMessageId}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (thread_id, host_id) DO UPDATE
           SET body = excluded.body, author_name = excluded.author_name
           WHERE messages.author = 'host' AND excluded.author = 'host'
             AND (messages.body <> excluded.body OR messages.author_name <> excluded.author_name)
         RETURNING id`,
      )
      .get(
        input.threadId,
        input.author,
        input.authorName,
        input.body,
        input.at ?? Date.now(),
        input.posted ? 1 : 0,
        input.fromTranscript ? 1 : 0,
        input.hostId ?? null,
        input.quoteId ?? null,
        input.requestId ?? null,
        input.privateReplyPending === undefined ? null : Number(input.privateReplyPending),
      );
    return Number(result?.id ?? 0);
  }

  /** Only a new thread rules out a reply to earlier work while Gemini's receipt was missing. */
  linkFirstFixReplies(threadId: number, requestId: number, receivedAt: number): void {
    this.db
      .prepare(
        `UPDATE messages SET request_id = ?
         WHERE thread_id = ? AND id < ? AND at >= ? AND author = 'agent'
         AND from_transcript = 0 AND private_reply_pending IS NULL AND request_id IS NULL`,
      )
      .run(requestId, threadId, requestId, receivedAt);
  }

  keepUnsentComment(threadId: number, body: string): void {
    this.addMessage({
      threadId,
      author: 'you',
      authorName: 'You (not sent)',
      body,
      privateReplyPending: false,
    });
  }

  discardUnsentComment(threadId: number, privateId: number | null, created: boolean): void {
    this.transaction(() => {
      if (privateId !== null)
        this.db
          .prepare(
            'DELETE FROM messages WHERE thread_id = ? AND id = ? AND private_reply_pending = 1',
          )
          .run(threadId, privateId);
      if (created)
        this.db
          .prepare(
            `DELETE FROM threads WHERE id = ? AND NOT EXISTS (
              SELECT 1 FROM messages WHERE thread_id = ? AND author <> 'host'
            )`,
          )
          .run(threadId, threadId);
    });
  }

  endPrivateReplyWait(threadId: number, messageId: number): void {
    this.db
      .prepare(
        'UPDATE messages SET private_reply_pending = 0 WHERE thread_id = ? AND id = ? AND private_reply_pending = 1',
      )
      .run(threadId, messageId);
  }

  geminiStops(sessionId: string) {
    return json<number[]>(this.value('gemini-stops:' + sessionId), []);
  }

  recordGeminiStop(sessionId: string, at: number) {
    const times = this.geminiStops(sessionId);
    if (!times.includes(at))
      this.setValue('gemini-stops:' + sessionId, JSON.stringify([...times, at]));
  }

  geminiCancellations(sessionId: string) {
    return json<number[]>(this.value('gemini-canceled:' + sessionId), []);
  }

  recordGeminiCancellation(sessionId: string, at: number) {
    const times = this.geminiCancellations(sessionId);
    if (!times.includes(at))
      this.setValue('gemini-canceled:' + sessionId, JSON.stringify([...times, at]));
  }

  recoveredGeminiReplies(sessionId: string) {
    const replies = json<RecoveredGeminiReply[]>(this.value('gemini-replies:' + sessionId), []);
    for (const post of this.geminiPosts.values()) {
      if (post.sessionId === sessionId) replies.push(post.reply);
    }
    return replies;
  }

  /** Keep the selected text through an uncertain write. Only a definite refusal releases queued changes. */
  holdGeminiReply(sessionId: string, messageId: number) {
    const reply = this.recoveredGeminiReplies(sessionId).find((r) => r.messageId === messageId);
    if (!reply) return;
    this.setRecoveredGeminiReply(sessionId, null, messageId);
    this.geminiPosts.set(messageId, { sessionId, reply });
    return (rejected: boolean) => {
      const post = this.geminiPosts.get(messageId);
      this.geminiPosts.delete(messageId);
      if (!rejected || !post) return false;
      return this.transaction(() => {
        if (post.revision !== undefined)
          return this.reviseGeminiReply(sessionId, post.reply, post.revision, post.answered);
        this.setRecoveredGeminiReply(sessionId, post.reply);
        return false;
      });
    };
  }

  setRecoveredGeminiReply(
    sessionId: string,
    reply: RecoveredGeminiReply | null,
    oldId = reply?.messageId,
  ) {
    const replies = this.recoveredGeminiReplies(sessionId).filter(
      (r) =>
        r.messageId !== oldId &&
        !(r.withdrawn && reply && r.promptAt === reply.promptAt && r.commentId === reply.commentId),
    );
    if (reply?.latest) {
      for (const previous of replies) previous.latest = false;
    }
    if (reply) replies.push(reply);
    const saved = replies.filter((r) => !this.geminiPosts.has(r.messageId));
    this.setValue('gemini-replies:' + sessionId, saved.length ? JSON.stringify(saved) : null);
  }

  reviseGeminiReply(
    sessionId: string,
    reply: RecoveredGeminiReply,
    answer: { text: string; at: number } | null,
    answered = false,
  ) {
    const { messageId, commentId } = reply;
    return this.transaction(() => {
      const current = this.getMessage(messageId);
      if (
        !current?.fromTranscript ||
        current.author !== 'agent' ||
        current.postedToHost ||
        this.getThread(current.threadId)?.sessionId !== sessionId
      ) {
        this.setRecoveredGeminiReply(sessionId, null, messageId);
        return false;
      }
      const post = this.geminiPosts.get(messageId);
      const previousAt = post?.revision?.at ?? current.at;
      if (
        answer &&
        answer.at < previousAt &&
        !afterGeminiTurn(previousAt, reply.nextPromptAt, reply.stoppedAt)
      )
        return false;
      if (post) {
        const repliedToFollowUp =
          reply.nextPromptAt !== undefined &&
          reply.possibleReplyAt !== undefined &&
          reply.nextPromptAt <= reply.possibleReplyAt;
        if (post.answered && !repliedToFollowUp) return false;
        post.answered = answered;
        post.reply = reply;
        post.revision = answer;
        return false;
      }
      if (answer && current.body === answer.text) {
        if (answer.at !== current.at)
          this.db.prepare('UPDATE messages SET at = ? WHERE id = ?').run(answer.at, messageId);
        this.setRecoveredGeminiReply(sessionId, reply);
        return answer.at !== current.at;
      }
      if (messageId > Number(this.value('retired-message-id')))
        this.setValue('retired-message-id', String(messageId));
      if (answer) {
        const updated = this.db
          .prepare(
            `UPDATE messages SET id = ${nextMessageId}, body = ?, at = ? WHERE id = ? RETURNING id`,
          )
          .get(answer.text, answer.at, messageId)!;
        this.setRecoveredGeminiReply(
          sessionId,
          { ...reply, messageId: Number(updated.id) },
          messageId,
        );
      } else {
        // A cancellation or a direct reply can arrive before its prompt appears in the transcript.
        this.setRecoveredGeminiReply(sessionId, { ...reply, withdrawn: true });
        this.db.prepare('DELETE FROM messages WHERE id = ?').run(messageId);
        if (commentId < 0 && !answered && !reply.answeredDirectly)
          this.db
            .prepare(
              "UPDATE messages SET private_reply_pending = 1 WHERE id = ? AND thread_id = ? AND author = 'you'",
            )
            .run(-commentId, current.threadId);
      }
      return true;
    });
  }

  addAgentReply(
    commentId: number,
    reply: Omit<Parameters<Store['addMessage']>[0], 'author'>,
    prompt?: { at: number; uncertain: boolean },
  ): number {
    return this.transaction(() => {
      if (!reply.fromTranscript && (prompt || commentId < 0)) {
        const thread = this.getThread(reply.threadId);
        if (thread) {
          for (const previous of this.recoveredGeminiReplies(thread.sessionId)) {
            if (previous.commentId !== commentId) continue;
            if (previous.promptAt !== prompt?.at) {
              if (commentId < 0) {
                previous.answeredDirectly = true;
                this.setRecoveredGeminiReply(thread.sessionId, previous);
              }
            } else if (
              previous.withdrawn ||
              commentId < 0 ||
              (previous.latest && previous.messageId === lastPublicMessage(thread)?.id)
            ) {
              previous.possibleReplyAt ??= reply.at ?? Date.now();
              if (commentId < 0) previous.answeredDirectly = true;
              if (previous.withdrawn || prompt.uncertain)
                this.setRecoveredGeminiReply(thread.sessionId, previous);
              else this.reviseGeminiReply(thread.sessionId, previous, null, true);
            }
          }
        }
      }
      if (commentId < 0) this.endPrivateReplyWait(reply.threadId, -commentId);
      return this.addMessage({
        ...reply,
        author: 'agent',
        ...(commentId < 0 ? { privateReplyPending: false } : {}),
      });
    });
  }

  /**
   * Marks a message as posted to the code host with the id of its copy there. A copy that a poll
   * already added to the thread is merged into the message.
   */
  markPosted(messageId: number, hostId: string): void {
    this.transaction(() => {
      this.db
        .prepare(
          `DELETE FROM messages WHERE host_id = ? AND id != ? AND author = 'host'
           AND thread_id = (SELECT thread_id FROM messages WHERE id = ?)`,
        )
        .run(hostId, messageId, messageId);
      this.db
        .prepare('UPDATE messages SET posted = 1, host_id = ? WHERE id = ?')
        .run(hostId, messageId);
    });
  }

  /**
   * The code host comment ids of the messages that were written here and posted, in every
   * copy of one review thread on a code host.
   */
  postedHostIds(hostThreadId: string): Set<string> {
    const rows = this.db
      .prepare(
        `SELECT m.host_id FROM messages m JOIN threads t ON t.id = m.thread_id
         WHERE json_extract(t.host_ref, '$.threadId') = ? AND m.author != 'host'
         AND m.host_id IS NOT NULL`,
      )
      .all(hostThreadId) as Row[];
    return new Set(rows.map((row) => row.host_id as string));
  }

  /** Agent replies across sessions, with the owner request that preceded each reply in its copy. */
  postedAgentReplies(
    hostIds: string[],
  ): Map<string, { agent: string; requestedBy: string | null }> {
    if (!hostIds.length) return new Map();
    const rows = this.db
      .prepare(
        `SELECT m.host_id, m.author_name,
        (SELECT q.author_name FROM messages q
         WHERE q.thread_id = m.thread_id AND q.author = 'you'
         AND (q.id = m.request_id OR (m.request_id IS NULL AND q.id < m.id))
         AND q.private_reply_pending IS NULL AND m.private_reply_pending IS NULL
         ORDER BY q.at DESC, q.id DESC LIMIT 1) AS requested_by
       FROM messages m WHERE m.author = 'agent' AND m.posted = 1
       AND m.host_id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(hostIds)) as Row[];
    return new Map(
      rows.map((row) => [
        row.host_id as string,
        {
          agent: row.author_name as string,
          requestedBy: str(row.requested_by),
        },
      ]),
    );
  }

  /** Every copy of one review thread on a code host, in every session, oldest first. */
  hostThreadCopies(hostThreadId: string): Thread[] {
    return (
      this.db
        .prepare(`SELECT * FROM threads WHERE json_extract(host_ref, '$.threadId') = ? ORDER BY id`)
        .all(hostThreadId) as Row[]
    ).map((row) => this.toThread(row));
  }

  /** The code host comment id of each message in these threads that has one, by message id. */
  hostIdsOf(threadIds: number[]): Map<number, string> {
    const rows = this.db
      .prepare(
        `SELECT id, host_id FROM messages
         WHERE host_id IS NOT NULL AND thread_id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(threadIds)) as Row[];
    return new Map(rows.map((row) => [row.id as number, row.host_id as string]));
  }

  getMessage(messageId: number): Message | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId) as
      Row | undefined;
    return row ? toMessage(row) : null;
  }

  getThread(id: number): Thread | null {
    const row = this.db.prepare('SELECT * FROM threads WHERE id = ?').get(id) as Row | undefined;
    return row ? this.toThread(row) : null;
  }

  threadsOf(sessionId: string): Thread[] {
    return (
      this.db
        .prepare('SELECT * FROM threads WHERE session_id = ? ORDER BY created_at')
        .all(sessionId) as Row[]
    ).map((row) => this.toThread(row));
  }

  /** The pinned head that the lines of each thread of the session belong to, by thread id. */
  threadsWrittenAt(sessionId: string): Map<number, string> {
    const rows = this.db
      .prepare('SELECT id, written_at FROM threads WHERE session_id = ? AND written_at IS NOT NULL')
      .all(sessionId) as Row[];
    return new Map(rows.map((row) => [row.id as number, row.written_at as string]));
  }

  /** The discussion of the review session about `about`, or null when there is none. */
  discussionAbout(sessionId: string, about: ThreadAbout): Thread | null {
    const id = 'id' in about ? about.id : undefined;
    return (
      this.threadsOf(sessionId).find(
        ({ about: other }) =>
          other?.kind === about.kind && ('id' in other ? other.id : undefined) === id,
      ) ?? null
    );
  }

  requestsAwaitingAgent(sessionId: string): Message[] {
    return this.threadsOf(sessionId).flatMap((thread) => {
      const publicMessage = lastPublicMessage(thread);
      return thread.messages.filter(
        (m) =>
          m.privateReplyPending || (!thread.resolved && m === publicMessage && m.author === 'you'),
      );
    });
  }

  private toThread(row: Row): Thread {
    const messages = (
      this.db
        .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY at, id')
        .all(row.id as number) as Row[]
    ).map(toMessage);
    return {
      id: row.id as number,
      sessionId: row.session_id as string,
      root: row.root as string,
      path: row.path as string,
      fromLine: (row.from_line as number | null) ?? null,
      toLine: (row.to_line as number | null) ?? null,
      resolved: row.resolved === 1,
      host: json<HostThreadRef | null>(row.host_ref, null),
      fix: row.fix === 1,
      createdAt: row.created_at as number,
      messages,
      ...(row.about ? { about: json<ThreadAbout>(row.about, { kind: 'overall' }) } : {}),
      ...(row.applied_at ? { appliedAt: row.applied_at as number } : {}),
    };
  }

  // Review marks

  setReviewed(sessionId: string, root: string, path: string, reviewed: boolean): void {
    if (reviewed) {
      this.db
        .prepare(
          'INSERT INTO reviewed (session_id, root, path) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
        )
        .run(sessionId, root, path);
    } else {
      this.db
        .prepare('DELETE FROM reviewed WHERE session_id = ? AND root = ? AND path = ?')
        .run(sessionId, root, path);
    }
  }

  reviewedOf(sessionId: string, root: string): Set<string> {
    const rows = this.db
      .prepare('SELECT path FROM reviewed WHERE session_id = ? AND root = ?')
      .all(sessionId, root) as Row[];
    return new Set(rows.map((row) => row.path as string));
  }

  // Reviews of pull requests

  insertReview(record: ReviewRecord): void {
    const keys = Object.keys(reviewColumns) as Array<keyof typeof reviewColumns>;
    const columns = ['session_id', ...keys.map((key) => reviewColumns[key])];
    this.db
      .prepare(
        `INSERT INTO reviews (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      )
      .run(record.sessionId, ...keys.map((key) => toColumnValue(record[key])));
  }

  /** The review of the session, or null when it is no review session. */
  review(sessionId: string): ReviewRecord | null {
    const row = this.db.prepare('SELECT * FROM reviews WHERE session_id = ?').get(sessionId) as
      Row | undefined;
    return row ? toReview(row) : null;
  }

  /** Every review, oldest first. */
  reviews(): ReviewRecord[] {
    return (this.db.prepare('SELECT * FROM reviews ORDER BY created_at').all() as Row[]).map(
      toReview,
    );
  }

  updateReview(sessionId: string, patch: Partial<Omit<ReviewRecord, 'sessionId'>>): void {
    const entries = Object.entries(patch).filter(([, value]) => value !== undefined) as Array<
      [keyof typeof reviewColumns, unknown]
    >;
    if (entries.length === 0) return;
    const sets = entries.map(([key]) => `${reviewColumns[key]} = ?`).join(', ');
    this.db
      .prepare(`UPDATE reviews SET ${sets} WHERE session_id = ?`)
      .run(...entries.map(([, value]) => toColumnValue(value)), sessionId);
  }

  insertReviewComment(
    sessionId: string,
    comment: Omit<
      ReviewCommentRecord,
      'id' | 'createdAt' | 'updatedAt' | 'rejectedFrom' | 'hostReviewId'
    >,
  ): ReviewCommentRecord {
    const now = Date.now();
    const result = this.db
      .prepare(
        `INSERT INTO review_comments (session_id, path, from_line, to_line, reply_to, body, origin,
           state, outdated, written_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sessionId,
        comment.path,
        comment.fromLine,
        comment.toLine,
        comment.replyTo,
        comment.body,
        comment.origin,
        comment.state,
        comment.outdated ? 1 : 0,
        comment.writtenAt,
        now,
        now,
      );
    return this.reviewComment(Number(result.lastInsertRowid))!;
  }

  /** The comments of the review of the session, in the order they were written. */
  reviewComments(sessionId: string): ReviewCommentRecord[] {
    return (
      this.db
        .prepare('SELECT * FROM review_comments WHERE session_id = ? ORDER BY id')
        .all(sessionId) as Row[]
    ).map(toReviewComment);
  }

  /** Sets `updatedAt` to now unless the patch gives it. Null when no comment has the id. */
  updateReviewComment(
    id: number,
    patch: Partial<Omit<ReviewCommentRecord, 'id' | 'sessionId' | 'createdAt'>>,
  ): ReviewCommentRecord | null {
    const entries = Object.entries({ ...patch, updatedAt: patch.updatedAt ?? Date.now() }).filter(
      ([, value]) => value !== undefined,
    ) as Array<[keyof typeof reviewCommentColumns, unknown]>;
    const sets = entries.map(([key]) => `${reviewCommentColumns[key]} = ?`).join(', ');
    this.db
      .prepare(`UPDATE review_comments SET ${sets} WHERE id = ?`)
      .run(...entries.map(([, value]) => toColumnValue(value)), id);
    return this.reviewComment(id);
  }

  deleteThread(id: number): void {
    this.db.prepare('DELETE FROM threads WHERE id = ?').run(id);
  }

  /** Deletes the comment and its discussion. */
  deleteReviewComment(id: number): void {
    this.transaction(() => {
      this.db
        .prepare(
          `DELETE FROM threads WHERE json_extract(about, '$.kind') = 'comment'
           AND json_extract(about, '$.id') = ?`,
        )
        .run(id);
      this.db.prepare('DELETE FROM review_comments WHERE id = ?').run(id);
    });
  }

  reviewComment(id: number): ReviewCommentRecord | null {
    const row = this.db.prepare('SELECT * FROM review_comments WHERE id = ?').get(id) as
      Row | undefined;
    return row ? toReviewComment(row) : null;
  }

  // Projects. Only ProjectService writes them: the log first, then the tables built from it.

  /** Throws when the project already has an event with that seq. */
  insertProjectEvent(event: ProjectEvent): void {
    this.db
      .prepare(
        `INSERT INTO project_events (project_id, seq, at, member_id, session_id, kind, body)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.projectId,
        event.seq,
        event.at,
        event.memberId,
        event.sessionId,
        event.body.kind,
        JSON.stringify(event.body),
      );
  }

  projectWriters(projectId: string): string[] {
    return this.db
      .prepare(
        'SELECT DISTINCT session_id FROM project_events WHERE project_id = ? AND session_id IS NOT NULL',
      )
      .all(projectId)
      .map((row) => row.session_id as string);
  }

  /** The events of the project in seq order, only those after `afterSeq` when it is given. */
  projectEvents(projectId: string, afterSeq = 0): ProjectEvent[] {
    return (
      this.db
        .prepare('SELECT * FROM project_events WHERE project_id = ? AND seq > ? ORDER BY seq')
        .all(projectId, afterSeq) as Row[]
    ).map((row) => ({
      projectId: row.project_id as string,
      seq: row.seq as number,
      at: row.at as number,
      memberId: row.member_id as string,
      sessionId: row.session_id as string | null,
      body: json<ProjectEventBody>(row.body, { kind: row.kind } as ProjectEventBody),
    }));
  }

  /** The seq of the last event of the project, 0 when it has none. */
  lastProjectSeq(projectId: string): number {
    const row = this.db
      .prepare('SELECT max(seq) AS seq FROM project_events WHERE project_id = ?')
      .get(projectId) as { seq: number | null };
    return row.seq ?? 0;
  }

  /** Every project, oldest first. */
  projects(): Project[] {
    return (this.db.prepare('SELECT * FROM projects ORDER BY created_at, id').all() as Row[]).map(
      toProject,
    );
  }

  project(id: string): Project | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
    return row ? toProject(row) : null;
  }

  projectDesign(projectId: string): ProjectDesign | undefined {
    const row = this.db
      .prepare('SELECT body FROM project_designs WHERE project_id=?')
      .get(projectId);
    return row && (JSON.parse(row.body as string) as ProjectDesign);
  }

  projectAutopilot(projectId: string): ProjectAutopilot {
    const row = this.db.prepare('SELECT autopilot FROM projects WHERE id = ?').get(projectId);
    return json<ProjectAutopilot>(row?.autopilot, {
      enabled: false,
      limit: 2,
      prompt: null,
      failures: [],
    });
  }

  /** In plan order. */
  projectSteps(projectId: string): ProjectStep[] {
    return (
      this.db
        .prepare('SELECT * FROM project_steps WHERE project_id = ? ORDER BY position')
        .all(projectId) as Row[]
    ).map((row) => ({
      id: row.id as string,
      title: row.title as string,
      state: row.state as PhaseState,
      sessionId: row.session_id as string | null,
      links: json<PhaseLink[]>(row.links, []),
      ...(row.waits ? { waits: json<StepWait[]>(row.waits, []) } : {}),
      ...(row.dependencies_declared === 1 ? { dependenciesDeclared: true as const } : {}),
      ...(row.repository !== null ? { repository: row.repository as string } : {}),
    }));
  }

  unheldProjectStepIds(sessionId: string, ids: Set<string>): Set<string> {
    const held = this.db.prepare('SELECT 1 FROM project_steps WHERE id = ? AND session_id = ?');
    return new Set([...ids].filter((id) => !held.get(id, sessionId)));
  }

  /** The steps of the project that go together, oldest first. */
  projectRecommendations(projectId: string): StepRecommendation[] {
    const row = this.db.prepare('SELECT recommended FROM projects WHERE id = ?').get(projectId);
    return json<StepRecommendation[]>(row?.recommended, []);
  }

  /** The id of the project that the session is in, or null. */
  projectOfSession(sessionId: string): string | null {
    const row = this.db
      .prepare('SELECT project_id FROM project_sessions WHERE session_id = ?')
      .get(sessionId) as Row | undefined;
    return row ? (row.project_id as string) : null;
  }

  /** The ids of the sessions in the project, in join order. */
  sessionsOfProject(projectId: string): string[] {
    return (
      this.db
        .prepare(
          'SELECT session_id FROM project_sessions WHERE project_id = ? ORDER BY joined_at, rowid',
        )
        .all(projectId) as Row[]
    ).map((row) => row.session_id as string);
  }

  /** The ids of the sessions that were archived while in the project, the first archived first. */
  archivedSessionsOfProject(projectId: string): string[] {
    const row = this.db
      .prepare('SELECT archived_sessions FROM projects WHERE id = ?')
      .get(projectId);
    return json<string[]>(row?.archived_sessions, []);
  }

  /** In the order they were added. */
  projectRepositories(projectId: string): ProjectRepository[] {
    return (
      this.db
        .prepare('SELECT name, path FROM project_repositories WHERE project_id = ? ORDER BY rowid')
        .all(projectId) as Row[]
    ).map((row) => ({ name: row.name as string, path: row.path as string }));
  }

  /**
   * Omit the previous design on rebuild. For edits, supply a new design object.
   * Sessions that join get their time from `joinedAt`. Sessions that stay keep theirs.
   */
  saveProjectState(
    state: ProjectState,
    joinedAt: (sessionId: string) => number,
    previousDesign?: ProjectDesign,
  ): void {
    const { project } = state;
    if (state.design && state.design !== previousDesign)
      this.db
        .prepare('INSERT OR REPLACE INTO project_designs (project_id, body) VALUES (?,?)')
        .run(project.id, JSON.stringify(state.design));
    this.db
      .prepare(
        `INSERT INTO projects (id, name, summary, owner_id, created_at, updated_at, recommended,
           archived_sessions, autopilot)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, summary = excluded.summary,
           owner_id = excluded.owner_id, updated_at = excluded.updated_at,
           recommended = excluded.recommended, archived_sessions = excluded.archived_sessions,
           autopilot = excluded.autopilot`,
      )
      .run(
        project.id,
        project.name,
        project.summary,
        project.ownerId,
        project.createdAt,
        project.updatedAt,
        state.recommended?.length ? JSON.stringify(state.recommended) : null,
        state.archivedSessionIds?.length ? JSON.stringify(state.archivedSessionIds) : null,
        state.autopilot ? JSON.stringify(state.autopilot) : null,
      );
    this.db.prepare('DELETE FROM project_steps WHERE project_id = ?').run(project.id);
    const insertStep = this.db.prepare(
      `INSERT INTO project_steps (id, project_id, position, title, state, session_id, links, waits,
         dependencies_declared, repository)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    state.steps.forEach((step, position) =>
      insertStep.run(
        step.id,
        project.id,
        position,
        step.title,
        step.state,
        step.sessionId,
        JSON.stringify(step.links),
        step.waits?.length ? JSON.stringify(step.waits) : null,
        step.dependenciesDeclared ? 1 : 0,
        step.repository ?? null,
      ),
    );
    const kept = new Set(state.sessionIds);
    for (const sessionId of this.sessionsOfProject(project.id))
      if (!kept.has(sessionId))
        this.db.prepare('DELETE FROM project_sessions WHERE session_id = ?').run(sessionId);
    const insertSession = this.db.prepare(
      `INSERT INTO project_sessions (session_id, project_id, joined_at) VALUES (?, ?, ?)
       ON CONFLICT (session_id) DO NOTHING`,
    );
    for (const sessionId of state.sessionIds)
      insertSession.run(sessionId, project.id, joinedAt(sessionId));
    this.db.prepare('DELETE FROM project_repositories WHERE project_id = ?').run(project.id);
    const insertRepository = this.db.prepare(
      'INSERT INTO project_repositories (project_id, path, name) VALUES (?, ?, ?)',
    );
    for (const repository of state.repositories)
      insertRepository.run(project.id, repository.path, repository.name);
  }

  /** Deletes the rows that the log of the project builds. The log and the pending changes stay. */
  deleteProjectRows(projectId: string): void {
    for (const table of [
      'project_steps',
      'project_sessions',
      'project_repositories',
      'project_designs',
    ])
      this.db.prepare(`DELETE FROM ${table} WHERE project_id = ?`).run(projectId);
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
  }

  /** Erases the project including the log that could otherwise restore it. */
  deleteProject(projectId: string): void {
    this.transaction(() => {
      this.db.prepare('DELETE FROM project_updates WHERE project_id = ?').run(projectId);
      this.db.prepare('DELETE FROM project_proposal_notes WHERE project_id = ?').run(projectId);
      this.db.prepare('DELETE FROM project_discussions WHERE project_id = ?').run(projectId);
      this.db.prepare('DELETE FROM project_pending_changes WHERE project_id = ?').run(projectId);
      this.db.prepare('DELETE FROM project_events WHERE project_id = ?').run(projectId);
      this.deleteProjectRows(projectId);
    });
  }

  /** Replaces a pending change with the same id. */
  insertPendingChange(change: PendingPlanChange): void {
    const { id, projectId, at, ...body } = change;
    this.db
      .prepare(
        `INSERT INTO project_pending_changes (id, project_id, body, at) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET project_id = excluded.project_id, body = excluded.body,
           at = excluded.at`,
      )
      .run(id, projectId, JSON.stringify(body), at);
  }

  /** Oldest first. */
  pendingChanges(projectId: string): PendingPlanChange[] {
    return (
      this.db
        .prepare('SELECT * FROM project_pending_changes WHERE project_id = ? ORDER BY at, rowid')
        .all(projectId) as Row[]
    ).map(toPendingChange);
  }

  pendingChange(id: string): PendingPlanChange | null {
    const row = this.db.prepare('SELECT * FROM project_pending_changes WHERE id = ?').get(id) as
      Row | undefined;
    return row ? toPendingChange(row) : null;
  }

  deletePendingChange(id: string): void {
    this.db.prepare('DELETE FROM project_pending_changes WHERE id = ?').run(id);
  }
}

function toProject(row: Row): Project {
  return {
    id: row.id as string,
    name: row.name as string,
    summary: row.summary as string,
    ownerId: row.owner_id as string,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
  };
}

function toPendingChange(row: Row): PendingPlanChange {
  const body = json<Omit<PendingPlanChange, 'id' | 'projectId' | 'at'>>(row.body, {
    changes: [],
    reason: null,
    touches: [],
    requestedBy: null,
  });
  return {
    id: row.id as string,
    projectId: row.project_id as string,
    ...body,
    at: row.at as number,
  };
}

/** A stored pull request status. Statuses from before 0.2 have no branch names. */
function pullRequestStatus(value: unknown): PullRequestStatus | null {
  const status = json<PullRequestStatus | null>(value, null);
  return (
    status && {
      ...status,
      baseRefName: status.baseRefName ?? null,
      headRefName: status.headRefName ?? null,
    }
  );
}
