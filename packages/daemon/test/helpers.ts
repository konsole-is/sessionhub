import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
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
    titleBy: 'folder',
    createdWorktree: null,
    createdAt: 1,
    updatedAt: 1,
    endedAt: null,
    ...patch,
  };
}

export function quietNotifier(): Notifier {
  return new Notifier();
}

/**
 * A FIFO with a writer that waits in open until a reader opens the FIFO. `opened()` tells
 * whether a reader did.
 */
export function waitingFifo() {
  const dir = mkdtempSync(join(tmpdir(), 'sessionhub-fifo-'));
  const fifo = join(dir, 'pipe');
  const marker = join(dir, 'opened');
  execFileSync('mkfifo', [fifo]);
  const writer = spawn('sh', ['-c', `exec 3>'${fifo}'; echo > '${marker}'`]);
  return {
    fifo,
    async opened() {
      await sleep(300);
      writer.kill();
      return existsSync(marker);
    },
  };
}

/** Adds a message and returns its id, the highest id in its thread. */
export function addMessageId(store: Store, input: Parameters<Store['addMessage']>[0]): number {
  store.addMessage(input);
  return Math.max(...store.getThread(input.threadId)!.messages.map((message) => message.id));
}
