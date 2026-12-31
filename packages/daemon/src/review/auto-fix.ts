import type { Config } from '@sessionhub/protocol';
import type { Notifier } from '../notifier.ts';
import { isReviewSession } from '../review-sessions/is-review-session.ts';
import type { SessionService } from '../sessions/session-service.ts';
import { AUTO_FIX_PURPOSE, type ThreadService } from '../sessions/thread-service.ts';
import type { Store } from '../store/store.ts';
import type { ReviewService } from './review-service.ts';
import { awaitingAgent, awaitsFirstHook, takesInput, withOpenQuestion } from './takes-input.ts';

/**
 * Whether auto-fix can reach the agent of the session `sessionId`, now or when its turn ends,
 * so that new review feedback is for the agent and not for the owner.
 */
export function takesAutoFix(store: Store, sessions: SessionService, sessionId: string): boolean {
  const session = store.getSession(sessionId);
  return (
    !!session &&
    !session.outside &&
    sessions.canAutoFix(sessionId) &&
    !isReviewSession(store, sessionId)
  );
}

export interface AutoFixOptions {
  store: Store;
  reviews: ReviewService;
  threads: ThreadService;
  sessions: SessionService;
  notifier: Notifier;
  config: () => Config;
}

/**
 * Sends new review feedback to the owning session while auto-fix is on. It looks again whenever
 * the Git data or a session changes, so that a new read, the end of an agent's turn and a change
 * of the setting all count. The owner's reply on the code host to a question of the session goes
 * to the session too, and so does the owner's review of their own pull request. An entry that
 * waited when auto-fix was turned on is never sent. A session whose agent does not run keeps its
 * entries until it runs. An entry from a read that started before the agent was free is read from
 * the code host again before it is sent, because the agent can resolve it while it works.
 */
export class AutoFix {
  private readonly options: AutoFixOptions;
  private started = false;
  private scheduled = false;
  private readonly sending = new Set<string>();
  private running = false;
  private again = false;
  /** The sessions that could not take a message when auto-fix last looked. */
  private readonly busy = new Set<string>();
  /** When each session could take a message again, until its items are read after that. */
  private readonly freeAt = new Map<string, number>();

  constructor(options: AutoFixOptions) {
    this.options = options;
  }

  /** Starts to watch the changes of the daemon. */
  start(): void {
    this.started = true;
    this.options.notifier.on('changed', ({ topic }) => {
      if (topic === 'git' || topic === 'sessions' || topic === 'projects') this.wake();
    });
    this.wake();
  }

  wake(): void {
    if (!this.started || this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      this.run().catch((error: Error) => {
        process.stderr.write(`auto-fix failed: ${error.message}\n`);
      });
    });
  }

  /** Sends what is due now. A call while a run is busy makes that run look once more. */
  async run(): Promise<void> {
    this.noteFree();
    if (this.running) {
      this.again = true;
      return;
    }
    const deliveries: Promise<void>[] = [];
    this.running = true;
    try {
      do {
        this.again = false;
        await this.sendDue(deliveries);
      } while (this.again);
    } finally {
      this.running = false;
    }
    await Promise.all(deliveries);
  }

  private noteFree(): void {
    const { store, config } = this.options;
    const { sendWhen } = config().reviews;
    for (const session of store.listSessions())
      if (!takesInput(session, sendWhen)) this.busy.add(session.id);
      else if (this.busy.delete(session.id)) this.freeAt.set(session.id, Date.now());
  }

  /** Whether an entry of `groups` can be from before the session `sessionId` was free. */
  private isOld(sessionId: string, groups: Array<{ key: string }>): boolean {
    const at = this.freeAt.get(sessionId);
    return at !== undefined && groups.some(({ key }) => !this.options.reviews.readAfter(key, at));
  }

  /** Whether auto-fix can type a message to the agent of the session `sessionId` now. */
  private takesEntries(sessionId: string): boolean {
    const { store, sessions, config } = this.options;
    const session = store.getSession(sessionId);
    return (
      !!session &&
      takesAutoFix(store, sessions, sessionId) &&
      !awaitingAgent(session, awaitsFirstHook(sessions, session)) &&
      takesInput(session, config().reviews.sendWhen) &&
      sessions.projectWakes?.().canWake(session) !== false &&
      sessions.takesMessage(sessionId, AUTO_FIX_PURPOSE)
    );
  }

  private async sendDue(deliveries: Promise<void>[]): Promise<void> {
    const { store, reviews, threads, sessions, config } = this.options;
    const settings = config().reviews;
    const recorded = store.value('autoFix') === 'on';
    if (settings.autoFix !== recorded) {
      // Before the first read of a host nothing is known to wait, so the turn-on waits for it.
      if (settings.autoFix && !reviews.readOnce()) return;
      store.setValue('autoFix', settings.autoFix ? 'on' : null);
      if (settings.autoFix) reviews.skipWaiting();
    }
    if (!settings.autoFix) return;
    const pending = reviews.autoFixDue();
    if (pending.size === 0) return;
    await sessions.refreshAutoFixTargets(pending.keys());
    this.noteFree();
    const old = [...reviews.autoFixDue()].filter(
      ([id, groups]) => this.isOld(id, groups) && this.takesEntries(id),
    );
    if (old.length > 0) {
      // Forgotten before the read, so that a read that fails does not hold the entries back.
      for (const [id] of old) this.freeAt.delete(id);
      await Promise.all(old.map(([id]) => reviews.pollAfterCurrent(id)));
      await sessions.refreshAutoFixTargets(pending.keys());
      this.noteFree();
    }
    for (const [sessionId, groups] of reviews.autoFixDue()) {
      const session = store.getSession(sessionId);
      if (this.sending.has(sessionId) || !pending.has(sessionId)) continue;
      if (!session || !this.takesEntries(sessionId)) {
        this.busy.add(sessionId);
        continue;
      }
      // The session worked during the reads above, so `run` looks once more.
      if (this.isOld(sessionId, groups)) continue;
      const items = reviews.gitView(sessionId).items;
      const gemini = sessions.gemini.ownsSession(sessionId);
      const withItems = groups.flatMap(({ key, entries }) => {
        if (gemini && !reviews.hasReadItem(key)) return [];
        const item = items.find((other) => other.key === key);
        return item ? [{ item, entries }] : [];
      });
      if (!withItems.length) continue;
      this.sending.add(sessionId);
      const settles = withItems.some(({ entries }) => entries.some((entry) => entry.answer))
        ? 'an answer of the owner'
        : null;
      const instructions = withOpenQuestion(settings.instructions, session, settles);
      const delivery = threads.sendAutoFix(sessionId, withItems, instructions, () => {
        const latest = store.getSession(sessionId);
        const { autoFix, sendWhen, instructions: current } = config().reviews;
        if (!autoFix || !latest || !takesInput(latest, sendWhen)) return false;
        if (withOpenQuestion(current, latest, settles) !== instructions) return false;
        const rows = store.hostItems();
        return withItems.every(({ item }) => {
          if (!item.pullRequest) return true;
          const detail = rows.get(item.key)?.detail;
          return (
            !!detail && 'headRefOid' in detail && detail.headRefOid === item.pullRequest.headRefOid
          );
        });
      });
      deliveries.push(
        delivery
          .then((sent) => {
            for (const key of sent.keys()) reviews.touch(key);
          })
          .catch((error: Error) => {
            process.stderr.write(`auto-fix could not send to ${sessionId}: ${error.message}\n`);
          })
          .finally(() => this.sending.delete(sessionId)),
      );
    }
  }
}
