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
    sessions.agentRunning(sessionId) &&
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
 * Entries that had to wait for the agent are read from the code host again before they are
 * sent, because the agent can resolve them while it works.
 */
export class AutoFix {
  private readonly options: AutoFixOptions;
  private scheduled = false;
  private running = false;
  private again = false;
  /** The sessions with entries that could not be sent when they were due. */
  private readonly waited = new Set<string>();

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

  /** Whether auto-fix can type a message to the agent of the session `sessionId` now. */
  private takesEntries(sessionId: string): boolean {
    const { store, sessions, config } = this.options;
    const session = store.getSession(sessionId);
    return (
      !!session &&
      takesAutoFix(store, sessions, sessionId) &&
      !awaitingAgent(session, awaitsFirstHook(sessions, session)) &&
      takesInput(session, config().reviews.sendWhen) &&
      sessions.takesMessage(sessionId, AUTO_FIX_PURPOSE)
    );
  }

  private async sendDue(): Promise<void> {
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
    if (reviews.autoFixDue().size === 0) return;
    await sessions.refreshAgents();
    const again = [...reviews.autoFixDue().keys()].filter(
      (id) => this.waited.has(id) && this.takesEntries(id),
    );
    if (again.length > 0) {
      for (const id of again) this.waited.delete(id);
      await Promise.all(again.map((id) => reviews.pollAfterCurrent(id)));
      await sessions.refreshAgents();
    }
    for (const [sessionId, groups] of reviews.autoFixDue()) {
      const session = store.getSession(sessionId);
      if (!session || this.waited.has(sessionId) || !this.takesEntries(sessionId)) {
        this.waited.add(sessionId);
        continue;
      }
      const items = reviews.gitView(sessionId).items;
      const withItems = groups.flatMap(({ key, entries }) => {
        const item = items.find((other) => other.key === key);
        return item ? [{ item, entries }] : [];
      });
      try {
        const sent = threads.sendAutoFix(
          sessionId,
          withItems,
          withOpenQuestion(
            settings.instructions,
            session,
            groups.some(({ entries }) => entries.some((entry) => entry.answer)),
          ),
        );
        for (const key of sent.keys()) reviews.touch(key);
      } catch (error) {
        process.stderr.write(
          `auto-fix could not send to ${sessionId}: ${(error as Error).message}\n`,
        );
      }
    }
  }
}
