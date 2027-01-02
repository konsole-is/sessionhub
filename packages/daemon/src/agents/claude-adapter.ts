import { CODEX_HOOK_EVENTS, codexTask } from './codex-events.ts';
import { isReviewSession } from '../review-sessions/is-review-session.ts';
import { savedCopySuffix } from './phase-links.ts';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative, isAbsolute, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { isFromOwner, type HookEventParams, type Message } from '@sessionhub/protocol';
import { readRegularFile } from '../fs/regular-file.ts';
import { changesChanged, gitChanged, overviewChanged, type Notifier } from '../notifier.ts';
import { lastHostText } from '../review/review-service.ts';
import { makePrivateDir } from '../private-dir.ts';
import { afterGeminiTurn, type SessionRecord, type Store } from '../store/store.ts';
import { createdItems } from './artifact-links.ts';
import {
  codexReviewsItself,
  commentIdOf,
  geminiDeliveryId,
  geminiTurnsFromEnd,
  permissionAnswer,
  transcriptEntries,
  type TranscriptMessage,
} from './transcript.ts';
import type { AgentInbox } from './agent-inbox.ts';
import type { InboxFields } from './inbox-of.ts';
import type { TurnReports } from './turn-reports.ts';
import { endDoneForPullRequest } from './done-check.ts';
import { isBelow, realPath } from '../fs/folders.ts';

const payloadSchema = z
  .object({
    session_id: z.string().optional(),
    transcript_path: z.string().optional(),
    cwd: z.string().optional(),
    hook_event_name: z.string().optional(),
    prompt: z.string().optional(),
    message: z.string().optional(),
    notification_type: z.string().optional(),
    tool_name: z.string().optional(),
    tool_input: z.unknown().optional(),
    tool_response: z.unknown().optional(),
    source: z.string().optional(),
    reason: z.string().optional(),
    tool_use_id: z.string().optional(),
    permission_mode: z.string().optional(),
  })
  .passthrough();

type Payload = z.infer<typeof payloadSchema>;

interface PendingTool {
  at: number;
  questionId?: string;
  needsFreshDialog?: boolean;
  answered?: boolean;
  displayed?: boolean;
  requestKeys?: string[];
  prompts?: { key: string; preview: string | null; awaitingPermission: boolean }[];
  hook?: string;
  toolName?: string;
  ambiguous?: boolean;
  attention?: string;
  attentionKind?: 'permission' | null;
}

const TURN_BOUNDARIES_KEPT = 1000;
const TOOL_HISTORY_KEPT = 256;

interface SavedHooks {
  at: number;
  codexTurnId?: string;
  closed?: boolean | 'interrupted';
  ids: string[];
  boundaries?: [number, string][];
  beforeRollback?: [number, string[]][];
  toolHooks?: [number, string][];
  boundaryAt?: number;
  noticeAt?: number;
  results?: [string, number][];
  pending?: [string | null, PendingTool][];
}

function encodeHooks(saved: SavedHooks): string {
  return JSON.stringify({
    ...saved,
    ids: saved.ids.slice(-TOOL_HISTORY_KEPT),
    toolHooks: saved.toolHooks?.slice(-TOOL_HISTORY_KEPT),
    beforeRollback: saved.beforeRollback?.slice(-TOOL_HISTORY_KEPT),
  });
}

function recordResolution(
  results: Map<string, number>,
  request: PendingTool,
  id: string | null,
  at: number,
): void {
  if (id?.startsWith('tool:')) results.set(id, Math.max(at, results.get(id) ?? -Infinity));
  for (const key of request.requestKeys ?? [])
    results.set(key, Math.max(at, results.get(key) ?? -Infinity));
}

function savedHooks(value: string | null): SavedHooks | null {
  if (!value) return null;
  const saved = JSON.parse(value);
  if (typeof saved === 'number') return { at: saved, boundaryAt: saved, ids: ['UserPromptSubmit'] };
  if (saved.pending)
    saved.pending = saved.pending.map(
      (entry: string | null | [string | null, number | PendingTool]) => {
        if (!Array.isArray(entry)) return [entry, { at: saved.at }];
        const [id, tool] = entry;
        return [id, typeof tool === 'number' ? { at: tool } : tool];
      },
    );
  return saved;
}

/** The form of an agent session id. sessionhub puts it into a `--resume` command line. */
const AGENT_SESSION_ID = /^\w[\w-]*$/;

const codexPayloadSchema = payloadSchema.extend({
  session_id: z.string().regex(AGENT_SESSION_ID),
  transcript_path: z
    .string()
    .nullish()
    .transform((path) => path ?? undefined),
  turn_id: z.string().nullish(),
  agent_id: z.null().optional(),
  agent_type: z.null().optional(),
});

const codexEvents = new Set<string>(CODEX_HOOK_EVENTS);

type InboxOf = (
  session: SessionRecord,
  event: HookEventParams,
  hook: InboxFields,
) => AgentInbox | null | undefined;

export interface ClaudeAdapterOptions {
  store: Store;
  notifier: Notifier;
  savedCopiesDir: string;
  isCodex?: (agent: string) => boolean;
  lateCodexInterrupt?: (session: SessionRecord, turn: string) => void;
  isGemini?: (session: SessionRecord) => boolean;
  shutdown?: (
    sessionId: string,
    event: HookEventParams,
  ) => 'Stopped' | 'Ended' | 'scanning' | 'failed' | undefined;
  hasIndependentSlot?: (origin: string) => boolean;
  /** SessionService.agentProcessRunning. */
  agentProcessRunning: (sessionId: string) => boolean;
  /** SessionService.agentShellPid. */
  agentShellPid: (sessionId: string) => number | null;
  /** Where the agent that sent an event takes messages, as `inboxOf` gives it. */
  inboxOf?: InboxOf;
  /** SessionService.setInbox. */
  setInbox?: (sessionId: string, inbox: AgentInbox | null) => void;
  /** Follows the turns of the sessions, for the reminder at their end. */
  turns?: TurnReports;
  /** When this daemon started, in milliseconds since the epoch. */
  startedAt?: () => number;
}

const MAX_SAVED_COPY_BYTES = 512_000;

const HOOK_CLAUDES_KEPT = 100;

const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'fish', 'powershell', 'pwsh']);

/** A Claude process that ran a hook, and its place in the ancestors of the hook. */
interface HookClaude {
  pid: number;
  index: number;
  restart?: {
    id: string;
    at: number;
    transcriptPath: string | null;
    previousPid: number | undefined;
  };
}

/**
 * The Claude that ran the hook. Null for an event without the names of its ancestors, or
 * with a count of names that differs from the count of ancestors.
 */
function hookClaude(event: HookEventParams): HookClaude | null {
  const names = event.ancestorNames;
  if (!names?.length || names.length !== event.ancestors.length) return null;
  const index = SHELLS.has(names[0]!.replace(/^-/, '').toLowerCase()) ? 1 : 0;
  const pid = event.ancestors[index];
  return pid === undefined ? null : { pid, index };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function truncate(text: string, length: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}

/** The first question of an AskUserQuestion call, or null for another tool. */
function askedQuestion(name: string | undefined, input: unknown): string | null {
  if (name !== 'AskUserQuestion') return null;
  const questions = (input as { questions?: Array<{ question?: unknown }> } | undefined)?.questions;
  const first = Array.isArray(questions) ? questions[0]?.question : undefined;
  return truncate(`Asks: ${typeof first === 'string' ? first : 'a question'}`, 160);
}

function questionKey(input: unknown): string {
  const questions = (input as { questions?: unknown } | undefined)?.questions;
  if (!Array.isArray(questions) || !questions.length) return 'question';
  const text = JSON.stringify(questions.map((item) => item?.question));
  return `question:${createHash('sha256').update(text).digest('hex')}`;
}

function callKey(name: string | undefined, input: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify([name, input]))
    .digest('hex');
}

function describeTool(name: string | undefined, input: unknown): string {
  const fields = (input ?? {}) as Record<string, unknown>;
  const detail = fields.command ?? fields.file_path ?? fields.url ?? fields.pattern ?? '';
  return truncate(`${name ?? 'a tool'}${detail ? `: ${String(detail)}` : ''}`, 140);
}

/** The real path of an absolute path to a folder that exists, or null. */
function existingFolder(path: string | undefined): string | null {
  if (!path || !isAbsolute(path)) return null;
  try {
    return statSync(path).isDirectory() ? realPath(path) : null;
  } catch {
    return null;
  }
}

function isTemporary(path: string): boolean {
  return [tmpdir(), '/tmp', '/var/tmp'].some((dir) => isBelow(dir, path));
}

/**
 * Turns Claude Code and Codex hook events into session state, activity and artifacts. It also
 * registers sessions that started outside sessionhub.
 */
export class ClaudeAdapter {
  private readonly store: Store;
  private readonly notifier: Notifier;
  private readonly savedCopiesDir: string;
  private readonly hasIndependentSlot: ClaudeAdapterOptions['hasIndependentSlot'];
  private readonly agentProcessRunning: (sessionId: string) => boolean;
  private readonly agentShellPid: (sessionId: string) => number | null;
  private readonly inboxOf: InboxOf;
  private readonly setInbox: (sessionId: string, inbox: AgentInbox | null) => void;
  private readonly turns: TurnReports | undefined;
  private readonly startedAt: () => number;
  private readonly newestSocketAt = new Map<string, number>();
  private stale = false;
  private turnUpdated = false;
  private recovering = false;
  private readonly isCodex: (agent: string) => boolean;
  private readonly lateCodexInterrupt: ClaudeAdapterOptions['lateCodexInterrupt'];
  private readonly isGemini: ClaudeAdapterOptions['isGemini'];
  private readonly shutdown: ClaudeAdapterOptions['shutdown'];
  private readonly codexTurns = new Map<string, string>();
  private readonly pendingTools = new Map<string, Map<string | null, PendingTool>>();
  /**
   * The tool calls of the current turn of each session that no permission request took yet:
   * their ids by `callKey`, newest last.
   */
  private readonly turnCalls = new Map<string, Map<string, string[]>>();
  /** The last Codex turn of each session that asked for a permission, and who answers it. */
  private readonly codexReviews = new Map<string, { turn: string; itself: boolean }>();
  /** The Claude of the agent terminal of each session. */
  private readonly agentClaudes = new Map<string, HookClaude>();
  private readonly previousAgents = new Map<string, HookClaude>();
  /** The pids of the Claude processes that ran a hook of each session, newest last. */
  private readonly hookClaudes = new Map<string, Set<number>>();
  /**
   * The comment that the current turn of each session answers, by session id, or null
   * when its prompt was not a comment.
   */
  private readonly turnComments = new Map<string, TurnStart>();

  constructor(options: ClaudeAdapterOptions) {
    this.isCodex = options.isCodex ?? ((agent) => agent === 'codex');
    this.lateCodexInterrupt = options.lateCodexInterrupt;
    this.isGemini = options.isGemini;
    this.shutdown = options.shutdown;
    this.store = options.store;
    this.notifier = options.notifier;
    this.savedCopiesDir = options.savedCopiesDir;
    this.hasIndependentSlot = options.hasIndependentSlot;
    this.agentProcessRunning = options.agentProcessRunning;
    this.agentShellPid = options.agentShellPid;
    this.inboxOf = options.inboxOf ?? (() => undefined);
    this.setInbox = options.setInbox ?? (() => {});
    this.turns = options.turns;
    this.startedAt = options.startedAt ?? (() => -Infinity);
  }

  /**
   * Applies one hook event, and returns the session that it applied to. Null when it
   * ignored the event, such as one whose payload does not have the expected types, or one
   * of another Claude in the session. `spooled` is true for an event read from the spool.
   */
  handle(event: HookEventParams, spooled = false, recovering = false): SessionRecord | null {
    const codex = event.agent === 'codex';
    if (codex && !codexEvents.has(event.event)) return null;
    const parsed = (codex ? codexPayloadSchema : payloadSchema).safeParse(event.payload);
    if (!parsed.success) return null;
    const payload = parsed.data;
    if (codex && payload.hook_event_name && payload.hook_event_name !== event.event) return null;
    if (codex && payload.tool_name === 'request_user_input') payload.tool_name = 'AskUserQuestion';
    if (payload.session_id !== undefined && !AGENT_SESSION_ID.test(payload.session_id))
      delete payload.session_id;
    const session = this.resolveSession(event, payload);
    if (!session) return null;
    // The shutdown hook can arrive while Stop still waits for the other terminals.
    const closing = this.shutdown?.(session.id, event);
    if (
      !session.outside &&
      !session.hooksSeen &&
      event.event === 'Notification' &&
      payload.notification_type === 'auth_success'
    )
      return null;
    if (
      spooled &&
      !recovering &&
      !session.outside &&
      event.event === 'SessionStart' &&
      session.state === 'starting'
    ) {
      const shell = this.agentShellPid(session.id);
      if (shell === null ? event.at >= this.startedAt() : !event.ancestors.includes(shell))
        return null;
    }
    // The spool can hold events older than ones that came over the socket. A clock that
    // steps back must drop no live event.
    const turnKey = `turnAt:${session.id}`;
    this.recovering =
      recovering && !session.outside && session.state !== 'ended' && session.state !== 'archived';
    const saved = session.outside ? null : savedHooks(this.store.value(turnKey));
    const hookId =
      event.id ??
      `${event.event}:${createHash('sha256').update(JSON.stringify(event.payload)).digest('hex')}`;
    const delayed = this.recovering && saved && event.at < saved.at;
    if (
      spooled &&
      (saved?.boundaries?.some(([at, id]) => at === event.at && id === hookId) ||
        saved?.beforeRollback?.some(
          ([at, ids]) => at === event.at && (ids.includes(hookId) || ids.includes(event.event)),
        ))
    )
      return null;
    const question = askedQuestion(payload.tool_name, payload.tool_input);
    const questionId = question ? questionKey(payload.tool_input) : null;
    // Claude Code sends the request without an id, right after a PreToolUse with the same input.
    if (event.event === 'PermissionRequest' && !question)
      payload.tool_use_id ??= this.callsLike(session.id, payload).at(-1);
    const callId = payload.tool_use_id ? `tool:${payload.tool_use_id}` : null;
    const toolId = callId ?? questionId;
    const requestKey = `hook:${event.at}:${hookId}`;
    const permissionNotice =
      payload.notification_type === 'permission_prompt' ||
      /permission/i.test(payload.message ?? '');
    const decisionNotice =
      event.event === 'Notification' &&
      (permissionNotice ||
        (payload.notification_type !== 'idle_prompt' &&
          payload.notification_type !== 'auth_success' &&
          !!payload.message));
    const request =
      decisionNotice ||
      event.event === 'PermissionRequest' ||
      (event.event === 'PreToolUse' && question);
    const results = new Map(saved?.results);
    const endsTurn = event.event === 'Stop' || event.event === 'Interrupt';
    const closed = event.event === 'Interrupt' ? 'interrupted' : endsTurn;
    const resumesStoppedTurn =
      event.event === 'PreToolUse' &&
      !question &&
      saved?.closed === true &&
      event.at > (saved.boundaryAt ?? saved.at);
    if (
      delayed &&
      !resumesStoppedTurn &&
      event.event !== 'PostToolUse' &&
      event.event !== 'UserPromptSubmit'
    ) {
      if ((!request && !endsTurn) || event.at <= (saved.boundaryAt ?? -Infinity)) return null;
      if (decisionNotice && !callId && event.at <= (saved.noticeAt ?? -Infinity)) return null;
      for (const [id, tool] of saved.pending ?? []) {
        if (tool.at < event.at) continue;
        if ((callId && id === callId) || tool.requestKeys?.includes(requestKey)) return null;
      }
    }
    if (this.recovering && request) {
      const resolved = (key: string) =>
        (results.get(key) ?? -Infinity) >= event.at ||
        this.store.hasTurnResult(session.id, key, event.at);
      if (resolved(requestKey) || (callId && resolved(callId))) return null;
    }
    if (
      this.recovering &&
      saved?.at === event.at &&
      (saved.ids.includes(hookId) || saved.ids.includes(event.event))
    )
      return null;
    const newest = this.newestSocketAt.get(session.id) ?? -Infinity;
    this.stale = spooled && event.at < newest;
    const turnBoundary = ['UserPromptSubmit', 'SessionEnd', 'SessionStart'].includes(event.event);
    const promptTurn =
      event.event === 'UserPromptSubmit' && typeof payload.turn_id === 'string'
        ? payload.turn_id
        : undefined;
    const recorded = this.agentClaudes.get(session.id);
    const restart = session.state === 'ended' && session.independentOrigin && recorded?.restart;
    if (
      spooled &&
      event.event === 'SessionStart' &&
      session.state === 'ended' &&
      session.independentOrigin
    ) {
      const own = hookClaude(event);
      if (
        event.at <= this.startedAt() ||
        event.at < (session.endedAt ?? 0) ||
        (restart && event.at < restart.at) ||
        !own ||
        !isAlive(own.pid) ||
        !this.live(session) ||
        !this.startedInAgentTerminal(session.id, event, own)
      )
        return null;
    }
    if (restart && event.event !== 'SessionStart') {
      const own = hookClaude(event);
      if (
        event.event === 'PostToolUse' &&
        event.at < restart.at &&
        payload.session_id &&
        payload.session_id === session.agentSessionId &&
        own &&
        own.pid === restart.previousPid &&
        this.startedInAgentTerminal(session.id, event, own)
      ) {
        this.collectArtifacts(session, payload, 'artifacts-only');
        this.notifier.changed('sessions', session.id);
        overviewChanged(this.notifier, this.store, session.id);
        return session;
      }
      if (
        (spooled && (this.stale || event.at <= this.startedAt() || event.at < restart.at)) ||
        payload.session_id !== restart.id ||
        !own ||
        own.pid !== recorded.pid ||
        !this.startedInAgentTerminal(session.id, event, own)
      )
        return null;
      if (event.event === 'SessionEnd') delete recorded.restart;
      if (event.event !== 'UserPromptSubmit' || !this.live(session)) return null;
    }
    let interruptedTurn: string | undefined;
    if (codex) {
      if (session.state === 'archived') return null;
      const active = this.recovering ? saved?.codexTurnId : this.codexTurns.get(session.id);
      if (
        this.stale ||
        (active && payload.turn_id && payload.turn_id !== active && !turnBoundary)
      ) {
        if (event.event !== 'Interrupt' || session.outside || recovering) return null;
        if (typeof payload.turn_id !== 'string' || !payload.turn_id) return null;
        interruptedTurn = payload.turn_id;
      }
      if (!session.outside) {
        if (!closing && !this.agentProcessRunning(session.id) && !spooled) return null;
        if (
          !restart &&
          event.event !== 'SessionStart' &&
          payload.session_id !== session.agentSessionId
        )
          return null;
      }
    }
    if (!session.outside && event.ancestors.length) {
      const shell = this.agentShellPid(session.id);
      if (shell !== null && !event.ancestors.includes(shell)) return null;
    }
    const fromPreviousDaemon = !session.outside && spooled && event.at <= this.startedAt();
    if (fromPreviousDaemon) {
      if (this.agentShellPid(session.id) !== null) return null;
      if (codex && session.state === 'starting' && event.event !== 'SessionStart') return null;
    }
    const attaching = restart && event.event === 'UserPromptSubmit';
    const accepted =
      session.outside || attaching || this.fromRecordedAgent(session, event, payload, spooled);
    if (interruptedTurn) {
      if (accepted && !fromPreviousDaemon) this.lateCodexInterrupt?.(session, interruptedTurn);
      return null;
    }
    if (!session.outside) this.noteHookClaude(session.id, event);
    if (!accepted) return null;
    if (!this.stale && !question) this.noteCall(session.id, event.event, payload);
    if (session.state === 'ended' && session.independentOrigin) {
      if (!this.hasIndependentSlot?.(session.independentOrigin)) {
        if (event.event === 'PostToolUse') {
          this.collectArtifacts(session, payload, event.at);
          this.notifier.changed('sessions', session.id);
          overviewChanged(this.notifier, this.store, session.id);
          return this.store.getSession(session.id);
        }
        const own = hookClaude(event);
        if (
          event.event === 'SessionStart' &&
          payload.session_id &&
          own &&
          this.live(session) &&
          this.startedInAgentTerminal(session.id, event, own)
        ) {
          this.agentClaudes.set(session.id, {
            ...own,
            restart: {
              id: payload.session_id,
              at: event.at,
              previousPid: restart ? restart.previousPid : recorded?.pid,
              transcriptPath: payload.transcript_path ?? null,
            },
          });
          this.store.addActivity(
            session.id,
            'The independent session limit is full. Sessionhub is not tracking this agent. Once a slot opens, send a prompt in this terminal to reconnect.',
            'attention',
          );
          overviewChanged(this.notifier, this.store, session.id);
        }
        return null;
      }
      if (recorded) delete recorded.restart;
    }
    const patch: Partial<SessionRecord> = { hooksSeen: true };
    if (!this.stale && !delayed) {
      if (payload.session_id) patch.agentSessionId = payload.session_id;
      if (attaching && restart) patch.transcriptPath = restart.transcriptPath;
      if (payload.transcript_path) patch.transcriptPath = payload.transcript_path;
      if (event.configDir) patch.configDir = event.configDir;
    }
    if (event.ancestors.length)
      patch.ancestors = [...new Set([...session.ancestors, ...event.ancestors])];
    // A Stop can be newer than the prompt that invalidated a completion report.
    if (
      closing !== 'Stopped' &&
      event.event === 'UserPromptSubmit' &&
      session.done &&
      session.state !== 'archived' &&
      (!spooled || event.at > session.done.at)
    )
      this.store.updateSession(session.id, { done: null });
    if (event.event === 'UserPromptSubmit') {
      if (codex && payload.prompt) payload.prompt = codexTask(payload.prompt);
      if (payload.prompt && isFromOwner(payload.prompt)) {
        const text = truncate(payload.prompt, 160);
        const recorded =
          spooled &&
          this.store
            .activityShown(session.id, [], 0)
            .some((message) => message.at === event.at && message.text === text);
        if (!recorded) this.store.addOwnerMessage(session.id, text, event.at);
      }
    }
    const boundary = turnBoundary || endsTurn;
    const boundaries = saved?.boundaries ?? [];
    if (boundary) boundaries.push([event.at, hookId]);
    if (delayed && (event.event === 'UserPromptSubmit' || endsTurn)) {
      if (event.at <= (saved.boundaryAt ?? -Infinity)) return null;
      saved.pending = saved.pending?.filter(([, tool]) => tool.at >= event.at);
      if (
        saved.pending?.length ||
        (session.state === 'needs_you' && (saved.noticeAt ?? -Infinity) >= event.at)
      ) {
        if (saved.pending?.length) this.pendingTools.set(session.id, new Map(saved.pending));
        else this.pendingTools.delete(session.id);
        this.saveHooks(
          session.id,
          {
            ...saved,
            boundaries: boundaries.slice(-TURN_BOUNDARIES_KEPT),
            boundaryAt: event.at,
            closed,
            codexTurnId: endsTurn ? saved.codexTurnId : promptTurn,
          },
          { at: event.at, delayed: true },
        );
        return null;
      }
    }
    if (event.event === 'PostToolUse' && callId && !this.stale)
      results.set(callId, Math.max(event.at, results.get(callId) ?? -Infinity));
    if (delayed && event.event === 'PostToolUse') {
      if (session.state === 'needs_you' && saved.pending?.length) {
        const pending = new Map(saved.pending);
        this.pendingTools.set(session.id, pending);
        this.finishTool(
          session,
          toolId,
          payload.tool_name,
          event.at,
          questionId,
          results,
          !!saved.closed,
        );
        saved.pending = [...pending];
      }
      this.saveHooks(session.id, { ...saved, results: [...results] });
      this.collectArtifacts(session, payload, event.at);
      return this.store.getSession(session.id);
    }
    if (codex && turnBoundary) {
      if (promptTurn) this.codexTurns.set(session.id, promptTurn);
      else this.codexTurns.delete(session.id);
    }
    if (event.event === 'UserPromptSubmit') {
      const commentId = payload.prompt ? commentIdOf(payload.prompt) : null;
      this.turnComments.set(session.id, { commentId, at: event.at });
    }
    if (
      event.event === 'SessionEnd' &&
      !this.stale &&
      (!fromPreviousDaemon || payload.reason === 'clear')
    )
      this.turns?.forget(session.id);
    const saveSession = () => {
      const conversationId = patch.agentSessionId;
      if (!session.projectId || session.agentSessionId || !conversationId)
        return this.store.updateSession(session.id, patch);
      const commit = this.store.transaction(() => {
        this.store.updateSession(session.id, patch);
        return this.turns?.bindDecisionConversation(session.id, conversationId);
      });
      commit?.();
    };
    if (closing) {
      if (closing === 'Stopped' && !session.outside && event.event === 'UserPromptSubmit') {
        // A replay after restart no longer knows that Stop protected the report.
        this.saveHooks(session.id, {
          ...(saved ?? { at: event.at, ids: [] }),
          boundaries: boundaries.slice(-TURN_BOUNDARIES_KEPT),
        });
      }
      saveSession();
      if (!spooled && patch.agentSessionId) this.newestSocketAt.set(session.id, event.at);
      if (event.event === 'Stop')
        this.collectReplies(this.store.getSession(session.id)!, event.agent);
      if (event.event === 'PostToolUse')
        this.collectArtifacts(
          session,
          payload,
          closing === 'Stopped' ? 'closing' : spooled ? event.at : undefined,
        );
      this.notifier.changed('sessions');
      overviewChanged(this.notifier, this.store, session.id);
      return null;
    }
    const inbox = this.stale ? undefined : this.inboxOf(session, event, payload);
    // An event from the spool can only take an inbox away.
    if (inbox === null || (inbox && !spooled)) this.setInbox(session.id, inbox);
    if (!this.stale) {
      if (session.state !== 'needs_you') this.pendingTools.delete(session.id);
      else if (this.recovering && saved?.pending)
        this.pendingTools.set(session.id, new Map(saved.pending));
    }
    saveSession();

    this.turnUpdated = false;
    const turnClosed = saved?.closed ?? this.outsideRefusal(session);
    switch (event.event) {
      case 'SessionStart':
        if (
          session.state === 'starting' ||
          session.state === 'ended' ||
          (!spooled && !session.outside && !session.hooksSeen && session.state === 'idle')
        )
          this.setState(session, 'idle');
        break;
      case 'UserPromptSubmit': {
        if (!this.stale) this.pendingTools.delete(session.id);
        if (session.outside) this.store.setValue(`outsideRefused:${session.id}`, null);
        this.setState(session, 'working');
        if (!spooled) void this.turns?.start(session.id, event.at);
        else if (this.turnUpdated) this.turns?.clearEnd(session.id);
        break;
      }
      case 'PreToolUse': {
        if (this.stale) break;
        // AskUserQuestion waits for the owner's answer, so the session does not work.
        if (question) {
          this.requestTool(session, toolId, event, requestKey, question, null, { questionId });
        } else if (this.recovering) {
          if (resumesStoppedTurn) {
            saved.closed = false;
            this.turnUpdated = true;
            if (!this.pendingTools.has(session.id)) this.setState(session, 'working');
          }
        } else if (turnClosed !== 'interrupted') {
          const pending = this.pendingTools.get(session.id);
          if (pending) {
            const request = pending.get(null);
            if (toolId || payload.tool_name || pending.size !== 1 || !request || request.ambiguous)
              break;
            recordResolution(results, request, null, Math.max(event.at, request.at));
            this.pendingTools.delete(session.id);
          }
          if (saved) saved.closed = false;
          this.setState(session, 'working');
        }
        break;
      }
      case 'PostToolUse': {
        if (!spooled && saved && event.at < saved.at && this.pendingTools.has(session.id))
          this.turnUpdated = true;
        if (
          !this.stale &&
          (!turnClosed || session.state === 'working' || this.pendingTools.has(session.id))
        )
          this.finishTool(
            session,
            toolId,
            payload.tool_name,
            event.at,
            questionId,
            results,
            !!turnClosed,
          );
        this.collectArtifacts(session, payload, spooled ? event.at : undefined);
        break;
      }
      case 'PermissionRequest': {
        if (this.stale) break;
        if (question) {
          this.requestTool(session, toolId, event, requestKey, question, null, { questionId });
          break;
        }
        if (codex && this.codexAnswersItself(session, payload)) break;
        this.requestTool(
          session,
          toolId,
          event,
          requestKey,
          `Wants to run ${describeTool(payload.tool_name, payload.tool_input)}`,
          'permission',
          { toolName: payload.tool_name },
        );
        break;
      }
      case 'Notification':
        if (permissionNotice) {
          const attention = truncate(payload.message ?? 'Asks for permission', 160);
          const pending = this.pendingTools.get(session.id);
          const matches = [...(pending ?? [])].filter(
            ([id, tool]) =>
              tool.attentionKind === 'permission' &&
              (callId ? id === callId : !payload.tool_name || tool.toolName === payload.tool_name),
          );
          if (!matches.length && !(callId && pending?.has(callId)) && this.live(session)) {
            this.requestTool(session, callId, event, requestKey, attention, 'permission', {
              toolName: payload.tool_name,
            });
            break;
          }
          if (pending && this.live(session)) {
            const displayed = matches.length === 1 ? matches[0]![1] : undefined;
            if (displayed) {
              displayed.answered = false;
              displayed.needsFreshDialog = false;
            }
            for (const tool of pending.values()) tool.displayed = tool === displayed;
          }
          this.needsYou(session, attention, event.at);
        } else if (payload.notification_type === 'idle_prompt') {
          // What the agent said with end_turn stands: a question still waits for the owner,
          // and a wait on outside work goes on.
          if (session.attentionKind !== 'question' && session.state !== 'waiting')
            this.setState(session, 'idle');
        } else if (payload.notification_type !== 'auth_success' && payload.message) {
          // Any other notice, such as a dialog of a Claude Code command, waits for the owner.
          if (this.live(session))
            this.requestTool(
              session,
              'dialog',
              event,
              requestKey,
              truncate(payload.message, 160),
              null,
              {},
            );
        }
        break;
      case 'Stop': {
        if (!this.stale) this.pendingTools.delete(session.id);
        const said = this.turns?.turnEnd(session.id);
        if (said?.waitingFor === 'answer' && said.question)
          this.needsYou(session, truncate(said.question, 160), event.at, 'question', said.options);
        else if (said?.waitingFor === 'external' && said.waitingOn)
          this.waitOn(session, truncate(said.waitingOn, 160), event.at);
        else this.setState(session, 'idle');
        this.collectReplies(this.store.getSession(session.id)!, event.agent);
        break;
      }
      case 'Interrupt':
        if (this.stale) break;
        this.turns?.forget(session.id);
        this.turnComments.delete(session.id);
        this.pendingTools.delete(session.id);
        this.setState(session, 'idle');
        break;
      case 'SessionEnd':
        if (session.state === 'archived' || this.stale || payload.reason === 'clear') break;
        // A hosted terminal does not outlive the daemon that ran it. So the earlier daemon
        // ended this agent when it stopped, and the session resumes.
        if (fromPreviousDaemon) break;
        this.store.updateSession(session.id, {
          state: 'ended',
          endedAt: event.at,
          attention: null,
        });
        this.turnUpdated = true;
        this.store.addActivity(session.id, 'Ended', 'done', event.at);
        break;
    }
    const current = this.store.getSession(session.id);
    if (!spooled && this.turnUpdated) this.newestSocketAt.set(session.id, event.at);
    if (session.outside && this.turnUpdated) {
      const tools = current?.state === 'needs_you' && this.pendingTools.get(session.id);
      this.store.setValue(
        `outsideTools:${session.id}`,
        tools && tools.size ? JSON.stringify([...tools]) : null,
      );
    }
    if (
      this.turnUpdated &&
      !session.outside &&
      !this.stale &&
      (!spooled || !saved || event.at >= saved.at || delayed)
    ) {
      const at = delayed ? saved.at : event.at;
      const ids = saved?.at === at ? saved.ids : [];
      if (!delayed && !ids.includes(hookId)) ids.push(hookId);
      const tools = current?.state === 'needs_you' && this.pendingTools.get(session.id);
      const beforeRollback =
        saved?.beforeRollback?.filter(([time]) => !boundary || time >= event.at) ?? [];
      let toolHooks = saved?.toolHooks ?? [];
      if (saved && at < saved.at) {
        for (const [time, id] of toolHooks) {
          if (time >= at && (time !== saved.at || !saved.ids.includes(id)))
            beforeRollback.push([time, [id]]);
        }
        for (const id of saved.ids) beforeRollback.push([saved.at, [id]]);
        toolHooks = [];
        if (saved.boundaryAt !== undefined) saved.boundaryAt = Math.min(saved.boundaryAt, at);
        if (saved.noticeAt !== undefined) saved.noticeAt = Math.min(saved.noticeAt, at);
        if (tools) for (const tool of tools.values()) tool.at = Math.min(tool.at, at);
      }
      if (request || event.event === 'PostToolUse') toolHooks.push([event.at, hookId]);
      this.saveHooks(
        session.id,
        {
          at,
          ids,
          codexTurnId: codex ? (turnBoundary ? promptTurn : saved?.codexTurnId) : undefined,
          boundaries: boundaries.slice(-TURN_BOUNDARIES_KEPT),
          closed: boundary ? closed : saved?.closed,
          beforeRollback: beforeRollback.length ? beforeRollback : undefined,
          toolHooks: toolHooks.length ? toolHooks : undefined,
          boundaryAt: boundary ? event.at : saved?.boundaryAt,
          noticeAt: boundary
            ? undefined
            : event.event === 'Notification'
              ? event.at
              : saved?.noticeAt,
          results: [...results],
          pending: tools ? [...tools] : undefined,
        },
        boundary ? { at: event.at, delayed: !!delayed } : undefined,
      );
    } else if (saved && !this.stale && event.event === 'PostToolUse' && toolId) {
      this.saveHooks(session.id, { ...saved, results: [...results] });
    }
    // Routine tool hooks already report the affected overviews below. A new profile
    // still needs a global refresh so the install notice can pick it up.
    const activity =
      (event.event === 'PreToolUse' || event.event === 'PostToolUse') &&
      session.hooksSeen &&
      current?.configDir === session.configDir;
    this.notifier.changed('sessions', activity ? session.id : null);
    overviewChanged(this.notifier, this.store, session.id);
    return this.stale ? null : current;
  }

  private collectReplies(session: SessionRecord, agent: string): void {
    const turn = this.turnComments.get(session.id) ?? null;
    this.turnComments.delete(session.id);
    if (collectTranscriptReplies(this.store, session, turn, agent) > 0) {
      changesChanged(this.notifier, this.store, session.id);
      gitChanged(this.notifier, this.store, session.id);
    }
  }

  private saveHooks(
    sessionId: string,
    { results, ...saved }: SavedHooks,
    boundary?: { at: number; delayed: boolean },
  ): void {
    this.store.transaction(() => {
      for (const [key, at] of results ?? []) this.store.saveTurnResult(sessionId, key, at);
      if (boundary) this.store.clearTurnResults(sessionId, boundary.at, boundary.delayed);
      this.store.setValue(`turnAt:${sessionId}`, encodeHooks(saved));
    });
  }

  recordBlockedStop(sessionId: string, at: number): void {
    const saved = savedHooks(this.store.value(`turnAt:${sessionId}`));
    if (saved?.closed === true && saved.boundaryAt === at)
      this.saveHooks(sessionId, { ...saved, closed: false });
  }

  /** Outside agents survive a daemon restart. Restore their dialogs before replaying hooks. */
  restoreOutsidePrompts(): void {
    for (const session of this.store.sessionPrompts()) {
      if (!session.outside) continue;
      const saved = this.store.value(`outsideTools:${session.id}`);
      if (saved) this.pendingTools.set(session.id, new Map(JSON.parse(saved)));
    }
  }

  /**
   * Includes unanswered prompts behind the current dialog.
   * A permission has no preview because its command may contain secrets.
   */
  pendingToolPrompts(sessionId: string): Map<string, string | null> {
    const prompts = new Map<string, string | null>();
    for (const [id, tool] of this.pendingTools.get(sessionId) ?? []) {
      if (tool.answered) continue;
      if (tool.prompts) {
        for (const { key, preview } of tool.prompts) prompts.set(key, preview);
      } else {
        const key = tool.requestKeys?.[0] ?? id;
        if (key) prompts.set(key, tool.attentionKind === null ? (tool.attention ?? '') : null);
      }
    }
    return prompts;
  }

  recordPermissionAnswer(
    session: SessionRecord,
    allow: boolean,
  ): {
    state: 'needs_you' | 'working' | 'idle';
    attention: string | null;
  } {
    const turnKey = `turnAt:${session.id}`;
    const saved = savedHooks(this.store.value(turnKey));
    const next = { state: allow && !saved?.closed ? 'working' : 'idle', attention: null } as const;
    const waiting = { state: 'needs_you', attention: null } as const;
    const pending = this.pendingTools.get(session.id);
    if (!pending) return next;
    for (const tool of pending.values())
      if (tool.attentionKind === 'permission') tool.needsFreshDialog = true;
    const displayed = [...pending].find(([, tool]) => tool.displayed);
    if (!displayed) return pending.size ? waiting : next;
    const [id, request] = displayed;
    if (request.ambiguous || request.attentionKind !== 'permission') return waiting;
    if (allow) {
      request.answered = true;
      request.displayed = false;
    } else pending.delete(id);
    if (![...pending.values()].some((tool) => !tool.answered)) pending.clear();
    if (!pending.size) this.pendingTools.delete(session.id);
    if (saved) {
      const results = new Map(saved.results);
      recordResolution(results, request, id, Math.max(request.at, Date.now()));
      this.saveHooks(session.id, { ...saved, pending: [...pending], results: [...results] });
    }
    if (!pending.size) return next;
    const question = [...pending.values()].findLast(
      (tool) => !tool.answered && tool.attentionKind === null,
    );
    return { state: 'needs_you', attention: question?.attention ?? null };
  }

  /**
   * Ends the permission requests that the owner answered in the terminal. Claude Code has no hook
   * for an approval, so call it at intervals.
   */
  checkAnsweredPermissions(): void {
    for (const [sessionId, pending] of this.pendingTools) {
      const session = this.store.getSession(sessionId);
      if (session?.state !== 'needs_you' || !session.transcriptPath) continue;
      if (session.usesCodex ?? this.isCodex(session.agent)) continue;
      this.stale = false;
      this.recovering = false;
      if (!this.live(session)) continue;
      const saved = session.outside ? null : savedHooks(this.store.value(`turnAt:${sessionId}`));
      const results = new Map(saved?.results);
      let closed = saved?.closed ?? this.outsideRefusal(session);
      let ended = false;
      for (const [id, tool] of [...pending]) {
        if (tool.attentionKind !== 'permission' || !id?.startsWith('tool:')) continue;
        // The end of the last open request also removes the ones that are already answered.
        if (!pending.has(id)) continue;
        const answer = permissionAnswer(session.transcriptPath, id.slice('tool:'.length));
        if (!answer) continue;
        if (answer === 'refused') closed = 'interrupted';
        const at = Math.max(tool.at, Date.now());
        this.finishTool(session, id, tool.toolName, at, null, results, !!closed);
        ended ||= !pending.has(id);
      }
      if (!ended) continue;
      const left = pending.size ? [...pending] : undefined;
      if (session.outside) {
        this.store.setValue(`outsideTools:${sessionId}`, left ? JSON.stringify(left) : null);
        if (closed) this.store.setValue(`outsideRefused:${sessionId}`, '1');
      } else if (saved)
        this.saveHooks(sessionId, { ...saved, closed, pending: left, results: [...results] });
      this.notifier.changed('sessions', sessionId);
      overviewChanged(this.notifier, this.store, sessionId);
    }
  }

  /** Whether the owner ended the turn of an outside session with a refusal, as `closed` tells it. */
  private outsideRefusal(session: SessionRecord): 'interrupted' | undefined {
    if (!session.outside) return undefined;
    return this.store.value(`outsideRefused:${session.id}`) ? 'interrupted' : undefined;
  }

  /** The calls in `turnCalls` with the tool and the input of `payload`. */
  private callsLike(sessionId: string, { tool_name, tool_input }: Payload): string[] {
    if (tool_input === undefined) return [];
    return this.turnCalls.get(sessionId)?.get(callKey(tool_name, tool_input)) ?? [];
  }

  /** Keeps `turnCalls` up to date with a hook that the session accepted. */
  private noteCall(sessionId: string, event: string, payload: Payload): void {
    if (['UserPromptSubmit', 'Stop', 'SessionEnd'].includes(event)) {
      this.turnCalls.delete(sessionId);
      return;
    }
    const { tool_name, tool_input, tool_use_id } = payload;
    if (!tool_use_id || tool_input === undefined) return;
    const others = this.callsLike(sessionId, payload).filter((id) => id !== tool_use_id);
    if (event === 'PreToolUse') others.push(tool_use_id);
    const calls = this.turnCalls.get(sessionId) ?? new Map<string, string[]>();
    if (others.length) calls.set(callKey(tool_name, tool_input), others);
    else calls.delete(callKey(tool_name, tool_input));
    this.turnCalls.set(sessionId, calls);
  }

  private requestTool(
    session: SessionRecord,
    toolId: string | null,
    event: HookEventParams,
    requestKey: string,
    attention: string,
    attentionKind: 'permission' | null,
    { toolName, questionId }: { toolName?: string; questionId?: string | null },
  ): void {
    const pending = this.pendingTools.get(session.id) ?? new Map<string | null, PendingTool>();
    let previousId = toolId;
    if (
      event.event === 'PermissionRequest' &&
      questionId?.startsWith('question:') &&
      !pending.has(toolId)
    ) {
      const matches = [...pending].filter(
        ([id, tool]) =>
          tool.hook === 'PreToolUse' &&
          tool.questionId === questionId &&
          (id === questionId || toolId === questionId),
      );
      if (matches.length === 1) {
        previousId = matches[0]![0];
        if (toolId === questionId) toolId = previousId;
      }
    }
    const previous = pending.get(previousId);
    const sameCall = previous?.hook === 'PreToolUse' && event.event === 'PermissionRequest';
    const storedQuestionId =
      questionId === 'question' ? previous?.questionId : (questionId ?? undefined);
    const unchanged =
      previous?.attentionKind === attentionKind &&
      !previous.answered &&
      previous.questionId === storedQuestionId &&
      previous.attention === attention;
    const redisplayed = toolId?.startsWith('tool:') && unchanged;
    const ambiguous =
      previous?.ambiguous || (!!previous && !toolId?.startsWith('tool:') && !sameCall);
    // Several anonymous questions can arrive before their permission hooks.
    const prompts = ambiguous || (sameCall && unchanged) ? (previous?.prompts ?? []) : [];
    const paired = event.event === 'PermissionRequest' && prompts.find((p) => p.awaitingPermission);
    if (paired) paired.awaitingPermission = false;
    else
      prompts.push({
        key: (redisplayed && previous.prompts?.[0]?.key) || requestKey,
        preview: attentionKind === 'permission' ? null : attention,
        awaitingPermission: event.event === 'PreToolUse',
      });
    pending.delete(previousId);
    for (const tool of pending.values()) tool.displayed = false;
    pending.set(toolId, {
      at: event.at,
      questionId: storedQuestionId,
      displayed: true,
      requestKeys:
        sameCall && previous.requestKeys ? [...previous.requestKeys, requestKey] : [requestKey],
      prompts: prompts.slice(-TOOL_HISTORY_KEPT),
      hook: event.event,
      attention,
      attentionKind,
      toolName,
      ambiguous,
    });
    this.pendingTools.set(session.id, pending);
    this.needsYou(session, attention, event.at, attentionKind);
  }

  private finishTool(
    session: SessionRecord,
    toolId: string | null,
    toolName: string | undefined,
    at: number,
    questionId: string | null,
    results: Map<string, number>,
    closed: boolean,
  ): void {
    const pending = this.pendingTools.get(session.id);
    if (!pending) {
      if (!this.recovering) this.setState(session, 'working');
      return;
    }
    if (questionId && (toolId === 'question' || !pending.has(toolId))) {
      if (questionId !== 'question' && pending.has(questionId)) toolId = questionId;
      else {
        const questions = [...pending].filter(
          ([id, tool]) => id === 'question' || (id !== 'dialog' && tool.attentionKind === null),
        );
        if (questions.length !== 1) return;
        const [id, candidate] = questions[0]!;
        if (id?.startsWith('tool:') && toolId?.startsWith('tool:')) return;
        const identity = candidate.questionId ?? (id?.startsWith('question:') ? id : undefined);
        if (identity && questionId !== 'question' && identity !== questionId) return;
        toolId = id;
      }
    }
    const request = pending.get(toolId);
    if (!request || request.ambiguous || (this.recovering && at < request.at)) return;
    if (toolId === null && pending.size !== 1) return;
    if (toolId === null && request.toolName !== toolName && (this.recovering || toolName)) return;
    recordResolution(results, request, toolId, at);
    this.turnUpdated = true;
    pending.delete(toolId);
    const tools = [...pending.values()].filter((tool) => !tool.answered);
    if (!tools.length) {
      pending.clear();
      this.pendingTools.delete(session.id);
      this.setState(session, closed ? 'idle' : 'working');
      return;
    }
    const remaining = tools.find((tool) => tool.displayed) ?? tools.at(-1);
    if (remaining?.attention && this.live(session)) {
      remaining.displayed = !remaining.needsFreshDialog;
      this.store.updateSession(session.id, {
        attention: remaining.attention,
        attentionKind: remaining.needsFreshDialog ? null : (remaining.attentionKind ?? null),
      });
    }
  }

  private codexAnswersItself(session: SessionRecord, payload: Payload): boolean {
    const file = payload.transcript_path ?? session.transcriptPath;
    if (!file) return false;
    const turn = typeof payload.turn_id === 'string' ? payload.turn_id : null;
    const known = this.codexReviews.get(session.id);
    if (turn && known?.turn === turn) return known.itself;
    const itself = codexReviewsItself(file, turn);
    if (turn) this.codexReviews.set(session.id, { turn, itself });
    return itself;
  }

  /**
   * False for an event of another Claude process in the session's environment, such as
   * a `claude -p` that the agent runs, once the session has started and has an agent
   * session id.
   */
  private fromRecordedAgent(
    session: SessionRecord,
    event: HookEventParams,
    payload: Payload,
    spooled: boolean,
  ): boolean {
    const own = hookClaude(event);
    // A saved clear must match the old process, but the replacement has a new PID.
    const replay = spooled && event.at <= this.startedAt();
    const agents = replay ? this.previousAgents : this.agentClaudes;
    const recorded = agents.get(session.id);
    const replaced = event.agent === 'codex' && recorded && own && own.pid !== recorded.pid;
    // A resumed Codex can be idle before its first hook, while its old process is still recorded.
    const starting =
      session.state === 'starting' ||
      (replaced && !replay && !session.hooksSeen && session.state !== 'ended');
    if (replaced && !starting && session.state !== 'ended') return false;
    const record = () => {
      if (own) agents.set(session.id, own);
    };
    if (!session.agentSessionId || !payload.session_id || starting) {
      if (!this.stale && (starting || !recorded)) record();
      return true;
    }
    if (payload.session_id === session.agentSessionId) {
      if (!this.stale && (!recorded || (event.agent === 'codex' && session.state === 'ended')))
        record();
      return true;
    }
    if (this.stale || event.event !== 'SessionStart') return false;
    const ended = session.state === 'ended';
    const fork = event.agent === 'codex' && payload.source === 'fork';
    if (!ended && !fork && !['clear', 'resume'].includes(payload.source ?? '')) return false;
    // A Claude that the agent started has the recorded Claude farther up its chain.
    if (recorded && own?.pid === recorded.pid && own.index === recorded.index) return true;
    const resuming =
      !ended &&
      session.state !== 'archived' &&
      !session.hooksSeen &&
      !recorded &&
      !replay &&
      (fork || payload.source === 'resume');
    if (!resuming && (!ended || (spooled && !session.independentOrigin))) return false;
    if (!own || (recorded && isAlive(recorded.pid))) return false;
    if (!this.startedInAgentTerminal(session.id, event, own)) return false;
    record();
    return true;
  }

  private noteHookClaude(sessionId: string, event: HookEventParams): void {
    const own = hookClaude(event);
    if (!own) return;
    const pids = this.hookClaudes.get(sessionId) ?? new Set<number>();
    pids.delete(own.pid);
    pids.add(own.pid);
    if (pids.size > HOOK_CLAUDES_KEPT) pids.delete(pids.values().next().value!);
    this.hookClaudes.set(sessionId, pids);
  }

  /** Compares the hook ancestry with the current shell. Exclude events from before the restart. */
  private startedInAgentTerminal(
    sessionId: string,
    event: HookEventParams,
    own: HookClaude,
  ): boolean {
    const shell = this.agentShellPid(sessionId);
    const seen = this.hookClaudes.get(sessionId);
    for (let index = own.index + 1; index < event.ancestors.length; index++) {
      const pid = event.ancestors[index]!;
      if (pid === shell) return true;
      if (seen?.has(pid)) return false;
    }
    return false;
  }

  private resolveSession(event: HookEventParams, payload: Payload): SessionRecord | null {
    if (event.sessionEnv) {
      const hosted = this.store.getSession(event.sessionEnv);
      if (hosted) {
        const codex = hosted.usesCodex ?? this.isCodex(hosted.agent);
        if (event.agent === 'codex') return codex && !hosted.outside ? hosted : null;
        return codex || this.isGemini?.(hosted) ? null : hosted;
      }
      if (event.agent === 'codex') return null;
    }
    if (!payload.session_id) return null;
    const known = this.store.findSessionByAgentId(event.agent, payload.session_id);
    if (known) return event.agent === 'codex' && !known.outside ? null : known;
    const cwd = existingFolder(payload.cwd);
    if (!cwd) return null;
    const now = event.at;
    const record: SessionRecord = {
      id: randomUUID(),
      title: basename(cwd),
      cwd,
      agent: event.agent,
      usesCodex: event.agent === 'codex',
      state: 'idle',
      outside: true,
      parentId: null,
      agentSessionId: payload.session_id,
      configDir: event.configDir,
      transcriptPath: payload.transcript_path ?? null,
      attention: null,
      needsReopen: false,
      hooksSeen: false,
      workspaces: [],
      ancestors: event.ancestors,
      titleBy: 'folder',
      titleSettled: false,
      createdWorktree: null,
      createdAt: now,
      updatedAt: now,
      endedAt: null,
    };
    this.store.insertSession(record);
    this.store.addActivity(
      record.id,
      `Found a ${event.agent === 'codex' ? 'Codex' : 'Claude'} session in ${cwd} outside sessionhub`,
      'info',
      now,
    );
    return record;
  }

  /**
   * Startup replays hooks for unfinished sessions before their terminals exist.
   * Otherwise a late hook must not bring a stopped session back.
   */
  private live(session: SessionRecord): boolean {
    if (session.state === 'archived' || this.stale) return false;
    return this.recovering || session.outside || this.agentProcessRunning(session.id);
  }

  private setState(session: SessionRecord, state: SessionRecord['state']): void {
    if (!this.live(session)) return;
    this.turnUpdated = true;
    this.store.updateSession(session.id, { state, attention: null, endedAt: null });
  }

  /** Shows the session as waiting on outside work, from `at` until its next turn. */
  private waitOn(session: SessionRecord, waitingOn: string, at: number): void {
    if (!this.live(session)) return;
    this.turnUpdated = true;
    this.store.updateSession(session.id, {
      state: 'waiting',
      attention: waitingOn,
      attentionKind: null,
      waitingSince: at,
    });
  }

  /**
   * `kind` is 'permission' when the owner answers with Allow or Deny, and 'question' for a
   * question that the agent asked with end_turn.
   */
  private needsYou(
    session: SessionRecord,
    attention: string,
    at: number,
    kind: 'permission' | 'question' | null = 'permission',
    options: string[] | null = null,
  ): void {
    if (!this.live(session)) return;
    this.turnUpdated = true;
    this.store.updateSession(session.id, {
      state: 'needs_you',
      attention,
      attentionKind: kind,
      attentionOptions: options,
    });
    this.store.addActivity(session.id, attention, 'attention', at);
  }

  /**
   * Links new issues, pull requests and eligible Markdown files.
   * The agent can register Claude artifacts and existing issues or pull requests with add_artifact.
   */
  private collectArtifacts(
    session: SessionRecord,
    payload: Payload,
    replayedAt?: number | 'closing' | 'artifacts-only',
  ): void {
    const artifactsOnly = replayedAt === 'artifacts-only';
    if (!artifactsOnly) this.turns?.noteTool(session.id, payload.tool_name, payload.tool_input);
    const links = createdItems(payload.tool_name, payload.tool_input, payload.tool_response);
    let addedPullRequest = false;
    for (const link of links) {
      // The pull request of a review session is never the session's own work.
      if (link.kind === 'pr' && isReviewSession(this.store, session.id)) continue;
      if (!artifactsOnly && link.kind === 'pr') this.turns?.notePullRequest(session.id, link.url);
      const { created } = this.store.addArtifact(session.id, {
        kind: link.kind,
        title: link.title,
        url: link.url,
      });
      if (created && link.kind === 'pr') addedPullRequest = true;
      if (created) {
        const label = link.kind === 'pr' ? 'pull request' : 'issue';
        this.store.addActivity(session.id, `Linked ${label} ${link.title}`);
        gitChanged(this.notifier, this.store, session.id);
      }
    }
    if (
      addedPullRequest &&
      replayedAt !== 'closing' &&
      !artifactsOnly &&
      (replayedAt === undefined || !session.done || replayedAt > session.done.at)
    )
      endDoneForPullRequest(this.store, session.id, (id) => this.turns?.dropDone(id));
    if (payload.tool_name === 'Write') this.collectWrittenFile(session, payload.tool_input);
  }

  /** A Markdown file in a temporary folder or under docs/ is a document worth keeping in view. */
  private collectWrittenFile(session: SessionRecord, input: unknown): void {
    const given = (input as { file_path?: unknown } | undefined)?.file_path;
    if (typeof given !== 'string' || !given.endsWith('.md')) return;
    const path = resolve(session.cwd, given);
    const inRepo =
      !relative(session.cwd, path).startsWith('..') && !isAbsolute(relative(session.cwd, path));
    const temporary = isTemporary(path);
    if (!temporary && !(inRepo && /(^|\/)docs\//.test(relative(session.cwd, path)))) return;
    let savedPath = path;
    let savedCopy = false;
    if (temporary) {
      const start = readRegularFile(path, MAX_SAVED_COPY_BYTES, { followSymlinks: true });
      if (!start) return;
      if (!start.truncated) {
        try {
          makePrivateDir(this.savedCopiesDir);
          // One copy per source file: two files with one name do not overwrite each other.
          savedPath = join(this.savedCopiesDir, `${session.id}-${savedCopySuffix(path)}`);
          writeFileSync(savedPath, start.bytes, { mode: 0o600 });
          chmodSync(savedPath, 0o600);
          savedCopy = true;
        } catch {
          return;
        }
      }
    }
    this.store.addArtifact(session.id, {
      kind: 'file',
      title: basename(path),
      path: savedPath,
      savedCopy,
    });
  }
}

function saveTranscriptReply(
  store: Store,
  request: Message,
  commentId: number,
  agent: string,
  answer: TranscriptMessage,
) {
  return store.addAgentReply(commentId, {
    threadId: request.threadId,
    authorName: agent === 'codex' ? 'Codex' : agent === 'gemini' ? 'Gemini' : 'Claude',
    body: answer.text,
    at: answer.at,
    fromTranscript: true,
    ...(agent === 'gemini' && { requestId: request.id }),
    quoteId:
      request.quoteId ?? lastHostText(store.getThread(request.threadId)!.messages, request.id)?.id,
  });
}

export function cancelGeminiReply(store: Store, session: SessionRecord, stoppedAt: number) {
  store.recordGeminiCancellation(session.id, stoppedAt);
  if (!session.transcriptPath) return false;
  const replies = store.recoveredGeminiReplies(session.id);
  if (!replies.length) return false;
  const earlier = replies.find(
    (r) =>
      r.nextPromptAt !== undefined &&
      (r.stoppedAt === undefined || r.stoppedAt >= r.nextPromptAt) &&
      r.promptAt <= stoppedAt &&
      stoppedAt < r.nextPromptAt,
  );
  for (const { prompt, nextPromptAt } of geminiTurnsFromEnd(session.transcriptPath)) {
    if (prompt.at > stoppedAt) continue;
    if (earlier && prompt.at < earlier.promptAt) break;
    const id = commentIdOf(prompt.text);
    const reply = replies.find((r) => r.commentId === id && r.promptAt === prompt.at);
    return (
      !!reply &&
      !reply.withdrawn &&
      (reply.stoppedAt === undefined || reply.stoppedAt >= nextPromptAt) &&
      (reply.nextPromptAt === undefined || stoppedAt < reply.nextPromptAt) &&
      store.reviseGeminiReply(session.id, reply, null)
    );
  }
  return !!earlier && !earlier.withdrawn && store.reviseGeminiReply(session.id, earlier, null);
}

/** Only a verified idle conversation can confirm the newest reply in an owned Gemini transcript. */
export function recoverGeminiReplies(
  store: Store,
  session: SessionRecord,
  idle: boolean,
  pendingDeliveries: ReadonlySet<string>,
  stoppedAt?: number,
  maxBytes?: number,
) {
  const result = { saved: false, needsIdle: false, answeredPrivate: new Set<number>() };
  if (!session.transcriptPath) return result;
  const cancellations = store.geminiCancellations(session.id);
  const canceled = (start: number, end: number, stop?: number) =>
    cancellations.some((at) => at >= start && !afterGeminiTurn(at, end, stop));
  const recovered = store.recoveredGeminiReplies(session.id);
  const openReplies = new Map(
    recovered.map((reply) => [reply.promptAt + ':' + reply.commentId, reply]),
  );
  const tracked = new Set(openReplies.keys());
  const stops = store.geminiStops(session.id);
  if (openReplies.size) {
    result.needsIdle = true;
    for (const {
      prompt,
      answer,
      latest,
      interruptedAt,
      nextPromptAt,
      turnStop,
    } of geminiTurnsFromEnd(session.transcriptPath, stops, maxBytes)) {
      const key = prompt.at + ':' + commentIdOf(prompt.text);
      const previous = openReplies.get(key);
      if (!previous) continue;
      openReplies.delete(key);
      const stopped = stoppedAt !== undefined && prompt.at <= stoppedAt && stoppedAt < nextPromptAt;
      const priorStop =
        previous.stoppedAt !== undefined && previous.stoppedAt < nextPromptAt
          ? previous.stoppedAt
          : undefined;
      const canceledHere = canceled(prompt.at, nextPromptAt, turnStop);
      const outsideTurn = afterGeminiTurn(previous.responseAt, nextPromptAt, turnStop);
      const responseAt =
        answer?.at ?? interruptedAt ?? (outsideTurn ? previous.responseAt : undefined);
      if (
        (previous.nextPromptAt !== undefined && nextPromptAt > previous.nextPromptAt) ||
        (!canceledHere &&
          !outsideTurn &&
          responseAt !== undefined &&
          !(responseAt >= previous.responseAt)) ||
        (!canceledHere &&
          !previous.withdrawn &&
          previous.nextPromptAt === nextPromptAt &&
          previous.stoppedAt === turnStop &&
          answer?.at === previous.responseAt &&
          store.getMessage(previous.messageId)?.body === answer.text)
      ) {
        if (!openReplies.size) break;
        continue;
      }
      if (
        previous.possibleReplyAt !== undefined &&
        previous.possibleReplyAt < nextPromptAt &&
        (!latest ||
          (stopped && previous.possibleReplyAt <= stoppedAt) ||
          previous.withdrawn ||
          (responseAt !== undefined && responseAt > previous.responseAt))
      ) {
        if (!previous.withdrawn)
          result.saved =
            store.reviseGeminiReply(
              session.id,
              latest ? previous : { ...previous, latest, nextPromptAt },
              null,
              true,
            ) || result.saved;
      } else if (previous.withdrawn) {
        const request = store.getMessage(previous.requestId);
        if (!request || store.getThread(request.threadId)?.sessionId !== session.id) {
          store.setRecoveredGeminiReply(session.id, null, previous.messageId);
        } else if (
          !canceledHere &&
          (!latest || idle || stopped) &&
          answer &&
          answer.at >= request.at
        ) {
          store.transaction(() => {
            const messageId = saveTranscriptReply(
              store,
              request,
              previous.commentId,
              'gemini',
              answer,
            );
            if (previous.commentId < 0) result.answeredPrivate.add(request.threadId);
            store.setRecoveredGeminiReply(
              session.id,
              {
                ...previous,
                withdrawn: false,
                responseAt: answer.at,
                messageId,
                ...(!latest && { nextPromptAt }),
                latest,
                stoppedAt: turnStop,
              },
              previous.messageId,
            );
          });
          result.saved = true;
        }
      } else if (priorStop === undefined && canceledHere)
        result.saved = store.reviseGeminiReply(session.id, previous, null) || result.saved;
      else if (
        (!answer || !latest || stopped || idle) &&
        responseAt !== undefined &&
        (answer || outsideTurn || priorStop === undefined || responseAt > previous.responseAt)
      )
        result.saved =
          store.reviseGeminiReply(
            session.id,
            {
              ...previous,
              responseAt,
              latest,
              ...(!latest && { nextPromptAt }),
              stoppedAt: turnStop,
            },
            answer ?? null,
          ) || result.saved;
      if (!openReplies.size) break;
    }
  }
  const pending = new Map<number, Message>();
  for (const request of store.requestsAwaitingAgent(session.id))
    pending.set(request.privateReplyPending ? -request.id : request.threadId, request);
  if (!pending.size) return result;
  result.needsIdle = true;
  for (const { prompt, answer, latest, nextPromptAt, turnStop } of geminiTurnsFromEnd(
    session.transcriptPath,
    stops,
    maxBytes,
  )) {
    const id = commentIdOf(prompt.text);
    if (id === null) continue;
    const request = pending.get(id);
    if (!request || prompt.at < request.at) continue;
    if (pendingDeliveries.size && pendingDeliveries.has(geminiDeliveryId(prompt.text) ?? ''))
      continue;
    pending.delete(id);
    if (!tracked.has(prompt.at + ':' + id) && !canceled(prompt.at, nextPromptAt, turnStop)) {
      const stopped = stoppedAt !== undefined && prompt.at <= stoppedAt;
      if ((!latest || stopped || idle) && answer && answer.at >= request.at) {
        store.transaction(() => {
          const messageId = saveTranscriptReply(store, request, id, 'gemini', answer);
          if (id < 0) result.answeredPrivate.add(request.threadId);
          store.setRecoveredGeminiReply(session.id, {
            latest,
            stoppedAt: turnStop,
            commentId: id,
            requestId: request.id,
            responseAt: answer.at,
            promptAt: prompt.at,
            ...(!latest && { nextPromptAt }),
            messageId,
          });
        });
        result.saved = true;
      }
    }
    if (!pending.size) break;
  }
  return result;
}

/** The start of a turn: its time, and the comment that its prompt holds, if any. */
interface TurnStart {
  commentId: number | null;
  at: number;
}

/**
 * Adds the agent's answer from the transcript to each comment thread that the last turn
 * answered, for agents that answered in the terminal instead of with reply_to_comment.
 * Those are the thread of the prompt, and the thread of a comment that reached the agent
 * during the turn when the answer names that comment. Without `turn`, when the caller did not see the prompt, it is the thread
 * of the last prompt in the transcript. Returns the number of answers.
 */
export function collectTranscriptReplies(
  store: Store,
  session: SessionRecord,
  turn: TurnStart | null = null,
  agent = session.usesCodex ? 'codex' : session.agent,
): number {
  if (!session.transcriptPath) return 0;
  const waiting = store.requestsAwaitingAgent(session.id);
  if (waiting.length === 0) return 0;
  const entries = transcriptEntries(session.transcriptPath, undefined, agent);
  const last = entries.findLastIndex((entry) => entry.role === 'user');
  /** When each comment reached the agent, and the index in `entries` from which an answer counts. */
  const reached = new Map<number | null, { at: number; from: number; during: boolean }>();
  entries.forEach((entry, index) => {
    if (turn ? entry.peer && entry.at >= turn.at : index === last)
      reached.set(commentIdOf(entry.text), { at: entry.at, from: index + 1, during: !!turn });
  });
  if (turn) reached.set(turn.commentId, { at: turn.at, from: 0, during: false });
  let answers = 0;
  for (const request of waiting) {
    const commentId = request.privateReplyPending ? -request.id : request.threadId;
    const comment = reached.get(commentId);
    const asked = request.at;
    // The agent did not see a later message of the thread that still waits.
    if (!comment || comment.at < asked) continue;
    // The text after a comment that came during the turn can be about the prompt of the turn.
    const names = new RegExp(`\\bcomment #?${commentId}\\b`, 'i');
    const answer = entries
      .slice(comment.from)
      .findLast(
        (entry) =>
          entry.role === 'assistant' &&
          entry.at > asked &&
          (!comment.during || names.test(entry.text)),
      );
    if (!answer) continue;
    saveTranscriptReply(store, request, commentId, agent, answer);
    answers += 1;
  }
  return answers;
}
