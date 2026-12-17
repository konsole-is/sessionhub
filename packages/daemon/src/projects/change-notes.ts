import type { Notifier } from '../notifier.ts';
import { ciDelivery } from '../review/ci-sender.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import type { ProjectService } from './project-service.ts';

/**
 * What to do now with a due change note for `session`: type it, keep it, or drop it. It
 * follows the rule for a failed CI run: nothing is typed while a turn runs, or while a
 * question or a permission prompt waits, because the typed text would answer the prompt.
 */
export function noteDelivery(session: SessionRecord): 'send' | 'keep' | 'drop' {
  return ciDelivery(session, 'failed', 'idle');
}

export interface ChangeNotesOptions {
  store: Store;
  projects: ProjectService;
  sessions: SessionService;
  notifier: Notifier;
}

/**
 * Types the change note into a project session whose agent reports its turns, once the
 * session is free for typed input. It looks again when a project or a session changes, and
 * when the minute between two notes of a session ends. A note that it does not type waits
 * for the hook after the next tool call, or for the answer of the next sessionhub tool.
 */
export class ChangeNotes {
  private readonly options: ChangeNotesOptions;
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly held = new Set<string>();
  private scheduled = false;
  private running = false;
  private again = false;
  private readonly onChanged = ({ topic }: { topic: string }) => {
    if (topic === 'projects' || topic === 'sessions') this.schedule();
  };

  constructor(options: ChangeNotesOptions) {
    this.options = options;
  }

  start(): void {
    this.options.notifier.on('changed', this.onChanged);
    this.schedule();
  }

  stop(): void {
    this.options.notifier.off('changed', this.onChanged);
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  /**
   * Types nothing into the session `sessionId` until `release`, while the daemon answers a
   * hook that can keep the agent's turn going.
   */
  hold(sessionId: string): void {
    this.held.add(sessionId);
  }

  release(sessionId: string): void {
    this.held.delete(sessionId);
    this.schedule();
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      this.run().catch((error: Error) => {
        process.stderr.write(`project change notes failed: ${error.message}\n`);
      });
    });
  }

  /** Types each note that is due now. A call while a run is busy makes that run look once more. */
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
    const { store, projects, sessions } = this.options;
    const due = projects.changedSessions().filter((sessionId) => {
      const session = store.getSession(sessionId);
      return (
        !!session &&
        !session.outside &&
        !this.held.has(sessionId) &&
        sessions.tracksTurns(sessionId) &&
        noteDelivery(session) === 'send'
      );
    });
    if (due.length === 0) return;
    await sessions.refreshAgents();
    for (const sessionId of due) {
      // The session can change while the agents are read.
      const session = store.getSession(sessionId);
      if (!session || this.held.has(sessionId) || noteDelivery(session) !== 'send') continue;
      if (!sessions.agentRunning(sessionId)) continue;
      const now = Date.now();
      const dueAt = projects.noteDueAt(sessionId);
      if (now < dueAt) {
        this.wake(sessionId, dueAt - now);
        continue;
      }
      const note = projects.takeNote(sessionId, now);
      if (note !== null) sessions.sendToAgent(sessionId, note);
    }
  }

  /** Looks again for the session after `delayMs`, so that a kept note goes out with no event. */
  private wake(sessionId: string, delayMs: number): void {
    if (this.timers.has(sessionId)) return;
    const timer = setTimeout(() => {
      this.timers.delete(sessionId);
      this.schedule();
    }, delayMs);
    timer.unref();
    this.timers.set(sessionId, timer);
  }
}
