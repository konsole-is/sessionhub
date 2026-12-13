import { Notifier } from '../src/notifier.ts';
import { openDatabase } from '../src/store/db.ts';
import { Store, type SessionRecord } from '../src/store/store.ts';

export function memoryStore(): Store {
  return new Store(openDatabase(':memory:'));
}

export function sessionRecord(patch: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: 'session-1',
    title: 'Restore loop',
    cwd: '/tmp',
    agent: 'claude',
    state: 'idle',
    outside: false,
    parentId: null,
    agentSessionId: null,
    configDir: null,
    transcriptPath: null,
    attention: null,
    needsReopen: false,
    hooksSeen: false,
    workspaces: [],
    ancestors: [],
    createdAt: 1,
    updatedAt: 1,
    endedAt: null,
    ...patch,
  };
}

export function quietNotifier(): Notifier {
  return new Notifier();
}
