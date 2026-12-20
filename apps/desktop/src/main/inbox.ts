import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { GitAlert } from '@sessionhub/protocol';
import type { Notice } from '../shared/bridge.ts';

function valid(n: Notice): boolean {
  const source = n?.source;
  const entry = source?.entry;
  return (
    typeof n?.id === 'string' &&
    typeof n.title === 'string' &&
    typeof n.body === 'string' &&
    Number.isFinite(n.at) &&
    typeof n.read === 'boolean' &&
    source?.kind === 'git' &&
    typeof source.sessionId === 'string' &&
    typeof source.key === 'string' &&
    typeof entry?.id === 'string' &&
    ['comment', 'thread', 'review', 'conflict'].includes(entry.kind) &&
    (entry.threadId === null || typeof entry.threadId === 'string')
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

  receive({ title, body, sessionId, key, entry }: GitAlert) {
    const notice: Notice = {
      id: randomUUID(),
      at: Date.now(),
      title,
      body,
      read: false,
      source: { kind: 'git', sessionId, key, entry },
    };
    this.save([notice, ...this.items].slice(0, 500));
    return notice.id;
  }

  mark(ids: string[], read: boolean) {
    const chosen = new Set(ids);
    this.save(this.items.map((n) => (chosen.has(n.id) ? { ...n, read } : n)));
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
