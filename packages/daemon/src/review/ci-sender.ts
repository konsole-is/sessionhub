import { fitsGeminiMessage } from '../agents/gemini-queue.ts';
import { isReviewSession } from '../review-sessions/is-review-session.ts';
import {
  AUTO_FIX_MESSAGE_LIMIT,
  ciBlock,
  ciMessages,
  splitBlocks,
  type AutoFixItem,
  type Config,
} from '@sessionhub/protocol';
import { itemKey, slugOf, type PullRequestRef } from '../hosts/code-host.ts';
import type { HostRegistry } from '../hosts/registry.ts';
import { overviewChanged, type Notifier } from '../notifier.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import { removeOldCiLogs, saveCiLogs } from './ci-logs.ts';
import type { DueCiResult, EndedPullRequest, ReviewService } from './review-service.ts';
import { awaitingAgent, expectsTurnHooks, takesInput, withOpenQuestion } from './takes-input.ts';

/**
 * Whether the agent can take a PR update now, later, or no longer at all. `queueOpen` is
 * SessionService.queueOpen for the session.
 */
export function ciDelivery(
  session: SessionRecord,
  sendWhen: 'idle' | 'now',
  queueOpen = false,
): 'send' | 'keep' | 'drop' {
  if (session.state === 'ended' || session.state === 'archived') return 'drop';
  if (awaitingAgent(session, !queueOpen)) return 'keep';
  return takesInput(session, sendWhen) ? 'send' : 'keep';
}

const resultId = ({ key, version, record }: DueCiResult) => ({
  key,
  version,
  foundAt: record.foundAt,
});
const CI_PURPOSE = 'CI results';
const ENDED_PURPOSE = 'the end of a pull request';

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
  private stopped = false;
  private running = false;
  private again = false;
  private readonly ready = new Map<string, ReadyResult>();
  private readonly held = new Set<string>();
  private readonly sending = new Set<string>();
  private readonly queued = new Set<string>();
  /** The merged and closed pull requests that their sessions were not told about yet. */
  private ended: EndedPullRequest[] = [];
  /** Those of `ended` whose message is on its way. */
  private readonly telling = new Set<EndedPullRequest>();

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

  stop(): void {
    this.stopped = true;
  }

  private schedule(): void {
    if (this.stopped || this.scheduled) return;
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
    if (this.stopped) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.again = false;
        await this.sendDue();
      } while (this.again && !this.stopped);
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
    for (const ended of reviews.takeEndedCi()) {
      this.removeLogs(ended.sessionId, ended.ref, null);
      if (ended.seenOpen) this.ended.push(ended);
    }
    if (!settings.ciResults) {
      this.ended = [];
      for (const record of store.dueCiResults()) store.setCiResultStatus(record.key, 'dropped');
      return;
    }
    if (this.ended.length > 0) await this.sendEnded();
    if (this.stopped) return;
    const due = reviews.ciDue();
    for (const [key, ready] of this.ready)
      if (!due.some((entry) => entry.key === key && this.matches(ready, entry)))
        this.ready.delete(key);
    if (due.length === 0) return;
    await sessions.refreshAgents();
    for (const [sessionId, results] of Map.groupBy(due, (entry) => entry.sessionId)) {
      if (this.stopped) return;
      // The state of a held session is not final yet, so its results stay as they are.
      if (this.held.has(sessionId)) continue;
      const session = store.getSession(sessionId);
      const action =
        session && this.expectsResults(session) && !isReviewSession(store, sessionId)
          ? ciDelivery(session, settings.sendWhen, sessions.queueOpen(sessionId))
          : 'drop';
      const send: DueCiResult[] = [];
      const prepare: DueCiResult[] = [];
      // While the turn runs, the hooks hand the result over, and nothing is typed.
      const viaHook = !!session && this.viaHook(session);
      for (const entry of results) {
        // A newer result makes the logs of older commits useless, whether it is sent or not.
        this.removeLogs(sessionId, entry.ref, entry.result.commit);
        if (action === 'drop') store.setCiResultStatus(entry.key, 'dropped', entry.record);
        else if (viaHook) prepare.push(entry);
        else if (action === 'send' && !session!.outside && sessions.agentRunning(sessionId))
          send.push(entry);
      }
      for (const entry of prepare) this.keepReady(entry, await this.blockOf(session!, entry));
      if (this.stopped) return;
      const now = prepare.length > 0 ? store.getSession(sessionId) : session;
      if (!now || now.state === 'archived')
        for (const { key, ref } of prepare) {
          this.ready.delete(key);
          this.removeLogs(sessionId, ref, null);
        }
      if (send.length > 0) await this.send(session!, send, settings);
    }
  }

  /** Tells the owning agent when its pull request merges or closes. */
  private async sendEnded(): Promise<void> {
    const { store, sessions, notifier, reviews } = this.options;
    await sessions.refreshAgents();
    this.ended = reviews.currentEndNotices(this.ended);
    const available = (entry: EndedPullRequest) => reviews.hasReadItem(itemKey(entry.ref));
    const deliveryOf = (sessionId: string) => {
      if (this.stopped) return 'drop';
      const session = store.getSession(sessionId);
      if (!session || session.outside || isReviewSession(store, sessionId)) return 'drop';
      if (!this.expectsResults(session)) return 'drop';
      // The state of a held session is not final yet.
      if (this.held.has(sessionId)) return 'keep';
      return ciDelivery(session, 'idle', sessions.queueOpen(sessionId));
    };
    for (const [sessionId, all] of Map.groupBy(
      this.ended.filter((entry) => !this.telling.has(entry) && available(entry)),
      (entry) => entry.sessionId,
    )) {
      const delivery = deliveryOf(sessionId);
      if (delivery === 'drop') this.ended = this.ended.filter((entry) => !all.includes(entry));
      if (delivery !== 'send' || !sessions.takesMessage(sessionId, ENDED_PURPOSE)) continue;
      const lines = all.map(({ ref, state }) => `[sessionhub] ${labelOf(ref)} was ${state}.`);
      const next = 'If you waited for this, go on with the work. It needs no answer.';
      const message = () =>
        withOpenQuestion([...lines, next].join('\n'), store.getSession(sessionId)!);
      const text = message();
      // The message can wait behind other typed text, during which a turn can start or a prompt
      // can open. One that does not reach the agent stays due.
      const ready = () =>
        all.every((entry) => this.ended.includes(entry) && available(entry)) &&
        reviews.currentEndNotices(all).length === all.length &&
        deliveryOf(sessionId) === 'send' &&
        message() === text;
      for (const entry of all) this.telling.add(entry);
      sessions
        .deliverToAgent(sessionId, text, {
          label: { from: 'sessionhub', purpose: ENDED_PURPOSE },
          expireOnRestart: true,
          ready,
        })
        .then((sent) => {
          for (const entry of all) this.telling.delete(entry);
          if (this.stopped) return;
          if (!sent) {
            if (!ready()) this.schedule();
            return;
          }
          this.ended = this.ended.filter((entry) => !all.includes(entry));
          for (const { ref, state } of all)
            store.addActivity(sessionId, `Told the agent: #${ref.number} was ${state}`);
          overviewChanged(notifier, store, sessionId);
        })
        .catch((error: Error) => {
          process.stderr.write(`cannot record an ended pull request: ${error.message}\n`);
        });
    }
  }

  /** Gives the next tool or stop hook the ready results and marks them sent. */
  take(sessionId: string): string | null {
    const { store, reviews, config } = this.options;
    const settings = config().reviews;
    // A late hook of an agent that stopped must not take what it never reads.
    if (!settings.ciResults || !this.options.sessions.agentRunning(sessionId)) return null;
    const taken = reviews.ciDue().filter((entry) => {
      const ready = this.ready.get(entry.key);
      return (
        entry.sessionId === sessionId &&
        !this.sending.has(entry.key) &&
        !!ready &&
        this.matches(ready, entry)
      );
    });
    if (taken.length === 0) return null;
    const items: AutoFixItem[] = taken.map(({ key, ref }) => ({
      label: labelOf(ref),
      blocks: [this.ready.get(key)!.block],
    }));
    this.markSent(sessionId, taken);
    const session = store.getSession(sessionId)!;
    return ciMessages(items, withOpenQuestion(settings.ciInstructions, session)).join('\n\n');
  }

  private matches(ready: ReadyResult, entry: DueCiResult): boolean {
    return ready.sessionId === entry.sessionId && ready.result === entry.version;
  }

  private keepReady(entry: DueCiResult, block: string): void {
    this.ready.set(entry.key, {
      sessionId: entry.sessionId,
      result: entry.version,
      block,
    });
  }

  private expectsResults(session: SessionRecord) {
    const { sessions } = this.options;
    return (
      expectsTurnHooks(sessions, session) ||
      sessions.gemini.ownsSession(session.id) ||
      (session.agent === 'gemini' && session.needsReopen)
    );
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
    const { store, sessions } = this.options;
    if (this.queued.has(session.id) || !sessions.takesMessage(session.id, CI_PURPOSE)) return;
    const blocks = new Map<string, string>();
    for (const entry of results) blocks.set(entry.key, await this.blockOf(session, entry));
    await sessions.refreshAgents();
    if (this.stopped) return;
    const now = store.getSession(session.id);
    if (!now || now.state === 'archived') {
      for (const { ref } of results) this.removeLogs(session.id, ref, null);
      return;
    }
    let due = this.stillDue(results);
    if (due.length === 0 || !this.options.config().reviews.ciResults) return;
    for (const entry of due) this.keepReady(entry, blocks.get(entry.key)!);
    const gemini = sessions.gemini.ownsSession(session.id);
    if (gemini) {
      // Each PR refreshes independently after a restart.
      const previous = sessions.geminiMessages.pendingCi(session.id);
      const replay = due.find(
        (entry) =>
          entry.key === previous?.key &&
          entry.version === previous.version &&
          entry.record.foundAt === previous.foundAt,
      );
      due = replay ? [replay] : due.slice(0, 1);
    }
    if (
      this.held.has(session.id) ||
      ciDelivery(now, settings.sendWhen, sessions.queueOpen(session.id)) !== 'send' ||
      !sessions.agentRunning(session.id) ||
      this.viaHook(now) ||
      !sessions.takesMessage(session.id, CI_PURPOSE)
    )
      return;
    const items: AutoFixItem[] = due.map(({ key, ref }) => ({
      label: labelOf(ref),
      blocks: [blocks.get(key)!],
    }));
    const first = splitBlocks(items, AUTO_FIX_MESSAGE_LIMIT)[0]!;
    const batch = due.slice(0, first.length);
    const instructions = withOpenQuestion(settings.ciInstructions, now);
    const [text] = ciMessages(first, instructions);
    const label = { from: 'sessionhub', purpose: CI_PURPOSE } as const;
    if (gemini && !fitsGeminiMessage(text!, label)) {
      const entry = batch[0]!;
      this.ready.delete(entry.key);
      this.options.reviews.ciTooLong(entry);
      this.again = true;
      return;
    }
    // A draft or a failed inbox can delay typing until after a new turn or push.
    const currentBatch = () => {
      if (this.stopped) return false;
      const latest = store.getSession(session.id);
      const config = this.options.config().reviews;
      return (
        !!latest &&
        config.ciResults &&
        !this.held.has(session.id) &&
        ciDelivery(latest, config.sendWhen, sessions.queueOpen(session.id)) === 'send' &&
        !this.viaHook(latest) &&
        withOpenQuestion(config.ciInstructions, latest) === instructions &&
        this.stillDue(batch).length === batch.length
      );
    };
    const release = () => {
      for (const entry of batch) this.sending.delete(entry.key);
    };
    this.queued.add(session.id);
    void sessions
      .deliverToAgent(session.id, text!, {
        label,
        ciResult: resultId(batch[0]!),
        ready: () => {
          if (!currentBatch()) return false;
          for (const entry of batch) this.sending.add(entry.key);
          return true;
        },
        onInboxRejected: release,
        canSubmit: () => !this.stopped,
        onSubmitted: () => this.markSent(session.id, this.stillDue(batch, 'acknowledge')),
      })
      .then((delivered) => {
        release();
        this.queued.delete(session.id);
        if (this.stopped) return;
        if (delivered || !currentBatch()) this.schedule();
      })
      .catch((error: Error) => {
        process.stderr.write(`cannot record CI results: ${error.message}\n`);
      });
  }

  private stillDue(results: DueCiResult[], phase: 'send' | 'acknowledge' = 'send'): DueCiResult[] {
    const current = new Map(this.options.reviews.ciDue(phase).map((entry) => [entry.key, entry]));
    return results.filter((entry) => {
      const latest = current.get(entry.key);
      return (
        latest?.sessionId === entry.sessionId &&
        latest.record.foundAt === entry.record.foundAt &&
        latest.version === entry.version
      );
    });
  }

  private markSent(sessionId: string, sent: DueCiResult[]): void {
    const { store, notifier } = this.options;
    for (const { key, record, ref, result } of sent) {
      store.setCiResultStatus(key, 'sent', record);
      this.ready.delete(key);
      const count = result.failed.length;
      store.addActivity(
        sessionId,
        result.outcome === 'failed'
          ? `Told the agent: ${count} ${count === 1 ? 'check' : 'checks'} failed on #${ref.number}`
          : `Told the agent: checks passed on #${ref.number}`,
      );
    }
    overviewChanged(notifier, store, sessionId);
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
