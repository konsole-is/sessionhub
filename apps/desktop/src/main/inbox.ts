import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { GitAlert, ParamsOf, SessionAlert } from '@sessionhub/protocol';
import type { Notice, NoticeSource } from '../shared/bridge.ts';

export function noticeSource(alert: GitAlert | SessionAlert): NoticeSource {
  const { sessionId } = alert;
  return 'entry' in alert
    ? { kind: 'git', sessionId, key: alert.key, entry: alert.entry }
    : { kind: 'session', sessionId };
}

function valid(n: Notice): boolean {
  const source = n?.source;
  if (typeof source?.sessionId !== 'string') return false;
  const destination =
    source.kind === 'session' ||
    (source.kind === 'git' &&
      typeof source.key === 'string' &&
      typeof source.entry?.id === 'string' &&
      ['comment', 'thread', 'review', 'conflict'].includes(source.entry.kind) &&
      (source.entry.threadId === null || typeof source.entry.threadId === 'string'));
  return (
    destination &&
    typeof n.id === 'string' &&
    typeof n.title === 'string' &&
    typeof n.body === 'string' &&
    Number.isFinite(n.at) &&
    typeof n.read === 'boolean'
  );
}

export class Inbox {
  private items: Notice[] = [];

  private readonly file: string;
  private readonly changed: (items: Notice[]) => void;
  constructor(file: string, changed: (items: Notice[]) => void) {
    this.file = file;
    this.changed = changed;
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(saved)) this.items = saved.filter(valid);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        console.error('Cannot load notifications', error);
    }
  }

  list() {
    return this.items;
  }

  receive(alert: GitAlert | SessionAlert) {
    const notice: Notice = {
      id: randomUUID(),
      at: Date.now(),
      title: alert.title,
      body: alert.body,
      read: false,
      source: noticeSource(alert),
    };
    this.save([notice, ...this.items].slice(0, 500));
    return notice.id;
  }

  mark(ids: string[], read: boolean) {
    const chosen = new Set(ids);
    this.save(this.items.map((n) => (chosen.has(n.id) ? { ...n, read } : n)));
  }

  /** A discussion covers every reply in a review thread, or a single comment, review or conflict. */
  markDiscussionRead({ key, ref }: ParamsOf<'git.resolveDiscussion'>) {
    const ids = this.items
      .filter(
        ({ read, source }) =>
          !read &&
          source.kind === 'git' &&
          source.key === key &&
          (source.entry.threadId ?? source.entry.id) === ref,
      )
      .map((notice) => notice.id);
    if (ids.length) this.mark(ids, true);
  }

  private save(items: Notice[]) {
    this.items = items;
    try {
      const temp = this.file + '.tmp';
      writeFileSync(temp, JSON.stringify(items), { mode: 0o600 });
      renameSync(temp, this.file);
    } catch (error) {
      console.error('Cannot save notifications', error);
    }
    this.changed(items);
  }
}
