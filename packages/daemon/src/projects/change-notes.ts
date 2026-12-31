import type { Notifier } from '../notifier.ts';
import { ciDelivery } from '../review/ci-sender.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import type { ProjectService } from './project-service.ts';

const NOTE_PURPOSE = 'a note that the project changed';

/**
 * What to do now with a due change note for `session`: type it, keep it, or drop it. It
 * follows the rule for CI results, but it also waits while a question to the owner
 * waits: the note is no reason to take the question off the screen of the owner.
 */
export function noteDelivery(
  session: SessionRecord,
  store: Store,
  queueOpen = false,
): 'send' | 'keep' | 'drop' {
  if (session.state === 'needs_you' && session.attentionKind === 'question') return 'keep';
  const delivery = ciDelivery(session, 'idle', queueOpen);
  if (delivery === 'send' && session.projectId && store.projectAutopilot(session.projectId).enabled)
    return 'keep';
  return delivery;
}

export interface ChangeNotesOptions {
  store: Store;
  projects: ProjectService;
  sessions: SessionService;
  notifier: Notifier;
  waitsForDependencies?: (sessionId: string) => boolean;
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
  private readonly sending = new Set<string>();
  private readonly unsubmitted = new Set<() => void>();
  private stopped = false;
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
    this.stopped = false;
    this.options.notifier.on('changed', this.onChanged);
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    this.options.notifier.off('changed', this.onChanged);
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const retry of this.unsubmitted) retry();
    this.unsubmitted.clear();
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
    if (this.stopped || this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      if (this.stopped) return;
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
      } while (this.again && !this.stopped);
    } finally {
      this.running = false;
    }
  }

  private async sendDue(): Promise<void> {
    const { projects, sessions } = this.options;
    const due = projects
      .changedSessions()
      .filter(
        (sessionId) =>
          !this.sending.has(sessionId) &&
          this.mayType(sessionId) &&
          sessions.tracksTurns(sessionId),
      );
    if (due.length === 0) return;
    await sessions.refreshAgents();
    for (const sessionId of due) {
      if (this.stopped) return;
      // The session can change while the agents are read.
      if (!this.mayType(sessionId) || !sessions.agentRunning(sessionId)) continue;
      const now = Date.now();
      const dueAt = projects.noteDueAt(sessionId);
      if (now < dueAt) {
        this.wake(sessionId, dueAt - now);
        continue;
      }
      if (!sessions.takesMessage(sessionId, NOTE_PURPOSE)) continue;
      // The note can wait behind other typed text, during which a turn can start. So it is
      // taken only when it goes out, and a note that does not reach the agent is due again.
      const note = projects.peekNote(sessionId);
      if (!note) continue;
      const projectId = projects.projectOf(sessionId);
      const sameNote = () =>
        projects.projectOf(sessionId) === projectId && projects.peekNote(sessionId) === note;
      let delivery: ReturnType<ProjectService['claimNote']> = null;
      let undo: (() => void) | undefined;
      let pending = false;
      const current = () => !this.stopped && !!delivery?.current();
      const take = () => {
        if (delivery) return current();
        if (!sameNote()) return false;
        delivery = projects.claimNote(sessionId, Date.now());
        if (delivery) this.unsubmitted.add(delivery.retry);
        return current();
      };
      this.sending.add(sessionId);
      void sessions
        .deliverToAgent(sessionId, note, {
          label: { from: 'sessionhub', purpose: NOTE_PURPOSE },
          beforeSubmit: () => {
            undo = sessions.projectWakes?.().reserveWake(sessionId);
          },
          onInboxRejected: () => undo?.(),
          onUnconfirmed: () => {
            pending = true;
          },
          projectNote: () =>
            projectId
              ? { projectId, ...(delivery?.changeId && { changeId: delivery.changeId }) }
              : undefined,
          ready: () => !this.stopped && this.mayType(sessionId) && take(),
          canSubmit: () => {
            if (!delivery || !current() || !this.mayType(sessionId)) return false;
            this.unsubmitted.delete(delivery.retry);
            return true;
          },
        })
        .then((sent) => {
          if ((delivery && (sent || !current())) || !sameNote()) this.schedule();
          if (!delivery) return;
          this.unsubmitted.delete(delivery.retry);
          if (!sent && !pending && !this.stopped) delivery.retry();
        })
        .finally(() => {
          this.sending.delete(sessionId);
        });
    }
  }

  /** Whether typed input can go to the session now. */
  private mayType(sessionId: string): boolean {
    const session = this.options.store.getSession(sessionId);
    return (
      !!session &&
      !session.outside &&
      !(session.state === 'idle' && this.options.sessions.hasPendingPrompt(sessionId, true)) &&
      !this.held.has(sessionId) &&
      !this.options.waitsForDependencies?.(sessionId) &&
      noteDelivery(session, this.options.store, this.options.sessions.queueOpen(sessionId)) ===
        'send'
    );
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
