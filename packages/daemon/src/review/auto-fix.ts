import type { Config } from '@sessionhub/protocol';
import type { Notifier } from '../notifier.ts';
import { isReviewSession } from '../review-sessions/is-review-session.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { ThreadService } from '../sessions/thread-service.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import type { ReviewService } from './review-service.ts';

/**
 * Whether typed text reaches the agent of `session` as a message now. It does when the
 * session is idle, waits on outside work, waits for the owner on review feedback, or ran
 * out of its wait: in each of those the agent's prompt is idle. It does while the agent
 * works only when `sendWhen` is 'now'. A prompt for a permission or a question to the
 * owner would take the text as its answer, so it never does.
 */
function takesInput(session: SessionRecord, sendWhen: 'idle' | 'now'): boolean {
  if (session.state === 'idle' || session.state === 'waiting') return true;
  if (session.state === 'needs_you')
    return session.attentionKind === 'review' || session.attentionKind === 'overdue';
  return sendWhen === 'now' && session.state === 'working';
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
 * turn and a change of the setting all count. An entry that waited when auto-fix was turned
 * on is never sent. A session whose agent does not run keeps its entries until it runs.
 */
export class AutoFix {
  private readonly options: AutoFixOptions;
  private scheduled = false;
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
    const due = reviews.autoFixDue();
    if (due.size === 0) return;
    await sessions.refreshAgents();
    for (const [sessionId, groups] of due) {
      const session = store.getSession(sessionId);
      if (!session || session.outside || !sessions.agentRunning(sessionId)) continue;
      if (isReviewSession(store, sessionId)) continue;
      if (!takesInput(session, settings.sendWhen)) continue;
      const items = reviews.gitView(sessionId).items;
      const withItems = groups.flatMap(({ key, entries }) => {
        const item = items.find((other) => other.key === key);
        return item ? [{ item, entries }] : [];
      });
      try {
        const sent = threads.sendAutoFix(sessionId, withItems, settings.instructions);
        for (const key of sent.keys()) reviews.touch(key);
      } catch (error) {
        process.stderr.write(
          `auto-fix could not send to ${sessionId}: ${(error as Error).message}\n`,
        );
      }
    }
  }
}
