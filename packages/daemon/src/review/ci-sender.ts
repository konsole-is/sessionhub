import { isReviewSession } from '../review-sessions/is-review-session.ts';
import { ciBlock, ciMessages, type AutoFixItem, type Config } from '@sessionhub/protocol';
import { slugOf, type PullRequestRef } from '../hosts/code-host.ts';
import type { HostRegistry } from '../hosts/registry.ts';
import { overviewChanged, type Notifier } from '../notifier.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import { removeOldCiLogs, saveCiLogs } from './ci-logs.ts';
import type { DueCiResult, ReviewService } from './review-service.ts';

/**
 * What to do now with a CI result `outcome` for `session`: send it, keep it due, or drop it.
 * A failure goes to each session that takes typed input; a pass only to a session that waits
 * on outside work, and it stays due while a turn runs, which can end with such a wait.
 * Nothing is typed while a prompt for a permission or a question waits, because the typed
 * text would answer it.
 */
export function ciDelivery(
  session: SessionRecord,
  outcome: 'passed' | 'failed',
  sendWhen: 'idle' | 'now',
): 'send' | 'keep' | 'drop' {
  const { state, attentionKind } = session;
  if (state === 'ended' || state === 'archived') return 'drop';
  const turnRuns = state === 'working' || state === 'starting' || attentionKind === 'permission';
  if (outcome === 'passed') {
    if (state === 'waiting' || (state === 'needs_you' && attentionKind === 'overdue'))
      return 'send';
    return turnRuns ? 'keep' : 'drop';
  }
  if (state === 'idle' || state === 'waiting') return 'send';
  if (state === 'needs_you')
    return attentionKind === 'review' || attentionKind === 'overdue' ? 'send' : 'keep';
  return state === 'working' && sendWhen === 'now' ? 'send' : 'keep';
}

const labelOf = (ref: PullRequestRef) => `${ref.owner}/${ref.repo} #${ref.number}`;

/** A due result whose block, with its saved logs, waits for a hook of the working agent. */
interface ReadyResult {
  sessionId: string;
  /** The result that the block describes; a rerun on the same commit can change its checks. */
  result: string;
  block: string;
}

/** Whether the turn of `session` runs, so that its agent's hooks still fire. */
const turnRuns = (session: SessionRecord) =>
  session.state === 'working' ||
  session.state === 'starting' ||
  (session.state === 'needs_you' && session.attentionKind === 'permission');

export interface CiSenderOptions {
  store: Store;
  reviews: ReviewService;
  sessions: SessionService;
  notifier: Notifier;
  config: () => Config;
  /** The code hosts that give the logs of failed checks. */
  hosts: HostRegistry;
}

/**
 * Types the due CI results into the sessions that own their pull requests, while CI results
 * are on. While the agent of a session works and its hooks can hand it a note, it keeps the
 * results ready for `take` instead. It looks again whenever the Git data or a session changes, so that a new read, the
 * end of an agent's turn and a change of the setting all count. A result found before the
 * setting was turned on is never sent. A session whose agent does not run keeps its results
 * until it runs.
 */
export class CiSender {
  private readonly options: CiSenderOptions;
  private scheduled = false;
  private running = false;
  private again = false;
  private readonly ready = new Map<string, ReadyResult>();
  private readonly held = new Set<string>();

  constructor(options: CiSenderOptions) {
    this.options = options;
  }

  /** Starts to watch the changes of the daemon. */
  start(): void {
    this.options.notifier.on('changed', ({ topic }) => {
      if (topic === 'git' || topic === 'sessions') this.schedule();
    });
    this.schedule();
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      this.run().catch((error: Error) => {
        process.stderr.write(`CI results failed: ${error.message}\n`);
      });
    });
  }

  /**
   * Types nothing into the session `sessionId` until `release`, while the daemon answers a
   * hook that can keep the agent's turn going. The results stay due.
   */
  hold(sessionId: string): void {
    this.held.add(sessionId);
  }

  release(sessionId: string): void {
    this.held.delete(sessionId);
    this.schedule();
  }

  /** Sends what is due now. A call while a run is busy makes that run look once more. */
  async run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.again = false;
        await this.sendDue();
      } while (this.again);
    } finally {
      this.running = false;
    }
  }

  private async sendDue(): Promise<void> {
    const { store, reviews, sessions, config } = this.options;
    const settings = config().reviews;
    if (settings.ciResults !== (store.value('ciResults') === 'on')) {
      store.setValue('ciResults', settings.ciResults ? 'on' : null);
      if (settings.ciResults) reviews.baselineCi();
    }
    for (const { sessionId, ref } of reviews.takeEndedCi()) this.removeLogs(sessionId, ref, null);
    if (!settings.ciResults) {
      for (const record of store.dueCiResults()) store.setCiResultStatus(record.key, 'dropped');
      return;
    }
    const due = reviews.ciDue();
    for (const [key, ready] of this.ready)
      if (!due.some((entry) => entry.key === key && this.matches(ready, entry)))
        this.ready.delete(key);
    if (due.length === 0) return;
    await sessions.refreshAgents();
    for (const [sessionId, results] of Map.groupBy(due, (entry) => entry.sessionId)) {
      // The state of a held session is not final yet, so its results stay as they are.
      if (this.held.has(sessionId)) continue;
      const session = store.getSession(sessionId);
      const send: DueCiResult[] = [];
      const prepare: DueCiResult[] = [];
      // While the turn runs, the hooks hand the result over, and nothing is typed.
      const viaHook = !!session && this.viaHook(session);
      for (const entry of results) {
        // A newer result makes the logs of older commits useless, whether it is sent or not.
        this.removeLogs(sessionId, entry.ref, entry.result.commit);
        const action =
          session && !isReviewSession(store, sessionId)
            ? ciDelivery(session, entry.result.outcome, settings.sendWhen)
            : 'drop';
        if (action === 'drop' || (action === 'send' && !sessions.tracksTurns(sessionId)))
          store.setCiResultStatus(entry.key, 'dropped', entry.record);
        else if (viaHook) prepare.push(entry);
        else if (action === 'send' && !session!.outside && sessions.agentRunning(sessionId))
          send.push(entry);
      }
      for (const entry of prepare) this.keepReady(entry, await this.blockOf(session!, entry));
      const now = prepare.length > 0 ? store.getSession(sessionId) : session;
      if (!now || now.state === 'archived')
        for (const { key, ref } of prepare) {
          this.ready.delete(key);
          this.removeLogs(sessionId, ref, null);
        }
      if (send.length > 0) await this.send(session!, send, settings);
    }
  }

  /**
   * Takes the results that are ready for a hook of the working agent of `sessionId`, marks
   * them sent, and gives their message, or null when none is ready. A failure goes at any hook.
   * A pass goes only at the end of a turn that waits on outside work (`endedWithWait`),
   * because the agent can still push again in the same turn.
   */
  take(sessionId: string, at: 'tool' | 'stop', endedWithWait: boolean): string | null {
    const { store, reviews, notifier, config } = this.options;
    const settings = config().reviews;
    // A late hook of an agent that stopped must not take what it never reads.
    if (!settings.ciResults || !this.options.sessions.agentRunning(sessionId)) return null;
    const taken = reviews.ciDue().filter((entry) => {
      const ready = this.ready.get(entry.key);
      return (
        entry.sessionId === sessionId &&
        !!ready &&
        this.matches(ready, entry) &&
        (entry.result.outcome === 'failed' || (at === 'stop' && endedWithWait))
      );
    });
    if (taken.length === 0) return null;
    const items: AutoFixItem[] = taken.map(({ key, ref }) => ({
      label: labelOf(ref),
      blocks: [this.ready.get(key)!.block],
    }));
    for (const { key, record } of taken) {
      store.setCiResultStatus(key, 'sent', record);
      this.ready.delete(key);
    }
    this.noteSent(sessionId, taken);
    overviewChanged(notifier, store, sessionId);
    return ciMessages(items, settings.ciInstructions).join('\n\n');
  }

  private matches(ready: ReadyResult, entry: DueCiResult): boolean {
    return ready.sessionId === entry.sessionId && ready.result === JSON.stringify(entry.result);
  }

  private keepReady(entry: DueCiResult, block: string): void {
    this.ready.set(entry.key, {
      sessionId: entry.sessionId,
      result: JSON.stringify(entry.result),
      block,
    });
  }

  /** Whether the hooks of the working agent of `session` take its results, so none is typed. */
  private viaHook(session: SessionRecord): boolean {
    const { sessions } = this.options;
    return (
      turnRuns(session) &&
      !session.outside &&
      sessions.hookNotes(session.id) &&
      sessions.agentRunning(session.id)
    );
  }

  /** The message block of `entry`, with the logs of its failed checks saved in the session folder. */
  private async blockOf(session: SessionRecord, entry: DueCiResult): Promise<string> {
    const ready = this.ready.get(entry.key);
    if (ready && this.matches(ready, entry)) return ready.block;
    const { ref, result } = entry;
    const host = this.options.hosts.get(ref.host);
    const logs = await saveCiLogs(
      session.cwd,
      slugOf(ref),
      ref.number,
      result.commit,
      result.failed,
      (id) => (host ? host.checkLog(slugOf(ref), id) : Promise.reject(new Error('no code host'))),
    );
    return ciBlock(labelOf(ref), result.commit, { ...result, logs });
  }

  /**
   * Saves the logs of the failures of `results`, then types those that the session still
   * takes after the downloads into it. The others stay due.
   */
  private async send(
    session: SessionRecord,
    results: DueCiResult[],
    settings: Config['reviews'],
  ): Promise<void> {
    const { store, sessions, notifier } = this.options;
    const blocks = new Map<string, string>();
    for (const entry of results) blocks.set(entry.key, await this.blockOf(session, entry));
    // During a slow download, the session, the due results and the setting can all change.
    await sessions.refreshAgents();
    const now = store.getSession(session.id);
    if (!now || now.state === 'archived') {
      for (const { ref } of results) this.removeLogs(session.id, ref, null);
      return;
    }
    if (!this.options.config().reviews.ciResults || !sessions.agentRunning(session.id)) return;
    const current = new Map(this.options.reviews.ciDue().map((entry) => [entry.key, entry]));
    const sent = results.filter((entry) => {
      const still = current.get(entry.key);
      return (
        still?.sessionId === session.id &&
        still.record.commit === entry.record.commit &&
        still.record.outcome === entry.record.outcome &&
        JSON.stringify(still.result) === JSON.stringify(entry.result) &&
        ciDelivery(now, entry.result.outcome, settings.sendWhen) === 'send'
      );
    });
    if (sent.length === 0 || this.held.has(session.id)) return;
    // A turn that started during the downloads takes the results through its hooks.
    if (this.viaHook(now)) {
      for (const entry of sent) this.keepReady(entry, blocks.get(entry.key)!);
      return;
    }
    const items: AutoFixItem[] = sent.map(({ key, ref }) => ({
      label: labelOf(ref),
      blocks: [blocks.get(key)!],
    }));
    // Recorded before the typing, so that a crash in between sends nothing twice.
    for (const { key, record } of sent) store.setCiResultStatus(key, 'sent', record);
    for (const { key } of sent) this.ready.delete(key);
    for (const text of ciMessages(items, settings.ciInstructions))
      sessions.sendToAgent(session.id, text);
    this.noteSent(session.id, sent);
    overviewChanged(notifier, store, session.id);
  }

  /** Writes one line for each result told to the agent to the activity log of the session. */
  private noteSent(sessionId: string, sent: DueCiResult[]): void {
    for (const { ref, result } of sent) {
      const count = result.failed.length;
      this.options.store.addActivity(
        sessionId,
        result.outcome === 'failed'
          ? `Told the agent: ${count} ${count === 1 ? 'check' : 'checks'} failed on #${ref.number}`
          : `Told the agent: checks passed on #${ref.number}`,
      );
    }
  }

  /** Removes the saved logs of the pull request `ref` in the folder of the session, but those of `keep`. */
  private removeLogs(sessionId: string, ref: PullRequestRef, keep: string | null): void {
    const folder = this.options.store.getSession(sessionId)?.cwd;
    if (!folder) return;
    try {
      removeOldCiLogs(folder, slugOf(ref), ref.number, keep);
    } catch (error) {
      process.stderr.write(`cannot delete old CI logs in ${folder}: ${(error as Error).message}\n`);
    }
  }
}
