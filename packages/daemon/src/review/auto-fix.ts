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
 * Sends new review feedback to the owning session while auto-fix is on. It looks again
 * whenever the Git data or a session changes, so that a new read, the end of an agent's
 * turn and a change of the setting all count. The owner's reply on the code host to a question
 * of the session goes to the session too. An entry that waited when auto-fix was turned
 * on is never sent. A session whose agent does not run keeps its entries until it runs.
 */
export class AutoFix {
  private readonly options: AutoFixOptions;
  private scheduled = false;
  private readonly sending = new Set<string>();
  private running = false;
  private again = false;

  constructor(options: AutoFixOptions) {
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
        process.stderr.write(`auto-fix failed: ${error.message}\n`);
      });
    });
  }

  /** Sends what is due now. A call while a run is busy makes that run look once more. */
  async run(): Promise<void> {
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
    const due = reviews.autoFixDue();
    for (const [sessionId, groups] of due) {
      const session = store.getSession(sessionId);
      if (this.sending.has(sessionId)) continue;
      if (!pending.has(sessionId) || !session || !takesAutoFix(store, sessions, sessionId))
        continue;
      if (
        awaitingAgent(session, awaitsFirstHook(sessions, session)) ||
        !takesInput(session, settings.sendWhen)
      )
        continue;
      if (!sessions.takesMessage(sessionId, AUTO_FIX_PURPOSE)) continue;
      const items = reviews.gitView(sessionId).items;
      const gemini = sessions.gemini.ownsSession(sessionId);
      const withItems = groups.flatMap(({ key, entries }) => {
        if (gemini && !reviews.hasReadItem(key)) return [];
        const item = items.find((other) => other.key === key);
        return item ? [{ item, entries }] : [];
      });
      if (!withItems.length) continue;
      this.sending.add(sessionId);
      const answers = withItems.some(({ entries }) => entries.some((entry) => entry.answer));
      const instructions = withOpenQuestion(settings.instructions, session, answers);
      const delivery = threads.sendAutoFix(sessionId, withItems, instructions, () => {
        const latest = store.getSession(sessionId);
        const { autoFix, sendWhen, instructions: current } = config().reviews;
        if (!autoFix || !latest || !takesInput(latest, sendWhen)) return false;
        if (withOpenQuestion(current, latest, answers) !== instructions) return false;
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
