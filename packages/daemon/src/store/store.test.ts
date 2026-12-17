import { chmodSync, mkdirSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addMessageId, memoryStore, sessionRecord } from '../../test/helpers.ts';
import { openDatabase, type Database } from './db.ts';
import { ACTIVITY_KEPT, Store } from './store.ts';

/** Takes a database back to version 3, the version before the code host rename. */
function toVersion3(db: Database): void {
  db.exec(`
    ALTER TABLE sessions DROP COLUMN model;
    ALTER TABLE threads DROP COLUMN written_at;
    DROP TABLE review_comments;
    DROP TABLE reviews;
    ALTER TABLE sessions DROP COLUMN done;
    DROP TABLE ci_results;
    ALTER TABLE sessions DROP COLUMN attention_options;
    ALTER TABLE sessions DROP COLUMN created_worktree;
    DROP TABLE host_items;
    DROP TABLE host_item_marks;
    DROP TABLE host_fixes;
    DROP TABLE host_sends;
    DROP TABLE host_questions;
    DROP TABLE daemon_values;
    DROP TABLE host_alerts;
    ALTER TABLE sessions DROP COLUMN waiting_since;
    ALTER TABLE threads DROP COLUMN fix;
    DROP INDEX threads_host_ref;
    ALTER TABLE threads RENAME COLUMN host_ref TO github;
    CREATE UNIQUE INDEX threads_github ON threads (session_id, json_extract(github, '$.threadId'));
    ALTER TABLE messages RENAME COLUMN host_id TO github_id;
    PRAGMA user_version = 3;`);
}

describe('Store', () => {
  it('moves review threads and comments from GitHub columns to neutral ones', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const fresh = new Store(openDatabase(file));
    fresh.insertSession(sessionRecord({ id: 'a' }));
    toVersion3(fresh.db);
    fresh.db.exec(`
      INSERT INTO threads (id, session_id, root, path, resolved, github, created_at) VALUES
        (1, 'a', '/r', 'a.go', 0,
         '{"prUrl":"https://github.com/acme/widgets/pull/2","threadId":"T1","outdated":false}', 1);
      INSERT INTO messages (thread_id, author, author_name, body, at, posted, github_id) VALUES
        (1, 'github', 'octocat', 'Why?', 1, 1, 'C1'),
        (1, 'you', 'you', 'Because.', 2, 1, 'C2');`);
    fresh.db.close();
    const store = new Store(openDatabase(file));
    const thread = store.getThread(1)!;
    expect(thread.host).toEqual({
      host: 'github',
      hostName: 'GitHub',
      prUrl: 'https://github.com/acme/widgets/pull/2',
      threadId: 'T1',
      outdated: false,
    });
    expect(thread.messages.map((message) => message.author)).toEqual(['host', 'you']);
    expect(store.findHostThread('a', 'T1')).toBe(1);
    expect(store.postedHostIds('T1')).toEqual(new Set(['C2']));
    store.db.close();
  });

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

  it('createdWorktree round-trips and defaults to null', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const first = new Store(openDatabase(file));
    first.insertSession(sessionRecord({ id: 'a' }));
    const created = {
      path: '/w/repo-3f9a2c1d',
      branch: 'session/3f9a2c1d',
      baseCommit: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
      baseRef: 'origin/main',
    };
    first.insertSession(sessionRecord({ id: 'b', createdWorktree: created }));
    first.insertSession(sessionRecord({ id: 'c' }));
    first.updateSession('c', { createdWorktree: created });
    first.db.close();
    const store = new Store(openDatabase(file));
    expect(store.getSession('a')!.createdWorktree).toBeNull();
    expect(store.getSession('b')!.createdWorktree).toEqual(created);
    expect(store.getSession('c')!.createdWorktree).toEqual(created);
  });

  it('leaves attentionKind out until an update sets one, and clears it with attention', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    store.updateSession('a', { attention: 'Wants to run ls' });
    expect(store.getSession('a')!.attentionKind).toBeUndefined();
    store.updateSession('a', { attention: 'Checks failed', attentionKind: 'review' });
    expect(store.getSession('a')!.attentionKind).toBe('review');
    store.updateSession('a', { attention: null });
    store.updateSession('a', { attention: 'Wants to run ls' });
    expect(store.getSession('a')!.attentionKind).toBeUndefined();
  });

  it('keeps the answer options of a question, and clears them with attention', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    expect(store.getSession('a')!.attentionOptions).toBeNull();
    store.updateSession('a', {
      state: 'needs_you',
      attention: 'Merge it?',
      attentionKind: 'question',
      attentionOptions: ['Approve', 'Deny'],
    });
    expect(store.getSession('a')!.attentionOptions).toEqual(['Approve', 'Deny']);
    store.updateSession('a', { state: 'working', attention: null });
    expect(store.getSession('a')!.attentionOptions).toBeNull();
  });

  it('keeps the start of a wait until a patch sets another state', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    store.updateSession('a', { state: 'waiting', attention: 'CI on #120', waitingSince: 5000 });
    expect(store.getSession('a')).toMatchObject({ state: 'waiting', waitingSince: 5000 });
    store.updateSession('a', { title: 'Other' });
    expect(store.getSession('a')!.waitingSince).toBe(5000);
    store.updateSession('a', { state: 'working', attention: null });
    expect(store.getSession('a')!.waitingSince).toBeNull();
  });

  it('keeps a done report through state changes until a patch clears it', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    expect(store.getSession('a')!.done).toBeNull();
    const done = {
      delivered: [
        {
          item: 'Retry failed restores',
          delivered: 'Restores retry three times',
          links: [{ kind: 'file' as const, path: 'src/restore.ts' }],
        },
      ],
      leftOut: [{ item: 'Docs', reason: 'Moved to issue #180', refersTo: ['Docs'] }],
      summary: 'Restores retry now.',
      at: 7000,
      clearedAt: null,
    };
    store.updateSession('a', { done });
    store.updateSession('a', { state: 'ended', endedAt: 8000 });
    expect(store.getSession('a')!.done).toEqual(done);
    store.updateSession('a', { done: null });
    expect(store.getSession('a')!.done).toBeNull();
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
      host: { host: 'github', hostName: 'GitHub', prUrl: 'u', threadId: 'T1', outdated: false },
    });
    const comment = {
      threadId,
      author: 'host' as const,
      authorName: 'octocat',
      body: 'Why?',
      hostId: 'C1',
      posted: true,
    };
    store.addMessage(comment);
    store.addMessage(comment);
    expect(store.getThread(threadId)!.messages).toHaveLength(1);
    expect(store.findHostThread('a', 'T1')).toBe(threadId);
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

  it('finds a terminal by its id', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    const terminal = {
      id: 't',
      sessionId: 'a',
      kind: 'shell' as const,
      title: 'Shell 1',
      cwd: '/r',
    };
    store.insertTerminal(terminal);
    expect(store.getTerminal('t')).toEqual(terminal);
    expect(store.getTerminal('nope')).toBeNull();
  });

  it('keeps only the newest activity entries of a session', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    for (let at = 1; at <= ACTIVITY_KEPT + 5; at++)
      store.addActivity('a', `entry ${at}`, 'info', at);
    const count = store.db.prepare('SELECT count(*) AS n FROM activity').get() as { n: number };
    expect(count.n).toBe(ACTIVITY_KEPT);
    expect(store.activityOf(['a'], 1)).toMatchObject([{ text: `entry ${ACTIVITY_KEPT + 5}` }]);
  });

  it('keeps only the latest coverage report of a root', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    const report = (path: string) => ({
      root: '/r',
      path,
      format: 'lcov',
      fileTimes: {},
      lines: {},
    });
    store.addCoverage('a', report('old.info'));
    store.addCoverage('a', report('new.info'));
    store.addCoverage('a', { ...report('other.info'), root: '/other' });
    const count = store.db.prepare('SELECT count(*) AS n FROM coverage_reports').get() as {
      n: number;
    };
    expect(count.n).toBe(2);
    expect(store.latestCoverage('a', '/r')).toMatchObject({ path: 'new.info' });
  });
});

describe('Store CI results', () => {
  const key = 'github:acme/widgets#5';

  it('records a first result as due', () => {
    const store = memoryStore();
    expect(store.recordCiResult(key, 'c1', 'failed', 'due', 10)).toBe(true);
    expect(store.ciResult(key)).toEqual({
      key,
      commit: 'c1',
      outcome: 'failed',
      status: 'due',
      foundAt: 10,
      confirmed: true,
    });
  });

  it('sets the status only of the result that the caller names', () => {
    const store = memoryStore();
    store.recordCiResult(key, 'c2', 'failed', 'due', 10);
    store.setCiResultStatus(key, 'dropped', { commit: 'c1', outcome: 'passed' });
    expect(store.ciResult(key)?.status).toBe('due');
    store.setCiResultStatus(key, 'dropped', { commit: 'c2', outcome: 'failed' });
    expect(store.ciResult(key)?.status).toBe('dropped');
  });

  it('marks a result as not confirmed and confirms it again', () => {
    const store = memoryStore();
    store.recordCiResult(key, 'c1', 'failed', 'due', 10);
    store.setCiResultConfirmed(key, false);
    expect(store.ciResult(key)?.confirmed).toBe(false);
    store.setCiResultConfirmed(key, true);
    expect(store.ciResult(key)?.confirmed).toBe(true);
  });

  it('keeps the record and its status for the same commit and outcome', () => {
    const store = memoryStore();
    store.recordCiResult(key, 'c1', 'failed', 'due', 10);
    store.setCiResultStatus(key, 'sent');
    expect(store.recordCiResult(key, 'c1', 'failed', 'due', 20)).toBe(false);
    expect(store.ciResult(key)).toMatchObject({ status: 'sent', foundAt: 10 });
  });

  it('replaces the record as due for a new outcome on the same commit', () => {
    const store = memoryStore();
    store.recordCiResult(key, 'c1', 'failed', 'due', 10);
    store.setCiResultStatus(key, 'sent');
    expect(store.recordCiResult(key, 'c1', 'passed', 'due', 20)).toBe(true);
    expect(store.ciResult(key)).toMatchObject({ outcome: 'passed', status: 'due', foundAt: 20 });
  });

  it('replaces the record for a new commit', () => {
    const store = memoryStore();
    store.recordCiResult(key, 'c1', 'failed', 'due', 10);
    expect(store.recordCiResult(key, 'c2', 'failed', 'sent', 20)).toBe(true);
    expect(store.ciResult(key)).toMatchObject({ commit: 'c2', status: 'sent' });
  });

  it('lists only the due results', () => {
    const store = memoryStore();
    store.recordCiResult(key, 'c1', 'failed', 'due', 10);
    store.recordCiResult('github:acme/widgets#6', 'c2', 'passed', 'sent', 10);
    store.recordCiResult('github:acme/widgets#7', 'c3', 'passed', 'due', 10);
    store.setCiResultStatus('github:acme/widgets#7', 'dropped');
    expect(store.dueCiResults().map((record) => record.key)).toEqual([key]);
  });

  it('has no result for an item without a record', () => {
    expect(memoryStore().ciResult(key)).toBeNull();
  });

  it('forgets the result of an item that no session works on any more', () => {
    const store = memoryStore();
    store.setHostItemError(key, 'offline');
    store.recordCiResult(key, 'c1', 'failed', 'due', 10);
    store.keepHostItems(new Set());
    expect(store.ciResult(key)).toBeNull();
  });
});

describe('openDatabase', () => {
  it('marks the title of an older session as the folder name only when it is one', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const store = new Store(openDatabase(file));
    store.insertSession(sessionRecord({ id: 'folder', title: 'widgets', cwd: '/work/widgets' }));
    store.insertSession(sessionRecord({ id: 'typed', title: 'Fix login', cwd: '/work/widgets' }));
    // The database as the version before title_by left it.
    toVersion3(store.db);
    store.db.exec('ALTER TABLE sessions DROP COLUMN title_by; PRAGMA user_version = 2');
    store.db.close();
    const reopened = new Store(openDatabase(file));
    expect(reopened.getSession('folder')!.titleBy).toBe('folder');
    expect(reopened.getSession('typed')!.titleBy).toBe('owner');
    reopened.db.close();
  });

  it('refuses a database that a newer sessionhub wrote', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const db = openDatabase(file);
    db.exec('PRAGMA user_version = 999');
    db.close();
    expect(() => openDatabase(file)).toThrow(/schema version 999.*update sessionhub/);
  });

  it('creates the folder of the database private to the owner', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'sessionhub');
    openDatabase(join(dir, 'db.sqlite')).close();
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it('leaves a state folder of another name as the owner made it', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'my-state');
    mkdirSync(dir, { mode: 0o755 });
    chmodSync(dir, 0o755);
    openDatabase(join(dir, 'db.sqlite')).close();
    expect(statSync(dir).mode & 0o777).toBe(0o755);
  });

  it('makes the database files readable by the owner only, whatever the umask', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const previous = process.umask(0o022);
    try {
      const store = new Store(openDatabase(file));
      store.insertSession(sessionRecord({ id: 'a' }));
      for (const path of [file, `${file}-wal`, `${file}-shm`])
        expect(statSync(path).mode & 0o777).toBe(0o600);
      store.db.close();
    } finally {
      process.umask(previous);
    }
  });

  it('gives missing parent folders of the state folder the usual mode', () => {
    const base = mkdtempSync(join(tmpdir(), 'sessionhub-db-'));
    const previous = process.umask(0o022);
    try {
      openDatabase(join(base, 'local', 'state', 'sessionhub', 'db.sqlite')).close();
    } finally {
      process.umask(previous);
    }
    expect(statSync(join(base, 'local')).mode & 0o777).toBe(0o755);
    expect(statSync(join(base, 'local', 'state', 'sessionhub')).mode & 0o777).toBe(0o700);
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
      host: {
        host: 'github',
        hostName: 'GitHub',
        prUrl: 'https://github.com/acme/app/pull/1',
        threadId: 'T1',
        outdated: false,
      },
    });
    const first = addMessageId(store, { threadId, author: 'you', authorName: 'You', body: 'Done' });
    store.markPosted(first, 'C2');
    const second = addMessageId(store, {
      threadId,
      author: 'you',
      authorName: 'You',
      body: 'Done',
    });
    expect(() => store.markPosted(second, 'C2')).toThrow();
    expect(store.getMessage(first)).toMatchObject({ postedToHost: true });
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
