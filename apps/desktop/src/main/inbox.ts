import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { GitAlert, HostItem, ParamsOf, SessionAlert } from '@sessionhub/protocol';
import type { Notice, NoticeSource } from '../shared/bridge.ts';

export function noticeSource(alert: GitAlert | SessionAlert): NoticeSource {
  const { sessionId } = alert;
  return 'entry' in alert
    ? {
        kind: 'git',
        sessionId,
        key: alert.key,
        entry: alert.entry,
        ...(alert.entries ? { entries: alert.entries } : {}),
      }
    : { kind: 'session', sessionId };
}

function validEntry(entry: GitAlert['entry']): boolean {
  return (
    typeof entry?.id === 'string' &&
    ['comment', 'thread', 'review', 'conflict'].includes(entry.kind) &&
    (entry.threadId === null || typeof entry.threadId === 'string') &&
    (entry.askedAt === undefined || Number.isFinite(entry.askedAt))
  );
}

function valid(n: Notice): boolean {
  const source = n?.source;
  if (typeof source?.sessionId !== 'string') return false;
  const destination =
    source.kind === 'session' ||
    (source.kind === 'git' &&
      typeof source.key === 'string' &&
      validEntry(source.entry) &&
      (source.entries === undefined ||
        (Array.isArray(source.entries) && source.entries.every(validEntry))));
  return (
    destination &&
    typeof n.id === 'string' &&
    typeof n.title === 'string' &&
    typeof n.body === 'string' &&
    Number.isFinite(n.at) &&
    typeof n.read === 'boolean'
  );
}

function supersede(
  notice: Notice,
  source: Extract<NoticeSource, { kind: 'git' }>,
  keep: (entry: GitAlert['entry']) => boolean,
): Notice {
  const entries = (source.entries ?? [source.entry]).filter(keep);
  if (!entries.length) return { ...notice, read: true };
  if (entries.length === (source.entries?.length ?? 1)) return notice;
  const entry = entries.includes(source.entry) ? source.entry : entries[0]!;
  return { ...notice, source: { ...source, entry, entries } };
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
    const { source } = notice;
    const questions =
      source.kind === 'git'
        ? (source.entries ?? [source.entry]).filter((entry) => entry.askedAt !== undefined)
        : [];
    const earlier = this.items.map((n) => {
      const prior = n.source;
      if (n.read || prior.kind !== 'git' || source.kind !== 'git' || prior.key !== source.key)
        return n;
      return supersede(
        n,
        prior,
        (entry) => !questions.some((q) => (q.threadId ?? q.id) === (entry.threadId ?? entry.id)),
      );
    });
    this.save([notice, ...earlier].slice(0, 500));
    return notice.id;
  }

  mark(ids: string[], read: boolean) {
    const chosen = new Set(ids);
    this.save(this.items.map((n) => (chosen.has(n.id) ? { ...n, read } : n)));
  }

  /** Reconcile only the unread notices present at the start of this read. */
  async syncGit(
    sessionId: string,
    read: () => Promise<Array<Pick<HostItem, 'key' | 'waiting'> & { offline?: boolean }>>,
  ) {
    const before = new Set(
      this.items.filter(
        (n) => !n.read && n.source.kind === 'git' && n.source.sessionId === sessionId,
      ),
    );
    if (!before.size) return;
    const items = new Map((await read()).map((item) => [item.key, item]));
    const updated = this.items.map((notice) => {
      const { source } = notice;
      if (!before.has(notice) || source.kind !== 'git') return notice;
      const item = items.get(source.key);
      if (!item) return notice;
      return supersede(notice, source, (entry) => {
        // Before the first host read the daemon only knows local questions and discussions.
        if (item.offline && entry.askedAt === undefined) return true;
        return item.waiting.some(
          (pending) =>
            (pending.threadId ?? pending.id) === (entry.threadId ?? entry.id) &&
            (entry.askedAt === undefined || entry.askedAt === pending.askedAt),
        );
      });
    });
    if (updated.some((n, i) => n !== this.items[i])) this.save(updated);
  }

  /** A discussion covers every reply in a review thread, or a single comment, review or conflict. */
  markDiscussionRead({ key, ref, askedAt }: ParamsOf<'git.resolveDiscussion'>) {
    const updated = this.items.map((notice) => {
      const { source } = notice;
      if (notice.read || source.kind !== 'git' || source.key !== key) return notice;
      return supersede(
        notice,
        source,
        (entry) =>
          (entry.threadId ?? entry.id) !== ref ||
          (askedAt !== undefined && entry.askedAt !== undefined && entry.askedAt > askedAt),
      );
    });
    if (updated.some((n, i) => n !== this.items[i])) this.save(updated);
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
