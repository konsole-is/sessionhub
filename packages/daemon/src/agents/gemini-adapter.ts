import { lstatSync, rmSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { z } from 'zod';
import {
  isFromOwner,
  type DoneReport,
  type GeminiStatus,
  type HookEventParams,
} from '@sessionhub/protocol';
import { shellQuote } from '@sessionhub/protocol/node';
import { readRegularFile } from '../fs/regular-file.ts';
import { makePrivateDir } from '../private-dir.ts';
import { overviewChanged, type Notifier } from '../notifier.ts';
import { ProjectUpdates } from '../projects/project-updates.ts';
import { json } from '../store/db.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import type { SessionService } from '../sessions/session-service.ts';
import { sendToGemini, type GeminiDelivery } from './gemini-inbox.ts';
import { geminiIdle, hasGeminiBackgroundWork } from './gemini-stop.ts';
import {
  geminiDeliveryAnsweredBefore,
  geminiDeliveryId,
  geminiTurnsFromEnd,
} from './transcript.ts';
import type { TurnReports } from './turn-reports.ts';

const transcriptKey = (id: string) => 'gemini-transcript:' + id;
const questionKey = (id: string) => 'gemini-hidden-question:' + id;

const hiddenQuestion = z.object({
  conversationId: z.string(),
  questionId: z.string(),
  attention: z.string(),
  attentionOptions: z.array(z.string()).nullable(),
});

const launchSchema = z.object({
  sessionId: z.string(),
  launchId: z.string(),
});
const statusSchema = launchSchema.extend({
  conversationId: z.string().regex(/^\w[\w-]*$/),
  transcriptPath: z.string().refine(isAbsolute).nullable(),
  agentState: z.string().trim().min(1),
  taskCount: z.number().int().nonnegative(),
  subagents: z.array(z.object({ status: z.string().trim().min(1) })).optional(),
  toolConfirmationPending: z.boolean(),
  searchPath: z.string(),
});

type ResetTurn = (id: string, startedAt: number | 'canceled') => void;

type Observation = { at: number; revision: number };
type Prompt = Observation & { text: string };
type NonIdleStop = { at: number; cancellation?: Observation };
type DeliveryAttempt = Observation & { id: string; idleBeforeSend?: number };

interface Launch {
  sessionId: string;
  startedAt: number;
  reconnect?: 'awaitingStatus' | 'confirmingIdle';
  resumedReport?: boolean;
  matches?: () => boolean;
  marker?: string;
  generation: number;
  turnRevision: number;
  claim?: {
    conversationId: string;
    pending: boolean;
    parentActive: boolean;
    toolConfirmationPending: boolean;
    backgroundAt?: number;
  };
  status?: GeminiStatus;
  staleStatus?: GeminiStatus;
  backgroundAt?: number;
  backgroundRevision?: number;
  idleAt?: number;
  idleRevision?: number;
  turnEnd?: Observation;
  activitySinceIdle?: boolean;
  pendingSubmissionAt?: number;
  unconfirmedDelivery?: DeliveryAttempt;
  nonIdleStop?: NonIdleStop;
  savedAttention?: Pick<
    SessionRecord,
    'state' | 'attention' | 'attentionKind' | 'attentionOptions' | 'waitingSince'
  >;
  instructed?: boolean;
  turn?: {
    start: Observation;
    reminder?: 'pending' | 'continued';
    earlierPrompts?: Set<number>;
    hooksSeen: boolean;
    statusStartRevision?: number;
    prompt?: Prompt;
    recordedInput?: Prompt;
    afterIdle?: boolean;
    submittedAt?: number;
    done?: DoneReport;
  };
}

function invalidateStatus(launch: Launch) {
  launch.generation++;
  if (launch.status) launch.staleStatus = launch.status;
}

function predates(at: number, revision: number, otherAt: number | undefined, otherRevision = 0) {
  return otherAt !== undefined && (at < otherAt || (at === otherAt && revision < otherRevision));
}

function latestObservation(previous: Observation | undefined, at: number, revision: number) {
  return previous && predates(at, revision, previous.at, previous.revision)
    ? previous
    : { at, revision };
}

function predatesSubmission(launch: Launch, at: number, revision = launch.turnRevision) {
  const submittedAt = launch.pendingSubmissionAt ?? launch.turn?.submittedAt;
  return predates(at, revision, submittedAt, launch.turnRevision);
}

function recordIdle(launch: Launch, at: number, revision: number) {
  launch.idleAt = at;
  launch.idleRevision = revision;
}

function isNewReceipt(launch: Launch, deliveryId: string, at: number, attempt?: DeliveryAttempt) {
  const { turn } = launch;
  if (!Number.isFinite(at) || geminiDeliveryId(turn?.prompt?.text) === deliveryId) return false;
  if (attempt?.idleBeforeSend !== undefined && at < attempt.idleBeforeSend) return false;
  if (!attempt && launch.idleAt !== undefined && at <= launch.idleAt) return false;
  if (launch.pendingSubmissionAt !== undefined && at <= launch.pendingSubmissionAt) return false;
  const revision = attempt?.at === at ? attempt.revision : 0;
  const cutoffs = [launch.turnEnd, launch.nonIdleStop?.cancellation, turn?.start, turn?.prompt];
  return cutoffs.every((event) => !event || predates(event.at, event.revision, at, revision));
}

function hasSavedReport(session: SessionRecord) {
  return session.attentionKind === 'question' || session.state === 'waiting';
}

function showsActivity(session: SessionRecord | null) {
  return session?.state === 'working' || session?.attentionKind === 'permission';
}

export function injectGeminiInstructions(text: string) {
  return text
    ? { stdout: JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] }) }
    : null;
}

/** The empty file's identity, undefined before it exists, or false if a first send is unsafe. */
function emptyTranscript(path: string | null) {
  if (!path) return;
  try {
    const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isFile() && stat.size === 0n && readRegularFile(path, 1)?.bytes.length === 0)
      return String(stat.dev) + '/' + String(stat.ino);
    return false;
  } catch {
    return false;
  }
}

function transcriptHasLaterPrompt(path: string | null, at: number) {
  if (!path) return false;
  const [latest] = geminiTurnsFromEnd(path);
  return latest !== undefined && at < latest.prompt.at;
}

function unfinishedGeminiRequest(path: string | null) {
  if (!path) return;
  try {
    const tail = readRegularFile(path, 256 * 1024, { fromEnd: true });
    const text = tail?.bytes.toString('utf8');
    if (!text?.endsWith('\n')) return;
    const line = text.trimEnd().split('\n').at(-1);
    if (!line) return;
    const step = JSON.parse(line);
    if (
      step.type === 'USER_INPUT' &&
      step.source === 'USER_EXPLICIT' &&
      step.status === 'DONE' &&
      typeof step.content === 'string' &&
      step.content.trim() &&
      !/^\s*(?:<USER_REQUEST>\s*)?\[sessionhub restart\]/.test(step.content)
    )
      return text;
  } catch {
    return;
  }
}

export class GeminiAdapter {
  private revision = 0;
  private readonly launches = new Map<string, Launch>();
  private readonly sending = new Map<string, { pending?: DeliveryAttempt }>();
  private readonly store: Store;
  private readonly sessions: SessionService;
  private readonly notifier: Notifier;

  constructor(store: Store, sessions: SessionService, notifier: Notifier) {
    this.store = store;
    this.sessions = sessions;
    this.notifier = notifier;
  }

  private saveAttention(launch: Launch, session: SessionRecord) {
    if (launch.turn || launch.pendingSubmissionAt !== undefined || !hasSavedReport(session)) return;
    const { id, state, attention, attentionKind, attentionOptions, waitingSince } = session;
    if (attentionKind === 'question')
      this.store.setValue(
        questionKey(id),
        JSON.stringify({
          conversationId: session.agentSessionId,
          questionId: this.sessions.geminiMessages.questionId(id),
          attention,
          attentionOptions,
        }),
      );
    launch.savedAttention = { state, attention, attentionKind, attentionOptions, waitingSince };
  }

  private clearSavedAttention(launch: Launch) {
    if (launch.savedAttention?.attentionKind === 'question')
      this.store.setValue(questionKey(launch.sessionId), null);
    delete launch.savedAttention;
  }

  recoverQuestion(session: SessionRecord): SessionRecord {
    const key = questionKey(session.id);
    const value = this.store.value(key);
    if (!value) return session;
    const saved = hiddenQuestion.safeParse(json(value, null));
    if (
      saved.success &&
      showsActivity(session) &&
      saved.data.conversationId === session.agentSessionId &&
      saved.data.questionId === this.sessions.geminiMessages.questionId(session.id)
    ) {
      const { attention, attentionOptions } = saved.data;
      this.store.updateSession(session.id, {
        state: 'needs_you',
        attentionKind: 'question',
        attention,
        attentionOptions,
      });
    }
    this.store.setValue(key, null);
    return this.store.getSession(session.id)!;
  }

  start(
    terminalId: string,
    sessionId: string,
    command: string,
    dir: string,
    state: string | undefined,
    foreground: () => number | null,
    shell: string,
  ) {
    const launch: Launch = {
      sessionId,
      startedAt: Date.now(),
      generation: 0,
      turnRevision: ++this.revision,
    };
    const session = this.store.getSession(sessionId);
    if (session?.agentSessionId) {
      launch.reconnect = 'awaitingStatus';
      launch.resumedReport = hasSavedReport(session);
    }
    if (state) {
      const file = resolve(state);
      const matches = () => readRegularFile(file, 16)?.bytes.toString() === 'gemini';
      this.launches.set(terminalId, { ...launch, matches });
      return 'printf gemini >| ' + shellQuote(file.replaceAll('\\', '/')) + ' && ' + command;
    }
    makePrivateDir(dir);
    const marker = resolve(dir, terminalId + '.gemini.pid');
    const matches = () => Number(readRegularFile(marker, 16)?.bytes.toString()) === foreground();
    this.launches.set(terminalId, { ...launch, matches, marker });
    const fish = shell === 'fish';
    const script = 'set -C; /bin/ps -o pgid= -p $$ > "$0"' + (fish ? ' && echo ready' : '');
    const record = '/bin/sh -c ' + shellQuote(script) + ' ' + shellQuote(marker);
    // Fish shares a job across a pipeline. Only the block should read the pipe.
    if (fish)
      return record + ' | begin; read -l sessionhub_ready; and ' + command + ' </dev/tty; end';
    return '( ' + record + ' && ' + command + ' )';
  }

  detach(terminalId: string) {
    const launch = this.launches.get(terminalId);
    if (!launch) return;
    delete launch.matches;
    delete launch.claim;
    delete launch.status;
    delete launch.turn;
    if (
      launch.savedAttention &&
      this.sessions.agentTerminal(launch.sessionId)?.id === terminalId &&
      showsActivity(this.store.getSession(launch.sessionId))
    )
      this.update(launch.sessionId, launch.savedAttention);
    this.clearSavedAttention(launch);
  }

  forget(terminalId: string) {
    const marker = this.launches.get(terminalId)?.marker;
    this.detach(terminalId);
    this.launches.delete(terminalId);
    if (marker) {
      try {
        rmSync(marker, { force: true });
      } catch {
        return;
      }
    }
  }

  has(terminalId: string) {
    return this.launches.has(terminalId);
  }

  /** Even an incomplete status or owner input can mean the server started work. */
  untouched(terminalId: string): boolean {
    return this.launches.get(terminalId)?.generation === 0;
  }

  /** A fork can request permission without changing the original session's attention. */
  awaitsPermission(terminalId: string) {
    const launch = this.launches.get(terminalId);
    return launch?.claim?.toolConfirmationPending || launch?.status?.toolConfirmationPending;
  }

  /** A missing status cannot rule out an approval dialog, even in a fork. */
  blocksInput(terminalId: string) {
    const launch = this.launches.get(terminalId);
    if (!launch) return false;
    return (
      !launch.matches?.() ||
      !launch.claim?.conversationId ||
      this.awaitsPermission(terminalId) ||
      this.store.getSession(launch.sessionId)?.attentionKind === 'permission'
    );
  }

  ownsSession(sessionId: string) {
    return this.has(this.sessions.agentTerminal(sessionId)?.id ?? '');
  }

  ownsTranscript(session: SessionRecord) {
    return (
      session.agent === 'gemini' &&
      !!session.transcriptPath &&
      this.store.value(transcriptKey(session.id)) === session.transcriptPath
    );
  }

  private live(terminalId: string, id: string) {
    return (
      this.sessions.agentTerminal(id)?.id === terminalId &&
      this.sessions.agentRunning(id) &&
      this.launches.get(terminalId)?.matches?.()
    );
  }

  /**
   * An idle parent can still have running subagents or tasks. They keep the turn active.
   * A conversation switch suspends the original binding until the owner returns to it.
   */
  async report(params: unknown, resetTurn: ResetTurn) {
    const identity = launchSchema.safeParse(params);
    if (!identity.success) return null;
    const { sessionId: id, launchId } = identity.data;
    const launch = this.launches.get(launchId);
    if (!launch?.matches || launch.sessionId !== id) return null;
    invalidateStatus(launch);
    const generation = launch.generation;
    const parsed = statusSchema.safeParse(params);
    if (!parsed.success) {
      if (!launch.claim?.toolConfirmationPending) delete launch.claim;
      delete launch.status;
      return null;
    }
    const { sessionId: _id, launchId: _launchId, ...status } = parsed.data;
    const { conversationId, transcriptPath, toolConfirmationPending, agentState } = status;
    if (launch.status?.conversationId !== conversationId) delete launch.status;
    const listedWork = hasGeminiBackgroundWork(status);
    const parentWorking =
      agentState === 'working' || agentState === 'tool_use' || agentState === 'reviewing';
    const parentActive = parentWorking || toolConfirmationPending;
    const owner =
      listedWork || parentActive ? this.store.findSessionByAgentId('gemini', conversationId) : null;
    const ownerLaunch = owner && (owner.id === id ? launch : this.attached(owner.id));
    const workInProgress = (client: Launch) =>
      client.nonIdleStop !== undefined || client.backgroundAt !== undefined;
    const awaitingAnswer =
      toolConfirmationPending &&
      owner?.state === 'idle' &&
      owner.projectId &&
      new ProjectUpdates(this.store).isAnswer(owner.id, owner.projectId);
    const confirmsWork = (client: Launch) =>
      listedWork ||
      (parentActive && workInProgress(client)) ||
      (toolConfirmationPending &&
        (client !== launch ||
          awaitingAnswer ||
          (owner?.attentionKind === 'question' && (!parentWorking || client.activitySinceIdle)) ||
          client.turn !== undefined ||
          client.pendingSubmissionAt !== undefined));
    const reportedAt = Date.now();
    const revision = ++this.revision;
    const recordWork = (client: Launch) => {
      this.observeBackground(client, reportedAt, revision);
      client.backgroundAt = reportedAt;
    };
    if (launch.reconnect === 'awaitingStatus' && (parentActive || listedWork) && owner?.id === id)
      launch.reconnect = 'confirmingIdle';
    const claim = {
      conversationId,
      pending: true,
      parentActive,
      toolConfirmationPending,
      backgroundAt: confirmsWork(ownerLaunch ?? launch) ? reportedAt : undefined,
    };
    launch.claim = claim;
    if (claim.backgroundAt !== undefined && this.attached(id) === launch) {
      if (ownerLaunch) recordWork(ownerLaunch);
      else if (this.store.getSession(id)?.agentSessionId === null) recordWork(launch);
    }
    for (const [terminalId, other] of this.launches) {
      if (
        other !== launch &&
        other.claim?.conversationId === conversationId &&
        (other === ownerLaunch || other.claim.pending || this.live(terminalId, other.sessionId))
      ) {
        invalidateStatus(other);
        invalidateStatus(launch);
      }
    }
    try {
      await this.sessions.refreshAgents();
    } finally {
      claim.pending = false;
    }
    const background = listedWork || (toolConfirmationPending && workInProgress(launch));
    if (
      this.launches.get(launchId) !== launch ||
      generation !== launch.generation ||
      (!background &&
        predates(reportedAt, revision, launch.nonIdleStop?.at, launch.backgroundRevision)) ||
      !this.live(launchId, id)
    )
      return null;
    const session = this.store.getSession(id)!;
    if (
      (session.agentSessionId && session.agentSessionId !== conversationId) ||
      this.soleClaim(conversationId) !== launch
    )
      return null;
    const known = this.store.findSessionByAgentId('gemini', conversationId);
    if (known && known.id !== id) return null;
    launch.status = status;
    const patch: Partial<SessionRecord> = {};
    if (!session.agentSessionId) patch.agentSessionId = conversationId;
    if (transcriptPath && session.transcriptPath !== transcriptPath) {
      this.store.setValue(transcriptKey(id), transcriptPath);
      patch.transcriptPath = transcriptPath;
    }
    const active = parentActive || background;
    const idle = agentState === 'idle' && !active && launch.reconnect !== 'awaitingStatus';
    const savedReport = hasSavedReport(session);
    const submittedAt = launch.pendingSubmissionAt;
    const continuesAfterStop =
      !launch.turn &&
      submittedAt === undefined &&
      active &&
      (launch.nonIdleStop?.cancellation !== undefined ||
        ((savedReport || launch.savedAttention !== undefined) &&
          (launch.resumedReport || launch.reconnect !== undefined || workInProgress(launch))));
    if (active || idle) delete launch.reconnect;
    else if (agentState === 'idle') launch.reconnect = 'confirmingIdle';
    const backgroundInIdleSession = background && session.state === 'idle';
    const continuingBackground =
      savedReport && background && (agentState === 'idle' || toolConfirmationPending);
    const firstStatus = launch.activitySinceIdle === undefined;
    const newWork =
      active &&
      !continuesAfterStop &&
      (submittedAt !== undefined ||
        (launch.turn
          ? launch.turn.afterIdle && parentActive && !confirmsWork(launch)
          : backgroundInIdleSession || (!launch.activitySinceIdle && !continuingBackground)));
    if (active) {
      if (continuesAfterStop || confirmsWork(launch) || (newWork && toolConfirmationPending))
        recordWork(launch);
      launch.activitySinceIdle = !continuesAfterStop;
    } else if (idle) {
      delete launch.backgroundAt;
      delete launch.nonIdleStop;
      delete launch.unconfirmedDelivery;
      recordIdle(launch, reportedAt, revision);
      if (launch.turn) launch.turn.afterIdle = true;
      else launch.activitySinceIdle = false;
    }
    if (active && submittedAt === undefined && launch.turn?.reminder === 'pending') {
      launch.turn.reminder = 'continued';
      delete launch.turn.afterIdle;
    } else if (newWork) {
      this.startTurnWithoutHook(launch, resetTurn, reportedAt, firstStatus);
      patch.done = null;
    }
    if (continuesAfterStop) this.saveAttention(launch, session);
    if (
      toolConfirmationPending &&
      (launch.turn || workInProgress(launch) || launch.savedAttention)
    ) {
      this.showPermission(session, patch);
    } else if (idle && showsActivity(session)) {
      Object.assign(patch, launch.savedAttention ?? { state: 'idle', attention: null });
    } else if (
      newWork ||
      (continuesAfterStop && savedReport) ||
      session.state === 'starting' ||
      session.attentionKind === 'permission' ||
      backgroundInIdleSession
    ) {
      patch.state = launch.turn || active || launch.savedAttention ? 'working' : 'idle';
      patch.attention = null;
    }
    if (Object.keys(patch).length) this.update(id, patch);
    if (idle && showsActivity(session)) this.clearSavedAttention(launch);
    const current = this.store.getSession(id)!;
    if (idle) this.sessions.rememberInitialPrompt(current, conversationId);
    void this.sessions.continueAfterRestart(current).catch((error: Error) => {
      process.stderr.write('Could not resume Gemini. ' + error.message + '\n');
    });
    return status;
  }

  private soleClaim(conversationId: string) {
    let found: Launch | undefined;
    for (const [terminalId, launch] of this.launches) {
      if (
        launch.claim?.conversationId !== conversationId ||
        !this.live(terminalId, launch.sessionId)
      )
        continue;
      if (found) return;
      found = launch;
    }
    return found;
  }

  /** Even a pending or duplicate claim can mean that a client resumed archived work. */
  hasClaim(conversationId: string) {
    return [...this.launches.values()].some(
      (launch) => launch.claim?.conversationId === conversationId,
    );
  }

  /** Only a single live, visible client can claim a conversation. */
  find(conversationId: unknown) {
    if (typeof conversationId !== 'string' || !conversationId) return;
    const found = this.soleClaim(conversationId);
    if (found?.status && this.store.getSession(found.sessionId)?.agentSessionId === conversationId)
      return found;
  }

  current(id: string) {
    const launch = this.find(this.store.getSession(id)?.agentSessionId);
    return launch?.sessionId === id ? launch : undefined;
  }

  private pendingClaim(launch: Launch) {
    const { claim, sessionId } = launch;
    if (!claim?.pending) return;
    const bound = this.store.getSession(sessionId)?.agentSessionId;
    if (bound === null || bound === claim.conversationId) return claim;
  }

  private latestBackgroundAt(launch: Launch) {
    const pendingAt = this.pendingClaim(launch)?.backgroundAt;
    const timestamps = [launch.nonIdleStop?.at, launch.backgroundAt, pendingAt].filter(
      (time) => time !== undefined,
    );
    return timestamps.length ? Math.max(...timestamps) : undefined;
  }

  private observeBackground(launch: Launch, at: number, revision: number) {
    const latest = this.latestBackgroundAt(launch);
    if (latest !== undefined && at < latest) return;
    launch.backgroundRevision =
      at === latest ? Math.max(launch.backgroundRevision ?? 0, revision) : revision;
  }

  private inputPending(launch: Launch) {
    return (
      this.sending.has(launch.sessionId) ||
      launch.unconfirmedDelivery !== undefined ||
      launch.pendingSubmissionAt !== undefined
    );
  }

  private pendingDelivery(launch: Launch) {
    return this.sending.get(launch.sessionId)?.pending ?? launch.unconfirmedDelivery;
  }

  private retireDelivery(launch: Launch) {
    delete launch.unconfirmedDelivery;
    const sender = this.sending.get(launch.sessionId);
    if (sender) delete sender.pending;
  }

  private attached(sessionId: string) {
    const terminal = this.sessions.agentTerminal(sessionId);
    if (!terminal) return;
    const launch = this.launches.get(terminal.id);
    if (launch?.sessionId === sessionId && launch.matches) return launch;
  }

  blocksRestart(sessionId: string) {
    const launch = this.attached(sessionId);
    return (
      !!launch &&
      (launch.reconnect !== undefined ||
        this.inputPending(launch) ||
        this.pendingClaim(launch)?.parentActive === true ||
        this.latestBackgroundAt(launch) !== undefined)
    );
  }

  private startTurnWithoutHook(
    launch: Launch,
    resetTurn: ResetTurn,
    reportedAt: number,
    firstStatus = false,
  ) {
    const { sessionId, pendingSubmissionAt } = launch;
    delete launch.resumedReport;
    this.clearSavedAttention(launch);
    launch.activitySinceIdle = true;
    launch.turn = {
      start: {
        at: pendingSubmissionAt ?? reportedAt,
        revision: pendingSubmissionAt === undefined ? ++this.revision : launch.turnRevision,
      },
      hooksSeen: false,
      earlierPrompts: new Set(
        this.store.recoveredGeminiReplies(sessionId).map((reply) => reply.promptAt),
      ),
    };
    if (pendingSubmissionAt !== undefined) {
      launch.turn.submittedAt = pendingSubmissionAt;
      delete launch.pendingSubmissionAt;
      if (launch.nonIdleStop) launch.backgroundAt = this.latestBackgroundAt(launch);
      delete launch.nonIdleStop;
    } else if (!firstStatus) launch.turn.statusStartRevision = launch.turn.start.revision;
    resetTurn(sessionId, launch.turn.start.at);
  }

  beginToolCall(launch: Launch, resetTurn: ResetTurn) {
    if (launch.pendingSubmissionAt !== undefined) {
      this.startTurnWithoutHook(launch, resetTurn, launch.pendingSubmissionAt);
      invalidateStatus(launch);
      if (this.store.getSession(launch.sessionId)?.attentionKind !== 'permission')
        this.update(launch.sessionId, { state: 'working', attention: null, done: null });
      return;
    }
    if (launch.turn?.reminder !== 'pending') return;
    launch.turn.reminder = 'continued';
    delete launch.turn.afterIdle;
    invalidateStatus(launch);
  }

  private submitted(launch: Launch, at: number) {
    if (launch.nonIdleStop) {
      launch.backgroundAt = this.latestBackgroundAt(launch);
      delete launch.nonIdleStop;
    }
    if (launch.backgroundAt !== undefined && at > launch.backgroundAt) launch.backgroundAt = at;
    this.clearSavedAttention(launch);
    launch.pendingSubmissionAt = Math.max(launch.pendingSubmissionAt ?? at, at);
    launch.turnRevision = ++this.revision;
  }

  /** For a saved prompt, pass the question ID from before the first wait. */
  ownerSubmitted(terminalId: string, questionId?: string) {
    const launch = this.launches.get(terminalId);
    if (!launch) return;
    invalidateStatus(launch);
    const { sessionId } = launch;
    const session = this.store.getSession(sessionId);
    if (!session?.agentSessionId) {
      if (
        session?.state === 'starting' &&
        questionId === undefined &&
        this.attached(sessionId) === launch
      )
        this.submitted(launch, Date.now());
      return;
    }
    if (
      this.soleClaim(session.agentSessionId) !== launch ||
      (questionId !== undefined &&
        this.sessions.geminiMessages.questionId(sessionId) !== questionId)
    )
      return;
    this.submitted(launch, Date.now());
    this.questionAnswered(sessionId);
    if (hasSavedReport(session)) this.update(sessionId, { state: 'working', attention: null });
  }

  recoveredSubmission(sessionId: string, deliveryId: string, at: number) {
    const launch = this.current(sessionId);
    if (!launch) return;
    const delivery = this.pendingDelivery(launch);
    const attempt = delivery?.id === deliveryId ? delivery : undefined;
    if (attempt) this.retireDelivery(launch);
    if (!isNewReceipt(launch, deliveryId, at, attempt)) return;
    if (
      launch.reconnect &&
      !launch.turn &&
      this.latestBackgroundAt(launch) === undefined &&
      launch.status?.transcriptPath &&
      geminiDeliveryAnsweredBefore(
        launch.status.transcriptPath,
        { deliveryId, at },
        launch.startedAt,
        this.store.geminiStops(sessionId),
      )
    )
      return;
    invalidateStatus(launch);
    this.submitted(launch, at);
  }

  questionAnswered(sessionId: string) {
    for (const launch of this.launches.values()) {
      if (launch.sessionId !== sessionId) continue;
      if (launch.savedAttention?.attentionKind === 'question') this.clearSavedAttention(launch);
    }
  }

  prepareDecisionAnswer(sessionId: string) {
    const launch = this.attached(sessionId);
    if (launch?.savedAttention?.attentionKind !== 'question') return;
    this.store.setValue(questionKey(sessionId), null);
    return () => {
      delete launch.savedAttention;
    };
  }

  async deliver(delivery: GeminiDelivery) {
    const launch = this.find(delivery.conversationId);
    if (!launch || delivery.signal?.aborted) return false;
    const { sessionId } = launch;
    const attempt = {
      id: delivery.id,
      at: Date.now(),
      revision: ++this.revision,
      idleBeforeSend: launch.idleAt,
    };
    delete launch.unconfirmedDelivery;
    this.sending.set(sessionId, { pending: attempt });
    try {
      invalidateStatus(launch);
      let submittedAt = attempt.at;
      const accepted = await sendToGemini({
        ...delivery,
        onAccepted(at) {
          if (Number.isFinite(at)) submittedAt = at;
          delivery.onAccepted?.(at);
        },
      });
      if (!accepted) return false;
      this.retireDelivery(launch);
      if (isNewReceipt(launch, delivery.id, submittedAt, attempt)) {
        const current = this.running(sessionId) ?? launch;
        if (current === launch || isNewReceipt(current, delivery.id, submittedAt, attempt))
          this.submitted(current, submittedAt);
      }
      return true;
    } finally {
      const pending = this.sending.get(sessionId)?.pending;
      this.sending.delete(sessionId);
      if (pending) {
        const current = this.attached(sessionId);
        if (current) current.unconfirmedDelivery = pending;
      }
      for (const client of this.launches.values())
        if (client.sessionId === sessionId) invalidateStatus(client);
    }
  }

  restartCheck(session: SessionRecord, initial = false) {
    const { id, agentSessionId, transcriptPath } = session;
    const input = initial ? undefined : unfinishedGeminiRequest(transcriptPath);
    let path = transcriptPath;
    let file = initial ? emptyTranscript(path) : undefined;
    const revision = this.revision;
    return (): boolean | 'wait' => {
      const launch = this.current(id);
      const status = launch?.status;
      if (
        !launch ||
        launch.turnRevision > revision ||
        launch.turn ||
        !status ||
        status === launch.staleStatus ||
        !geminiIdle(status, agentSessionId)
      )
        return false;
      if (launch.reconnect) return 'wait';
      if (!initial)
        return (
          !!input &&
          status.transcriptPath === transcriptPath &&
          unfinishedGeminiRequest(transcriptPath) === input
        );
      if (file === false) return false;
      if (!status.transcriptPath) return 'wait';
      path ??= status.transcriptPath;
      if (path !== status.transcriptPath) return false;
      const current = emptyTranscript(path);
      if (current === false || (file && current !== file)) return false;
      if (!current) return 'wait';
      file = current;
      return true;
    };
  }

  private freshStatus(launch: Launch | undefined) {
    if (
      !launch ||
      launch.reconnect ||
      this.inputPending(launch) ||
      launch.status === launch.staleStatus
    )
      return;
    if (launch.status?.agentState === 'idle' && launch.turn && !launch.turn.afterIdle) return;
    return launch.status;
  }

  idleForReplyRecovery(session: SessionRecord) {
    const status = this.freshStatus(this.current(session.id));
    return (
      geminiIdle(status, session.agentSessionId) &&
      status?.transcriptPath === session.transcriptPath
    );
  }

  stopCheck(id: string) {
    const original = this.current(id);
    const turn = original?.turn;
    return () => {
      const launch = this.current(id);
      if (!launch || launch !== original || (launch.turn && launch.turn !== turn)) return;
      return this.freshStatus(launch);
    };
  }

  get turnRevision() {
    return this.revision;
  }

  /** A startup hook can precede the visible client's first status line. */
  async waitFor(root: unknown, conversation: unknown) {
    if (typeof root !== 'string' || !root || root !== conversation) return;
    await this.sessions.refreshAgents();
    const deadline = Date.now() + 500;
    while (
      !this.find(root) &&
      [...this.launches].some(
        ([terminalId, launch]) =>
          (!launch.claim?.conversationId ||
            (launch.claim.pending && launch.claim.conversationId === root)) &&
          this.live(terminalId, launch.sessionId),
      ) &&
      Date.now() < deadline
    )
      await pause(25);
    return this.find(root);
  }

  private running(id: string) {
    const terminal = this.sessions.agentTerminal(id);
    if (!terminal) return;
    const launch = this.launches.get(terminal.id);
    if (launch?.sessionId === id && this.live(terminal.id, id)) return launch;
  }

  activeTurn(id: string) {
    return this.running(id)?.turn;
  }

  private newerWork(launch: Launch, at: number, revision: number) {
    const backgroundAt = this.latestBackgroundAt(launch);
    const delivery = this.pendingDelivery(launch);
    return (
      predatesSubmission(launch, at, revision) ||
      predates(at, revision, delivery?.at, delivery?.revision) ||
      predates(at, revision, backgroundAt, launch.backgroundRevision)
    );
  }

  private stopStatus(id: string, turn: Launch['turn'], at: number, revision: number) {
    const launch = this.running(id);
    if (!launch || (launch.turn?.prompt && at < launch.turn.prompt.at)) return 'turnChanged';
    if (this.newerWork(launch, at, revision)) return 'newerWork';
    return launch.turn && launch.turn === turn ? 'current' : 'turnChanged';
  }

  private update(id: string, patch: Partial<SessionRecord>) {
    this.store.updateSession(id, patch);
    this.notifier.changed('sessions');
    overviewChanged(this.notifier, this.store, id);
  }

  private showPermission(session: SessionRecord, patch: Partial<SessionRecord>) {
    if (session.attentionKind === 'permission') return;
    patch.state = 'needs_you';
    patch.attentionKind = 'permission';
    patch.attention = 'Answer the permission request in Antigravity.';
    this.store.addActivity(session.id, patch.attention, 'attention');
  }

  private advanceTurn(launch: Launch, backgroundAt?: number, alreadySubmitted = false) {
    launch.backgroundAt = backgroundAt;
    delete launch.idleAt;
    delete launch.idleRevision;
    delete launch.nonIdleStop;
    if (!alreadySubmitted) launch.turnRevision = ++this.revision;
    invalidateStatus(launch);
  }

  private recordNonIdleStop(
    launch: Launch,
    { at, canceled, revision }: { at: number; canceled: boolean; revision: number },
    patch: Partial<SessionRecord>,
    permissionPending: boolean,
  ) {
    const previous = launch.nonIdleStop;
    this.observeBackground(launch, at, revision);
    launch.nonIdleStop = {
      at: Math.max(previous?.at ?? at, at),
      cancellation: canceled
        ? latestObservation(previous?.cancellation, at, revision)
        : previous?.cancellation,
    };
    const session = this.store.getSession(launch.sessionId)!;
    this.saveAttention(launch, session);
    if (canceled && launch.pendingSubmissionAt !== undefined && at >= launch.pendingSubmissionAt)
      delete launch.pendingSubmissionAt;
    if (!launch.turn) launch.activitySinceIdle = false;
    else if (launch.pendingSubmissionAt === undefined) delete launch.turn.afterIdle;
    if (launch.status) launch.staleStatus = launch.status;
    patch.done = null;
    if (permissionPending || session.attentionKind === 'permission')
      this.showPermission(session, patch);
    else {
      patch.state = 'working';
      patch.attention = null;
    }
  }

  private finishIdle(launch: Launch, at: number) {
    const { sessionId, claim } = launch;
    if (claim && claim.conversationId === this.store.getSession(sessionId)?.agentSessionId) {
      claim.pending = false;
      claim.toolConfirmationPending = false;
      delete claim.backgroundAt;
    }
    if (launch.status?.toolConfirmationPending)
      launch.status = { ...launch.status, toolConfirmationPending: false };
    this.advanceTurn(launch);
    delete launch.reconnect;
    this.retireDelivery(launch);
    recordIdle(launch, at, launch.turnRevision);
    launch.turnEnd = latestObservation(launch.turnEnd, at, launch.turnRevision);
    delete launch.pendingSubmissionAt;
    delete launch.turn;
  }

  private finishBackground(launch: Launch, at: number) {
    const { sessionId, savedAttention, pendingSubmissionAt } = launch;
    const session = this.store.getSession(sessionId);
    this.finishIdle(launch, at);
    launch.activitySinceIdle = true;
    if (pendingSubmissionAt !== undefined)
      this.update(sessionId, { state: 'idle', attention: null, done: null });
    else if (showsActivity(session))
      this.update(sessionId, savedAttention ?? { state: 'idle', attention: null });
    this.clearSavedAttention(launch);
  }

  async handle(
    event: HookEventParams,
    turns: TurnReports,
    resetTurn: ResetTurn,
    cancelReply: (session: SessionRecord, at: number) => void,
  ) {
    const { payload, at } = event;
    if (payload.hookEventName !== event.event) return;
    const { rootConversationId, conversationId } = payload;
    if (
      typeof rootConversationId !== 'string' ||
      !rootConversationId ||
      rootConversationId !== conversationId
    )
      return;
    const canceled =
      event.event === 'Stop' &&
      (payload.terminationReason === 'USER_CANCELED' || payload.terminationReason === 'ERROR');
    const invocation = event.event === 'PreInvocation';
    const input = typeof payload.lastUserInput === 'string' ? payload.lastUserInput : undefined;
    const initial =
      Number(payload.invocationNum ?? 0) === 0 &&
      payload.continuationActive !== true &&
      Number(payload.executionNum ?? 0) === 0;
    const promptLaunch = invocation && initial && input ? this.find(rootConversationId) : undefined;
    const revision = ++this.revision;
    const visible = await this.waitFor(rootConversationId, conversationId);
    const original =
      !visible && event.event === 'Stop'
        ? this.store.findSessionByAgentId('gemini', rootConversationId)
        : undefined;
    const launch = visible ?? (original && this.running(original.id));
    const beforePrompt = launch?.turn?.prompt && at < launch.turn.prompt.at;
    const newerWork =
      event.event === 'Stop' &&
      payload.fullyIdle === true &&
      launch &&
      !beforePrompt &&
      this.newerWork(launch, at, revision);
    if (canceled) {
      const session = visible ? this.store.getSession(visible.sessionId) : original;
      if (
        session &&
        (!session.transcriptPath || this.ownsTranscript(session)) &&
        (!newerWork ||
          (!launch?.turn?.prompt && transcriptHasLaterPrompt(session.transcriptPath, at)))
      )
        cancelReply(session, at);
    }
    if (newerWork) return;
    const promptAfterStop =
      promptLaunch &&
      promptLaunch === launch &&
      !launch.turn &&
      launch.pendingSubmissionAt === undefined &&
      launch.turnEnd !== undefined &&
      at > launch.turnEnd.at;
    const stale =
      !launch ||
      (launch.turnRevision > revision && !promptAfterStop) ||
      beforePrompt ||
      (event.event !== 'SessionStart' &&
        event.event !== 'PreInvocation' &&
        (launch.turn?.statusStartRevision ?? 0) > revision);
    if (
      original &&
      (stale || !launch.turn) &&
      !canceled &&
      payload.fullyIdle === true &&
      (!original.transcriptPath || this.ownsTranscript(original))
    )
      this.store.recordGeminiStop(original.id, at);
    if (!launch || (stale && event.event !== 'Stop')) return;
    const id = launch.sessionId;
    const patch: Partial<SessionRecord> = { hooksSeen: true };
    const takeInstructions = () => {
      if (!invocation && event.event !== 'SessionStart') return false;
      if (launch.instructed || this.current(id) !== launch) return false;
      launch.instructed = true;
      return true;
    };
    switch (event.event) {
      case 'SessionStart':
        break;
      case 'PreInvocation':
      case 'PreToolUse':
      case 'PostToolUse': {
        const previous = launch.turn?.prompt;
        const submittedAt = launch.pendingSubmissionAt;
        if (
          (launch.turnEnd !== undefined && at < launch.turnEnd.at) ||
          (!initial &&
            !launch.turn &&
            submittedAt === undefined &&
            launch.nonIdleStop?.cancellation !== undefined) ||
          predatesSubmission(launch, at) ||
          (previous && previous.revision > revision)
        )
          return;
        const newPrompt =
          initial &&
          ((invocation && launch.turn?.afterIdle) ||
            (input && previous && input !== previous.text));
        if (!launch.turn || newPrompt || submittedAt !== undefined) {
          if (!launch.turn && event.event === 'PostToolUse' && submittedAt === undefined) return;
          this.advanceTurn(launch, this.latestBackgroundAt(launch), submittedAt !== undefined);
          this.clearSavedAttention(launch);
          delete launch.resumedReport;
          launch.activitySinceIdle = true;
          launch.turn = { hooksSeen: true, start: { at, revision } };
          if (submittedAt !== undefined) launch.turn.submittedAt = submittedAt;
          resetTurn(id, at);
          patch.done = null;
        } else launch.turn.hooksSeen = true;
        if (launch.turn.afterIdle) invalidateStatus(launch);
        delete launch.pendingSubmissionAt;
        delete launch.turn.afterIdle;
        if (launch.turn.reminder === 'pending' && (!initial || !invocation))
          launch.turn.reminder = 'continued';
        if (!launch.turn.prompt && input && (initial || !launch.turn.reminder)) {
          launch.turn.prompt = { text: input, revision, at };
          if (isFromOwner(input) && !geminiDeliveryId(input)) {
            launch.turn.recordedInput = launch.turn.prompt;
            this.store.addOwnerMessage(id, input.replace(/\s+/g, ' ').slice(0, 160), at);
          }
        }
        if (this.store.getSession(id)?.attentionKind !== 'permission') {
          patch.state = 'working';
          patch.attention = null;
        }
        const tool = payload.toolCall as { name?: unknown; args?: unknown } | undefined;
        if (event.event === 'PreToolUse' && typeof tool?.name === 'string')
          turns.noteTool(id, tool.name, tool.args);
        break;
      }
      case 'Stop': {
        const missingIdle = canceled && payload.fullyIdle === undefined;
        if (missingIdle && predatesSubmission(launch, at)) return;
        const partial =
          payload.fullyIdle === false ||
          (missingIdle && this.latestBackgroundAt(launch) !== undefined);
        if (canceled && !stale && !predatesSubmission(launch, at))
          launch.turnEnd = latestObservation(launch.turnEnd, at, revision);
        if (partial) {
          const submittedAt = launch.turn?.submittedAt;
          if (stale || (submittedAt !== undefined && at < submittedAt)) return;
          const newerIdle = predates(at, revision, launch.idleAt, launch.idleRevision);
          const awaitingStop = launch.turn?.afterIdle && launch.pendingSubmissionAt === undefined;
          if (newerIdle && (!canceled || !awaitingStop)) return;
          if (!newerIdle) {
            const claim = visible?.claim ?? this.pendingClaim(launch);
            this.recordNonIdleStop(
              launch,
              { at, canceled, revision },
              patch,
              !!claim?.toolConfirmationPending,
            );
          }
          if (!canceled || !launch.turn) {
            this.update(id, patch);
            return;
          }
        } else if (!canceled && payload.fullyIdle !== true) return;
        const cancelsPending = missingIdle && launch.pendingSubmissionAt !== undefined;
        if (stale || (!launch.turn && !cancelsPending)) {
          if (this.current(id) !== launch) return;
          if (!stale && payload.fullyIdle === true) {
            if (
              this.latestBackgroundAt(launch) !== undefined ||
              launch.pendingSubmissionAt !== undefined
            )
              this.finishBackground(launch, at);
            else {
              this.retireDelivery(launch);
              if (!predates(at, revision, launch.idleAt, launch.idleRevision))
                recordIdle(launch, at, revision);
              launch.turnEnd = latestObservation(launch.turnEnd, at, revision);
            }
          }
          if (canceled) return;
          return {
            session: this.store.getSession(id)!,
            turn: undefined,
            takeInstructions,
            lateStop: true,
          };
        }
        if (canceled) {
          resetTurn(id, 'canceled');
          if (partial) {
            launch.turnRevision = ++this.revision;
            launch.activitySinceIdle = false;
            delete launch.turn;
          } else {
            if (payload.fullyIdle === true) this.finishIdle(launch, at);
            else {
              this.advanceTurn(launch);
              launch.activitySinceIdle = true;
              delete launch.pendingSubmissionAt;
              delete launch.turn;
            }
            patch.state = 'idle';
            patch.attention = null;
            patch.done = null;
          }
          this.store.addActivity(
            id,
            payload.terminationReason === 'ERROR' ? 'Gemini stopped with an error' : 'Canceled',
            'info',
            at,
          );
        } else if (launch.pendingSubmissionAt !== undefined)
          this.startTurnWithoutHook(launch, resetTurn, at);
        break;
      }
      default:
        return;
    }
    this.update(id, patch);
    const { turn } = launch;
    return {
      session: this.store.getSession(id)!,
      takeInstructions,
      turn,
      stopStatus: () => this.stopStatus(id, turn, at, revision),
    };
  }

  finish(id: string, turns: TurnReports, at: number) {
    const launch = this.running(id);
    if (!launch?.turn) return;
    const said = turns.turnEnd(id);
    const patch: Partial<SessionRecord> = {
      state: 'idle',
      attention: null,
      done: said?.waitingFor === 'done' ? (launch.turn.done ?? null) : null,
    };
    if (said?.waitingFor === 'answer' && said.question) {
      patch.state = 'needs_you';
      patch.attention = said.question.slice(0, 160);
      patch.attentionKind = 'question';
      this.sessions.geminiMessages.newQuestion(id);
      patch.attentionOptions = this.sessions.supportsGeminiAnswers(id) ? said.options : null;
      this.store.addActivity(id, patch.attention, 'attention', at);
    } else if (said?.waitingFor === 'external' && said.waitingOn) {
      patch.state = 'waiting';
      patch.waitingSince = at;
      patch.attention = said.waitingOn.slice(0, 160);
      patch.attentionKind = null;
    }
    this.finishIdle(launch, at);
    this.update(id, patch);
  }
}
