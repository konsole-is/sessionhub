import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memoryStore, sessionRecord } from '../../test/helpers.ts';
import { openDatabase } from './db.ts';
import { Store } from './store.ts';

describe('Store', () => {
  it('keeps sessions across a restart of the database', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const first = new Store(openDatabase(file));
    first.insertSession(sessionRecord({ id: 'a', workspaces: ['/x'], ancestors: [3, 2] }));
    first.db.close();
    expect(new Store(openDatabase(file)).getSession('a')).toMatchObject({
      id: 'a',
      workspaces: ['/x'],
      ancestors: [3, 2],
    });
  });

  it('keeps the previous diagram when a status report has none', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    store.setStatus('a', 'first', [], 'flowchart LR\n a --> b');
    store.setStatus('a', 'second', [], null);
    expect(store.getStatus('a')).toMatchObject({
      summary: 'second',
      diagram: 'flowchart LR\n a --> b',
    });
  });

  it('stores a GitHub comment once, however often it is synced', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    const threadId = store.createThread({
      sessionId: 'a',
      root: '/r',
      path: 'a.go',
      fromLine: 1,
      toLine: 2,
      github: { prUrl: 'u', threadId: 'T1', outdated: false },
    });
    const comment = {
      threadId,
      author: 'github' as const,
      authorName: 'octocat',
      body: 'Why?',
      githubId: 'C1',
      posted: true,
    };
    store.addMessage(comment);
    store.addMessage(comment);
    expect(store.getThread(threadId)!.messages).toHaveLength(1);
    expect(store.findGithubThread('a', 'T1')).toBe(threadId);
  });

  it('lists threads where the owner wrote last as waiting for the agent', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    const waiting = store.createThread({
      sessionId: 'a',
      root: '/r',
      path: 'a.go',
      fromLine: 1,
      toLine: 1,
    });
    const answered = store.createThread({
      sessionId: 'a',
      root: '/r',
      path: 'b.go',
      fromLine: 1,
      toLine: 1,
    });
    store.addMessage({ threadId: waiting, author: 'you', authorName: 'You', body: 'Why?' });
    store.addMessage({ threadId: answered, author: 'you', authorName: 'You', body: 'Why?' });
    store.addMessage({
      threadId: answered,
      author: 'agent',
      authorName: 'Claude',
      body: 'Because.',
    });
    expect(store.threadsAwaitingAgent('a').map((thread) => thread.id)).toEqual([waiting]);
  });

  it('deletes the data of a session with the session', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    store.addActivity('a', 'Started');
    store.deleteSession('a');
    expect(store.activityOf(['a'])).toEqual([]);
  });

  it('never deletes another written message that holds the same GitHub id', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    const threadId = store.createThread({
      sessionId: 'a',
      root: '/r',
      path: 'a.go',
      fromLine: 1,
      toLine: 1,
      github: { prUrl: 'https://github.com/acme/app/pull/1', threadId: 'T1', outdated: false },
    });
    const first = store.addMessage({ threadId, author: 'you', authorName: 'You', body: 'Done' });
    store.markPosted(first, 'C2');
    const second = store.addMessage({ threadId, author: 'you', authorName: 'You', body: 'Done' });
    expect(() => store.markPosted(second, 'C2')).toThrow();
    expect(store.getMessage(first)).toMatchObject({ postedToGithub: true });
  });

  it('lists every descendant of a session, nearest first, and every ancestor', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    store.insertSession(sessionRecord({ id: 'b', parentId: 'a' }));
    store.insertSession(sessionRecord({ id: 'c', parentId: 'b' }));
    expect(store.descendantsOf('a').map((session) => session.id)).toEqual(['b', 'c']);
    expect(store.ancestorsOf('c')).toEqual(['b', 'a']);
  });
});
