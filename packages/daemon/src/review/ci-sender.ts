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
import { slugOf, type PullRequestRef } from '../hosts/code-host.ts';
import type { HostRegistry } from '../hosts/registry.ts';
import { overviewChanged, type Notifier } from '../notifier.ts';
import type { Autopilot } from '../projects/autopilot.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import { removeOldCiLogs, saveCiLogs } from './ci-logs.ts';
import { checkKey } from './ci-results.ts';
import {
  sameNews,
  type DueCiResult,
  type PullRequestNews,
  type ReviewService,
} from './review-service.ts';
import {
  awaitingAgent,
  expectsResults,
  hearsOfMerges,
  takesInput,
  withOpenQuestion,
} from './takes-input.ts';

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
const NEWS_PURPOSE = 'news of a pull request';

const newsText: Record<PullRequestNews['event'], string> = {
  merged: 'was merged',
  closed: 'was closed',
  approved: 'was approved',
  'partly approved': 'got an approval, but its review is not complete',
};

const isEnd = (event: PullRequestNews['event']) => event === 'merged' || event === 'closed';

const labelOf = (ref: PullRequestRef) => `${ref.owner}/${ref.repo} #${ref.number}`;
const newsLine = ({ ref, event }: PullRequestNews) =>
  `[sessionhub] ${labelOf(ref)} ${newsText[event]}.`;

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
  autopilot: Autopilot;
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
  /** The keys of the pull requests whose news is on its way to the agent. */
  private readonly telling = new Map<string, string>();

  constructor(options: CiSenderOptions) {
    this.options = options;
    // Older daemons saved only the lines of a group. A fresh poll could replace an approval with the same wording.
    let saved: PullRequestNews[] | undefined;
    options.sessions.geminiMessages.restoreNews(NEWS_PURPOSE, (sessionId, text) => {
      saved ??= options.reviews.pullRequestNews('acknowledge');
      const lines = new Set<string>();
      for (const line of text.split('\n')) {
        if (!line.startsWith('[sessionhub] ')) break;
        lines.add(line.toLowerCase());
      }
      return saved.filter(
        (entry) => entry.sessionId === sessionId && lines.has(newsLine(entry).toLowerCase()),
      );
    });
  }

  /** Starts to watch the changes of the daemon. */
  start(): void {
    this.options.notifier.on('changed', ({ topic }) => {
      if (topic === 'git' || topic === 'sessions' || topic === 'projects') this.schedule();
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
      if (settings.ciResults) {
        reviews.baselineCi();
        for (const entry of reviews.pullRequestNews())
          if (isEnd(entry.event) && store.getSession(entry.sessionId)?.state !== 'waiting')
            reviews.markTold(entry);
      }
    }
    for (const { sessionId, ref } of reviews.takeEndedCi()) this.removeLogs(sessionId, ref, null);
    await this.sendNews();
    if (this.stopped) return;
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
      if (this.stopped) return;
      // The state of a held session is not final yet, so its results stay as they are.
      if (this.held.has(sessionId)) continue;
      const session = store.getSession(sessionId);
      const action =
        session && expectsResults(sessions, session) && !isReviewSession(store, sessionId)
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

  /**
   * Whether the owning agent can hear `entry` now, later, or not at all. An approval waits
   * until the agent waits on outside work. While CI results are off, so does an end.
   */
  private newsDelivery(entry: PullRequestNews): 'send' | 'keep' | 'drop' {
    const { sessionId, event } = entry;
    const { store, sessions, config, autopilot } = this.options;
    const session = store.getSession(sessionId);
    if (!session || !hearsOfMerges(store, sessions, session)) return 'drop';
    if (session.state === 'ended' || session.state === 'archived') return 'drop';
    // The state of a held session is not final yet.
    if (this.stopped || this.held.has(sessionId)) return 'keep';
    if (session.state !== 'waiting' && !(isEnd(event) && config().reviews.ciResults)) return 'keep';
    if (
      !autopilot.canWake(
        session,
        sessions.gemini.ownsSession(sessionId) && !!sessions.geminiMessages.newsGroup(entry),
      )
    )
      return 'keep';
    return ciDelivery(session, 'idle', sessions.queueOpen(sessionId));
  }

  private wakeOptions(sessionId: string, release?: () => void) {
    const { sessions, store, autopilot } = this.options;
    let undo: (() => void) | undefined;
    const projectId = store.projectOfSession(sessionId);
    return {
      ...(projectId && {
        returnOnInboxRejection:
          store.projectAutopilot(projectId).enabled && sessions.queueOpen(sessionId),
        beforeSubmit: (viaInbox?: boolean) => {
          undo = autopilot.reserveWake(sessionId, undefined, viaInbox);
        },
      }),
      onInboxRejected: () => {
        undo?.();
        release?.();
      },
    };
  }

  /** Tells the owning agents that their pull requests merged, closed or got an approval. */
  private async sendNews(): Promise<void> {
    const { store, reviews, sessions } = this.options;
    const due = reviews.pullRequestNews().filter((entry) => {
      const delivery = this.newsDelivery(entry);
      if (delivery === 'drop') reviews.markTold(entry);
      const owner = this.telling.get(entry.key);
      // Adding the PR in another session only wakes the new owner's queue.
      if (owner && owner !== entry.sessionId) sessions.geminiMessages.wake(owner);
      return delivery === 'send' && !owner;
    });
    if (due.length === 0) return;
    await sessions.refreshAgents();
    // Gemini receipts must still match when other PRs refresh in a different order.
    const groups = Map.groupBy(due, (entry) =>
      sessions.gemini.ownsSession(entry.sessionId)
        ? (sessions.geminiMessages.newsGroup(entry) ?? entry.key)
        : entry.sessionId,
    );
    for (const all of groups.values()) {
      const { sessionId } = all[0]!;
      if (!sessions.takesMessage(sessionId, NEWS_PURPOSE)) continue;
      const lines = all.map(newsLine);
      const next =
        'If you waited for this, go on with the work. If you still wait for other work, such as the merge of another pull request, end the turn with end_turn, waiting_for "external", again.';
      const message = () => {
        const shared = all
          .filter(({ key, event }) => isEnd(event) && reviews.parentHas(key))
          .map(({ ref }) => labelOf(ref));
        const report =
          shared.length > 0
            ? `Your parent session also has ${shared.join(', ')} and gets no such message. When your work on it is finished, tell your parent with send_to_session, also if you reported to it before.`
            : null;
        return withOpenQuestion(
          [...lines, next, ...(report ? [report] : [])].join('\n'),
          store.getSession(sessionId)!,
          'news of a pull request',
        );
      };
      const text = message();
      // The message can wait behind other typed text, during which a turn can start, a prompt
      // can open or the review can change. One that does not reach the agent stays due.
      const ready = () => {
        const current = reviews.pullRequestNews();
        return (
          all.every(
            (entry) =>
              this.newsDelivery(entry) === 'send' && current.some((now) => sameNews(now, entry)),
          ) && message() === text
        );
      };
      if (!ready()) continue;
      for (const { key } of all) this.telling.set(key, sessionId);
      sessions
        .deliverToAgent(sessionId, text, {
          label: { from: 'sessionhub', purpose: NEWS_PURPOSE },
          prNews: all,
          ...this.wakeOptions(sessionId),
          ready,
          canSubmit: ready,
          onSubmitted: () => {
            for (const entry of all) this.confirmNews(entry);
          },
        })
        .then((sent) => {
          for (const { key } of all) this.telling.delete(key);
          // Newer news of these pull requests was held back until now.
          if (sent || !ready()) this.schedule();
        })
        .catch((error: Error) => {
          process.stderr.write(`cannot record the news of a pull request: ${error.message}\n`);
        });
    }
  }

  confirmNews(entry: PullRequestNews): void {
    const { reviews, store, notifier } = this.options;
    const current = reviews.currentNews(entry);
    if (!current) return;
    reviews.markTold(current);
    store.addActivity(
      entry.sessionId,
      `Told the agent: #${entry.ref.number} ${newsText[entry.event]}`,
    );
    overviewChanged(notifier, store, entry.sessionId);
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
    const pending = () => {
      const previous = sessions.geminiMessages.pendingCi(session.id);
      return due.find(
        (entry) =>
          entry.key === previous?.key &&
          entry.version === previous.version &&
          entry.record.foundAt === previous.foundAt,
      );
    };
    if (gemini) {
      // Each PR refreshes independently after a restart.
      const replay = pending();
      due = replay ? [replay] : due.slice(0, 1);
    }
    const canWake = () => {
      const current = store.getSession(session.id);
      return !!current && this.options.autopilot.canWake(current, gemini && !!pending());
    };
    if (
      this.held.has(session.id) ||
      !canWake() ||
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
        canWake() &&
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
        ...this.wakeOptions(session.id, release),
        canSubmit: () => !this.stopped && canWake(),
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
      store.setCiResultStatus(key, 'sent', record, {
        sessionId,
        checks: result.failed.map(checkKey),
      });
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
