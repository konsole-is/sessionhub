import { EventEmitter } from 'node:events';
import type { Notifications, Topic } from '@sessionhub/protocol';

export interface NotifierEvents {
  changed: [Notifications['changed']];
}

/**
 * Tells connected clients which data changed. Several changes in one tick become
 * one notification per topic, session and folder, so a burst of hook events does not
 * flood the clients.
 */
export class Notifier extends EventEmitter<NotifierEvents> {
  private pending = new Map<string, Notifications['changed']>();
  private scheduled = false;

  changed(topic: Topic, sessionId: string | null = null, root?: string): void {
    this.pending.set(JSON.stringify([topic, sessionId, root]), {
      topic,
      sessionId,
      ...(root === undefined ? {} : { root }),
    });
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

/** Tells the same views that only the reviewed marks on the files of the folder `root` changed. */
export function reviewedChanged(
  notifier: Notifier,
  store: { ancestorsOf(id: string): string[] },
  sessionId: string,
  root: string,
): void {
  for (const id of [sessionId, ...store.ancestorsOf(sessionId)])
    notifier.changed('changes', id, root);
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

/**
 * Tells the Terminals view of a session that its terminals changed, and the Worktrees tab
 * of the session and of each session above it, because a terminal that starts or ends
 * changes which worktrees are in use.
 */
export function terminalsChanged(
  notifier: Notifier,
  store: { ancestorsOf(id: string): string[] },
  sessionId: string,
): void {
  notifier.changed('terminals', sessionId);
  worktreesChanged(notifier, store, sessionId);
}

/** Tells the Worktrees tab of a session and of each session above it, which lists its worktrees. */
export function worktreesChanged(
  notifier: Notifier,
  store: { ancestorsOf(id: string): string[] },
  sessionId: string,
): void {
  for (const id of [sessionId, ...store.ancestorsOf(sessionId)]) notifier.changed('worktrees', id);
}

/** Tells the Git tab of a session and of each session above it, which lists its items. */
export function gitChanged(
  notifier: Notifier,
  store: { ancestorsOf(id: string): string[] },
  sessionId: string,
): void {
  for (const id of [sessionId, ...store.ancestorsOf(sessionId)]) notifier.changed('git', id);
}
