import { EventEmitter } from 'node:events';
import type { Notifications, Topic } from '@sessionhub/protocol';

export interface NotifierEvents {
  changed: [Notifications['changed']];
}

/**
 * Tells connected clients which data changed. Several changes in one tick become
 * one notification per topic and session, so a burst of hook events does not
 * flood the clients.
 */
export class Notifier extends EventEmitter<NotifierEvents> {
  private pending = new Map<string, Notifications['changed']>();
  private scheduled = false;

  changed(topic: Topic, sessionId: string | null = null): void {
    this.pending.set(`${topic}:${sessionId ?? ''}`, { topic, sessionId });
    if (this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      const batch = [...this.pending.values()];
      this.pending.clear();
      for (const event of batch) this.emit('changed', event);
    });
  }
}

/** Tells the Changes view of a session and of each session above it, which shows its threads. */
export function changesChanged(
  notifier: Notifier,
  store: { ancestorsOf(id: string): string[] },
  sessionId: string,
): void {
  for (const id of [sessionId, ...store.ancestorsOf(sessionId)]) notifier.changed('changes', id);
}

/**
 * Tells the overview of a session and of each session above it, which shows its artifacts
 * and activity.
 */
export function overviewChanged(
  notifier: Notifier,
  store: { ancestorsOf(id: string): string[] },
  sessionId: string,
): void {
  for (const id of [sessionId, ...store.ancestorsOf(sessionId)]) notifier.changed('overview', id);
}
