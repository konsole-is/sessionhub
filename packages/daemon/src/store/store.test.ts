import { chmodSync, mkdirSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { windowsLacks } from '../../../../test/platform.ts';
import type { PendingPlanChange, PlanChangeTouch } from '@sessionhub/protocol';
import { addMessageId, memoryStore, sessionRecord, toVersion48 } from '../../test/helpers.ts';
import { openDatabase, type Database } from './db.ts';
import type { ProjectEvent, ProjectState } from '../projects/project-events.ts';
import { ACTIVITY_KEPT, Store } from './store.ts';

/** Takes a database back to version 3, the version before the code host rename. */
function toVersion3(db: Database): void {
  dropProjectTables(db);
  db.exec(`
    ALTER TABLE artifacts DROP COLUMN shown;
    ALTER TABLE sessions DROP COLUMN independent_origin; ALTER TABLE status_reports DROP COLUMN briefing;
    DROP TABLE turn_results; ALTER TABLE sessions DROP COLUMN uses_codex;
    DROP TABLE artifact_requests;
    ALTER TABLE activity DROP COLUMN kind;
    ALTER TABLE sessions DROP COLUMN model;
    ALTER TABLE sessions DROP COLUMN title_settled;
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
    ALTER TABLE messages DROP COLUMN private_reply_pending; ALTER TABLE messages DROP COLUMN quote_id; DROP TABLE host_discussions; DROP TABLE host_questions;
    DROP TABLE daemon_values;
    DROP TABLE host_alerts;
    ALTER TABLE sessions DROP COLUMN waiting_since;
    ALTER TABLE threads DROP COLUMN pending_comment; ALTER TABLE messages DROP COLUMN pending_answer; ALTER TABLE messages DROP COLUMN request_id;
    ALTER TABLE threads DROP COLUMN fix;
    ALTER TABLE threads DROP COLUMN about; ALTER TABLE threads DROP COLUMN applied_at; DROP TABLE thread_ids;
    DROP INDEX threads_host_ref;
    DROP INDEX messages_agent_posts;
    DROP INDEX threads_host_thread;
    ALTER TABLE threads RENAME COLUMN host_ref TO github;
    CREATE UNIQUE INDEX threads_github ON threads (session_id, json_extract(github, '$.threadId'));
    ALTER TABLE messages RENAME COLUMN host_id TO github_id;
    DROP TABLE told_reviews;
    PRAGMA user_version = 3;`);
}

/** Drops the tables of the projects. */
function dropProjectTables(db: Database): void {
  db.exec(`
    DROP TABLE project_designs; DROP TABLE project_updates; DROP TABLE project_discussions;
    DROP TABLE IF EXISTS project_proposal_notes;
    DROP TABLE projects;
    DROP TABLE project_events;
    DROP TABLE project_steps;
    DROP TABLE project_sessions;
    DROP TABLE project_repositories;
    DROP TABLE project_pending_changes;`);
}

describe('Store', () => {
  it('keeps the newest result per session and clears results at turn boundaries', () => {
    const store = new Store(openDatabase(':memory:'));
    for (const id of ['a', 'b']) {
      store.insertSession(sessionRecord({ id }));
      store.saveTurnResult(id, 'tool', 300);
      store.saveTurnResult(id, 'tool', 100);
    }
    store.saveTurnResult('a', 'old', 150);
    store.clearTurnResults('a', 200, true);
    expect(store.hasTurnResult('a', 'old', 100)).toBe(false);
    expect(store.hasTurnResult('a', 'tool', 300)).toBe(true);
    expect(store.hasTurnResult('a', 'tool', 301)).toBe(false);
    store.saveTurnResult('a', 'tool:edit', 400);
    store.saveTurnResult('a', 'hook:edit', 400);
    store.clearTurnResults('a', 400, false);
    expect(store.hasTurnResult('a', 'tool:edit', 400)).toBe(false);
    expect(store.hasTurnResult('a', 'hook:edit', 400)).toBe(true);
    expect(store.hasTurnResult('a', 'tool', 100)).toBe(false);
    expect(store.hasTurnResult('b', 'tool', 300)).toBe(true);
    store.db.close();
  });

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

  it('keeps only local items in active requests on upgrade and remembers them after dismissal', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const old = new Store(openDatabase(file));
    old.insertSession(sessionRecord({ id: 'above' }));
    old.insertSession(sessionRecord({ id: 'a', parentId: 'above' }));
    old.insertSession(sessionRecord({ id: 'child', parentId: 'a' }));
    const page = old.addArtifact('a', { kind: 'other', title: 'Page', url: 'https://a.example' });
    old.addArtifact('a', { kind: 'other', title: 'Extra', url: 'https://b.example' });
    const plan = old.addArtifact('a', { kind: 'file', title: 'Plan', path: '/plan.md' });
    const child = old.addArtifact('child', {
      kind: 'other',
      title: 'Child',
      url: 'https://c.example',
    });
    old.setArtifactRequest('a', [plan.id, child.id, page.id], null);
    old.setArtifactRequest('above', [child.id], null);
    old.db.exec('ALTER TABLE artifacts DROP COLUMN shown; PRAGMA user_version = 53');
    old.db.close();

    const upgraded = new Store(openDatabase(file));
    expect(upgraded.artifactRequest('above')).toBeNull();
    expect(upgraded.artifactRequest('a')?.artifactIds).toEqual([plan.id, page.id]);
    upgraded.endArtifactRequest('a', upgraded.artifactRequest('a')!.id);
    upgraded.db.close();
    const reopened = new Store(openDatabase(file));
    const links = reopened.artifactsOf(['a', 'child']).filter((a) => a.url);
    expect(links).toHaveLength(3);
    expect(links.filter((a) => a.listed).map((a) => a.title)).toEqual(['Page']);
    reopened.db.close();
  });

  it('recovers matching URLs and paths the parent registered before the request', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const old = new Store(openDatabase(file));
    old.insertSession(sessionRecord({ id: 'a' }));
    old.insertSession(sessionRecord({ id: 'child', parentId: 'a' }));
    const page = { kind: 'other' as const, title: 'Page', url: 'https://a.example' };
    const later = { ...page, url: 'https://b.example' };
    const plan = { kind: 'file' as const, title: 'Plan', path: '/work/docs/plan.md' };
    const ownPlan = old.addArtifact('a', plan);
    const childPlan = old.addArtifact('child', plan);
    const own = old.addArtifact('a', page);
    const child = old.addArtifact('child', page);
    const other = old.addArtifact('child', later);
    old.setArtifactRequest('a', [child.id, other.id, childPlan.id], 'Read both.');
    const late = old.addArtifact('a', later);
    old.db.prepare('UPDATE artifacts SET created_at = ? WHERE id = ?').run(Date.now() + 1, late.id);
    old.db.exec('ALTER TABLE artifacts DROP COLUMN shown; PRAGMA user_version = 53');
    old.db.close();

    const upgraded = new Store(openDatabase(file));
    expect(upgraded.artifactRequest('a')).toMatchObject({
      artifactIds: [own.id, ownPlan.id],
      note: 'Read both.',
    });
    const listed = upgraded.artifactsOf(['a', 'child']).filter((item) => item.listed);
    expect(listed.map((item) => item.id)).toEqual([own.id]);
    upgraded.db.close();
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
    expect(store.getThread(threadId)!.messages).toMatchObject([{ hostId: 'C1' }]);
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
    expect(store.requestsAwaitingAgent('a').map((request) => request.threadId)).toEqual([waiting]);
  });

  it('keeps a follow-up pending when the previous reply has the same timestamp', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    const threadId = store.createThread({
      sessionId: 'a',
      root: '/r',
      path: 'a.go',
      fromLine: 1,
      toLine: 1,
    });
    const owner = { threadId, author: 'you' as const, authorName: 'You', at: 100 };
    const agent = { threadId, author: 'agent' as const, authorName: 'Gemini', at: 100 };
    store.addMessage({ ...owner, body: 'Which file?' });
    store.addMessage({ ...agent, body: 'a.go' });
    const followUp = store.addMessage({ ...owner, body: 'Which line?' });
    expect(store.requestsAwaitingAgent('a').map((request) => request.id)).toEqual([followUp]);

    store.addMessage({ ...agent, body: 'Line 1.' });
    expect(store.requestsAwaitingAgent('a')).toEqual([]);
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

  it('keeps the newest messages and the newest other entries of a session, each to its limit', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    for (let at = 1; at <= ACTIVITY_KEPT.message + 5; at++)
      store.addOwnerMessage('a', `said ${at}`, at);
    for (let at = 1001; at <= 1000 + ACTIVITY_KEPT.event + 5; at++)
      store.addActivity('a', `entry ${at}`, 'info', at);
    const kept = store.activityOf(['a'], 2000);
    const messages = kept.filter((entry) => entry.kind === 'message');
    const events = kept.filter((entry) => entry.kind === 'event');
    expect(messages).toHaveLength(ACTIVITY_KEPT.message);
    expect(messages.at(-1)!.text).toBe('said 6');
    expect(events).toHaveLength(ACTIVITY_KEPT.event);
    expect(events.at(-1)!.text).toBe('entry 1006');
  });

  it('shows every message of a session, and the newest other entries of it and those below', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    store.insertSession(sessionRecord({ id: 'below' }));
    store.addOwnerMessage('a', 'first', 1);
    store.addActivity('a', 'dropped', 'info', 2);
    store.addOwnerMessage('below', 'to the child', 3);
    store.addOwnerMessage('a', 'second', 4);
    store.addActivity('a', 'Reopened', 'info', 5);
    expect(store.activityShown('a', ['below'], 2).map((entry) => entry.text)).toEqual([
      'Reopened',
      'second',
      'to the child',
      'first',
    ]);
  });

  it('pages activity by time and id even when more entries arrive at the same time', () => {
    const store = memoryStore();
    for (const id of ['a', 'child', 'other']) store.insertSession(sessionRecord({ id }));
    store.addActivity('a', 'first at this time', 'info', 2);
    for (let i = 1; i <= 50; i++) store.addOwnerMessage('a', `message ${i}`, 2);
    store.addOwnerMessage('child', 'child message', 2);
    store.addActivity('child', 'oldest', 'info', 1);
    store.addActivity('other', 'unrelated', 'info', 3);

    const first = store.activityPage('a', ['child'], 'all');
    expect(first.entries).toHaveLength(50);
    expect(first.retention).toEqual(ACTIVITY_KEPT);
    expect(first.entries[0]!.text).toBe('child message');
    expect(first.entries.at(-1)!.text).toBe('message 2');
    expect(first.hasOlder).toBe(true);

    store.addOwnerMessage('a', 'arrived later', 2);
    const rest = store.activityPage('a', ['child'], 'all', first.entries.at(-1));
    expect(rest.entries.map((entry) => entry.text)).toEqual([
      'message 1',
      'first at this time',
      'oldest',
    ]);
    expect(rest.hasOlder).toBe(false);
  });

  it('signals a late message below the first Activity page', () => {
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 'a' }));
    for (let i = 1; i <= 55; i++) store.addOwnerMessage('a', 'message ' + i, i);
    const initial = store.activityPage('a', [], 'mine');
    store.addOwnerMessage('a', 'late prompt', 3);
    const updated = store.activityPage('a', [], 'mine');
    expect(updated.entries).toEqual(initial.entries);
    expect(updated.olderMaxId).toBeGreaterThan(initial.olderMaxId!);
  });

  it('identifies a delayed owner message independently of the newest timestamp', () => {
    const store = memoryStore();
    for (const id of ['a', 'child']) store.insertSession(sessionRecord({ id }));
    store.addOwnerMessage('a', 'repeat', 1);
    store.addOwnerMessage('a', 'newest', 3);
    const [newest] = store.activityOf(['a']);
    store.addOwnerMessage('a', 'repeat', 2);
    const delayed = store.activityOf(['a'])[1]!;
    store.addActivity('a', 'new event', 'info', 4);
    store.addOwnerMessage('child', 'repeat', 5);
    expect(store.activitySummary('a', null)).toMatchObject({
      latestOwnerMessageId: newest!.id,
      ownerMessageMaxId: delayed.id,
    });
    for (const filter of ['all', 'mine'] as const) {
      expect(store.activityPage('a', ['child'], filter).ownerMessageMaxId).toBe(delayed.id);
    }
  });

  it('filters for my messages before picking a page and stops on an exact page boundary', () => {
    const store = memoryStore();
    for (const id of ['a', 'child']) store.insertSession(sessionRecord({ id }));
    expect(store.activityPage('a', [], 'mine')).toEqual({
      entries: [],
      hasOlder: false,
      ownerMessageMaxId: null,
    });
    for (let i = 1; i <= 50; i++) store.addOwnerMessage('a', `message ${i}`, i);
    for (let i = 1; i <= 50; i++) store.addActivity('a', 'event', 'info', 100);
    store.addOwnerMessage('child', 'child message', 101);

    const mine = store.activityPage('a', ['child'], 'mine');
    expect(mine.entries).toHaveLength(50);
    expect(mine.entries[0]!.text).toBe('message 50');
    expect(mine.entries.at(-1)!.text).toBe('message 1');
    expect(mine.hasOlder).toBe(false);
  });

  it('makes messages of the prompts of the owner that an older version stored as text', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const old = new Store(openDatabase(file));
    old.insertSession(sessionRecord({ id: 'a' }));
    const texts = [
      'You asked: Fix the restore',
      'You asked: <task-notification> <task-id>b1</task-id>',
      'You asked: Auto-fix: add a button for new sessions',
      'You asked: <agent-message from="a1"> Done',
      'You asked: [sessionhub message from session b "Fix API"] Done.',
      'You asked: [sessionhub] #4 was merged.',
      'You asked: Auto-fix: 2 new entries of review feedback on app #4.',
      'You asked: CI results: 1 result on app #4.',
      'You asked: The project changed since you last read it. Call read_project.',
      'You asked: CI results: 1 result needs investigation',
      'Reopened',
    ];
    texts.forEach((text, at) => old.addActivity('a', text, 'info', at));
    toVersion48(old.db);
    const version = (old.db.prepare('PRAGMA user_version').get() as { user_version: number })
      .user_version;
    old.db.exec(
      'DROP TABLE project_designs; DROP TABLE project_updates; DROP TABLE project_discussions;',
    );
    old.db
      .exec(`ALTER TABLE sessions DROP COLUMN independent_origin; ALTER TABLE status_reports DROP COLUMN briefing; ALTER TABLE reviews DROP COLUMN proposed_review; ALTER TABLE host_questions DROP COLUMN session_id; ALTER TABLE host_questions DROP COLUMN comment_id; ALTER TABLE host_questions DROP COLUMN answers_from; ALTER TABLE host_questions DROP COLUMN closed_at; DROP TABLE turn_results; ALTER TABLE messages DROP COLUMN private_reply_pending; ALTER TABLE messages DROP COLUMN quote_id; DROP TABLE host_discussions; ALTER TABLE sessions DROP COLUMN uses_codex; DROP TABLE artifact_requests; ALTER TABLE activity DROP COLUMN kind;
       ALTER TABLE host_questions DROP COLUMN reply_id; ALTER TABLE reviews DROP COLUMN overall; ALTER TABLE reviews DROP COLUMN host_data; ALTER TABLE review_comments DROP COLUMN host_review_id; ALTER TABLE reviews DROP COLUMN seen_comments; ALTER TABLE reviews DROP COLUMN notified_comments; ALTER TABLE reviews DROP COLUMN new_since; ALTER TABLE reviews DROP COLUMN suggestions; ALTER TABLE review_comments DROP COLUMN rejected_from; ALTER TABLE review_comments DROP COLUMN previous; ALTER TABLE threads DROP COLUMN about; ALTER TABLE threads DROP COLUMN applied_at; DROP TABLE thread_ids;
       DROP INDEX messages_agent_posts; DROP INDEX threads_host_thread; ALTER TABLE reviews DROP COLUMN reviewed_base; ALTER TABLE reviews DROP COLUMN covered_review;
       ALTER TABLE reviews DROP COLUMN ended_at;
       ALTER TABLE threads DROP COLUMN pending_comment; ALTER TABLE messages DROP COLUMN pending_answer; ALTER TABLE messages DROP COLUMN request_id;
       DROP TABLE told_reviews; ALTER TABLE reviews DROP COLUMN concern_marks; ALTER TABLE reviews DROP COLUMN following;
       ALTER TABLE project_steps DROP COLUMN waits; ALTER TABLE projects DROP COLUMN recommended;
       ALTER TABLE sessions DROP COLUMN title_settled;
       PRAGMA user_version = ${version - 28};`);
    old.db.close();
    const store = new Store(openDatabase(file));
    const entries = store.activityOf(['a']).reverse();
    expect(entries.filter((entry) => entry.kind === 'message').map((entry) => entry.text)).toEqual([
      'Fix the restore',
      'Auto-fix: add a button for new sessions',
      'CI results: 1 result needs investigation',
    ]);
    expect(entries.filter((entry) => entry.kind === 'event').map((entry) => entry.text)).toEqual(
      texts.filter((text) => !/Fix the restore|add a button|needs investigation/.test(text)),
    );
    store.db.close();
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
      told: null,
      foundAt: 10,
      confirmed: true,
    });
  });

  it('keeps who got a result until a new result replaces it', () => {
    const store = memoryStore();
    const outcome = 'failed';
    store.recordCiResult(key, 'c1', outcome, 'due', 10);
    const told = { sessionId: 'A', checks: ['lint https://ci/1'] };
    store.setCiResultStatus(key, 'sent', { commit: 'c1', outcome }, told);
    expect(store.ciResult(key)).toMatchObject({ status: 'sent', told });
    store.recordCiResult(key, 'c2', outcome, 'due', 20);
    expect(store.ciResult(key)).toMatchObject({ status: 'due', told: null });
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

  it('forgets the result and the approvals of an item that no session works on any more', () => {
    const store = memoryStore();
    store.setHostItemError(key, 'offline');
    store.recordCiResult(key, 'c1', 'failed', 'due', 10);
    store.setToldReview(key, { approvalIds: ['PRR_1'], approved: true });
    store.keepHostItems(new Set());
    expect(store.ciResult(key)).toBeNull();
    expect(store.toldReview(key)).toBeNull();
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

  it('keeps that a title is settled across a restart, and not for a session of an older version', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const old = new Store(openDatabase(file));
    old.insertSession(sessionRecord({ id: 'a', titleBy: 'agent' }));
    toVersion48(old.db);
    const { user_version: version } = old.db.prepare('PRAGMA user_version').get() as {
      user_version: number;
    };
    old.db.exec(`ALTER TABLE sessions DROP COLUMN title_settled;
      PRAGMA user_version = ${version - 1}`);
    old.db.close();
    const upgraded = new Store(openDatabase(file));
    expect(upgraded.getSession('a')!.titleSettled).toBe(false);
    upgraded.updateSession('a', { titleSettled: true });
    upgraded.db.close();
    const reopened = new Store(openDatabase(file));
    expect(reopened.getSession('a')!.titleSettled).toBe(true);
    reopened.db.close();
  });

  it('lets a session whose wait ran out in an older version wait again', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const store = new Store(openDatabase(file));
    toVersion48(store.db);
    const { user_version: version } = store.db.prepare('PRAGMA user_version').get() as {
      user_version: number;
    };
    const hour = 3_600_000;
    store.insertSession(sessionRecord({ id: 'expired' }));
    store.updateSession('expired', {
      state: 'needs_you',
      attention: 'Waited an hour on Review of #5 without news',
      attentionKind: 'overdue' as never,
      updatedAt: 3 * hour,
    });
    store.insertSession(sessionRecord({ id: 'asking' }));
    const question = { state: 'needs_you', attention: 'Push?', attentionKind: 'question' } as const;
    store.updateSession('asking', question);
    store.db.exec(`ALTER TABLE threads DROP COLUMN pending_comment;
      ALTER TABLE messages DROP COLUMN pending_answer;
      ALTER TABLE messages DROP COLUMN request_id;
      DROP TABLE told_reviews; ALTER TABLE reviews DROP COLUMN concern_marks; ALTER TABLE reviews DROP COLUMN following;
      ALTER TABLE project_steps DROP COLUMN waits; ALTER TABLE projects DROP COLUMN recommended;
      ALTER TABLE sessions DROP COLUMN title_settled;
      PRAGMA user_version = ${version - 10}`);
    store.db.close();
    const reopened = new Store(openDatabase(file));
    expect(reopened.getSession('expired')).toMatchObject({
      state: 'waiting',
      attention: 'Review of #5',
      attentionKind: undefined,
      waitingSince: 2 * hour,
    });
    expect(reopened.getSession('asking')).toMatchObject(question);
    reopened.db.close();
  });

  it('clears a stored alert about the main checkout, and no other alert', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const store = new Store(openDatabase(file));
    toVersion48(store.db);
    const { user_version: version } = store.db.prepare('PRAGMA user_version').get() as {
      user_version: number;
    };
    store.insertSession(sessionRecord({ id: 'warned' }));
    store.updateSession('warned', {
      state: 'needs_you',
      attention: 'Changed files in the main checkout of widgets',
      attentionKind: 'checkout' as never,
    });
    store.insertSession(sessionRecord({ id: 'asking' }));
    const question = { state: 'needs_you', attention: 'Push?', attentionKind: 'question' } as const;
    store.updateSession('asking', question);
    store.db
      .exec(`ALTER TABLE project_steps DROP COLUMN waits; ALTER TABLE projects DROP COLUMN recommended;
      ALTER TABLE sessions DROP COLUMN title_settled;
      PRAGMA user_version = ${version - 3}`);
    store.db.close();
    const reopened = new Store(openDatabase(file));
    expect(reopened.getSession('warned')).toMatchObject({ state: 'idle', attention: null });
    expect(reopened.getSession('asking')).toMatchObject(question);
    reopened.db.close();
  });

  it('refuses a database that a newer sessionhub wrote', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const db = openDatabase(file);
    db.exec('PRAGMA user_version = 999');
    db.close();
    expect(() => openDatabase(file)).toThrow(/schema version 999.*update sessionhub/);
  });

  it('does not flush the disk at each save, in the one journal mode where that is safe', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const db = openDatabase(file);
    expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    // 1 is NORMAL. The default is 2, FULL, which flushes at each commit.
    expect(db.prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 1 });
    db.close();
  });

  it.skipIf(windowsLacks('file modes'))(
    'creates the folder of the database private to the owner',
    () => {
      const dir = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'sessionhub');
      openDatabase(join(dir, 'db.sqlite')).close();
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    },
  );

  it.skipIf(windowsLacks('file modes'))(
    'leaves a state folder of another name as the owner made it',
    () => {
      const dir = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'my-state');
      mkdirSync(dir, { mode: 0o755 });
      chmodSync(dir, 0o755);
      openDatabase(join(dir, 'db.sqlite')).close();
      expect(statSync(dir).mode & 0o777).toBe(0o755);
    },
  );

  it.skipIf(windowsLacks('file modes'))(
    'makes the database files readable by the owner only, whatever the umask',
    () => {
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
    },
  );

  it.skipIf(windowsLacks('file modes'))(
    'gives missing parent folders of the state folder the usual mode',
    () => {
      const base = mkdtempSync(join(tmpdir(), 'sessionhub-db-'));
      const previous = process.umask(0o022);
      try {
        openDatabase(join(base, 'local', 'state', 'sessionhub', 'db.sqlite')).close();
      } finally {
        process.umask(previous);
      }
      expect(statSync(join(base, 'local')).mode & 0o777).toBe(0o755);
      expect(statSync(join(base, 'local', 'state', 'sessionhub')).mode & 0o777).toBe(0o700);
    },
  );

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

  it('runs a transaction inside another as part of it, and rolls both back on a throw', () => {
    const store = memoryStore();
    store.transaction(() => {
      store.insertSession(sessionRecord({ id: 'a' }));
      store.transaction(() => store.insertSession(sessionRecord({ id: 'b' })));
    });
    expect(() =>
      store.transaction(() => {
        store.insertSession(sessionRecord({ id: 'c' }));
        store.transaction(() => {
          store.insertSession(sessionRecord({ id: 'd' }));
          throw new Error('stop');
        });
      }),
    ).toThrow('stop');
    expect(store.listSessions().map((session) => session.id)).toEqual(['a', 'b']);
    store.transaction(() => store.insertSession(sessionRecord({ id: 'e' })));
    expect(store.listSessions()).toHaveLength(3);
  });

  it('undoes only the writes of an inner transaction that throws, when the outer work catches it', () => {
    const store = memoryStore();
    store.transaction(() => {
      store.insertSession(sessionRecord({ id: 'a' }));
      try {
        store.transaction(() => {
          store.insertSession(sessionRecord({ id: 'b' }));
          throw new Error('stop');
        });
      } catch {
        // The outer work goes on without the inner writes.
      }
      store.insertSession(sessionRecord({ id: 'c' }));
    });
    expect(store.listSessions().map((session) => session.id)).toEqual(['a', 'c']);
  });

  it('rolls back a transaction whose commit fails, and runs the next one', () => {
    const store = memoryStore();
    expect(() =>
      store.transaction(() => {
        // A deferred foreign key fails at the commit, not at the insert.
        store.db.exec('PRAGMA defer_foreign_keys = ON');
        store.insertTerminal({
          id: 't1',
          sessionId: 'missing',
          kind: 'shell',
          title: 'Shell',
          cwd: '/tmp',
        });
      }),
    ).toThrow(/FOREIGN KEY/);
    expect(store.getTerminal('t1')).toBeNull();
    store.transaction(() => {
      store.insertSession(sessionRecord({ id: 'a' }));
      store.transaction(() => store.insertSession(sessionRecord({ id: 'b' })));
    });
    expect(store.listSessions()).toHaveLength(2);
  });

  it('keeps the first value that one name gets, and returns it', () => {
    const store = memoryStore();
    expect(store.valueOnce('member_id', 'first')).toBe('first');
    expect(store.valueOnce('member_id', 'second')).toBe('first');
    expect(store.value('member_id')).toBe('first');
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

describe('Store projects', () => {
  const made = (projectId: string, seq: number, at = seq): ProjectEvent => ({
    projectId,
    seq,
    at,
    memberId: 'm1',
    sessionId: null,
    body:
      seq === 1
        ? { kind: 'project.made', name: 'Export', ownerId: 'm1' }
        : { kind: 'session.joined', sessionId: `s${seq}` },
  });

  const state: ProjectState = {
    project: {
      id: 'p1',
      name: 'Export',
      summary: 'CSV',
      ownerId: 'm1',
      createdAt: 1,
      updatedAt: 5,
    },
    steps: [
      { id: 'x', title: 'Parser', state: 'done', sessionId: 'a', links: [] },
      {
        id: 'y',
        title: 'Command',
        state: 'next',
        sessionId: null,
        links: [{ kind: 'web', url: 'https://example.com' }],
      },
    ],
    sessionIds: ['b', 'a'],
    repositories: [{ name: 'widgets', path: '/src/widgets' }],
  };

  it('gives back the events of one project in seq order, after a seq when asked', () => {
    const store = memoryStore();
    for (const seq of [3, 1, 2]) store.insertProjectEvent(made('p1', seq));
    store.insertProjectEvent(made('p2', 1));
    expect(store.projectEvents('p1').map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(store.projectEvents('p1', 1).map((event) => event.seq)).toEqual([2, 3]);
    expect(store.projectEvents('p1')[1]).toEqual(made('p1', 2));
    expect(store.lastProjectSeq('p1')).toBe(3);
    expect(store.lastProjectSeq('p3')).toBe(0);
  });

  it('refuses a second event with the same seq in one project', () => {
    const store = memoryStore();
    store.insertProjectEvent(made('p1', 1));
    expect(() => store.insertProjectEvent(made('p1', 1, 9))).toThrow();
    expect(store.projectEvents('p1')).toEqual([made('p1', 1)]);
  });

  it('gives back an event of a kind that it does not know, as it was written', () => {
    const store = memoryStore();
    const event = { ...made('p1', 1), body: { kind: 'decision.accepted', choice: 2 } };
    store.insertProjectEvent(event as unknown as ProjectEvent);
    expect(store.projectEvents('p1')).toEqual([event]);
  });

  it('writes the built tables of a project and reads them back', () => {
    const store = memoryStore();
    store.saveProjectState(state, (sessionId) => (sessionId === 'b' ? 1 : 2));
    expect(store.project('p1')).toEqual(state.project);
    expect(store.projects()).toEqual([state.project]);
    expect(store.projectSteps('p1')).toEqual(state.steps);
    expect(store.sessionsOfProject('p1')).toEqual(['b', 'a']);
    expect(store.projectOfSession('a')).toBe('p1');
    expect(store.projectOfSession('c')).toBeNull();
    expect(store.projectRepositories('p1')).toEqual(state.repositories);
    expect(store.project('p2')).toBeNull();
  });

  it('keeps the join time of a session that stays, and drops what the state no longer holds', () => {
    const store = memoryStore();
    store.saveProjectState(state, () => 1);
    store.saveProjectState(
      { ...state, steps: [state.steps[1]!], sessionIds: ['b', 'a', 'c'], repositories: [] },
      () => 0,
    );
    expect(store.projectSteps('p1').map((step) => step.id)).toEqual(['y']);
    // 'c' joined at 0, before the others in time, but the others keep their time of 1.
    expect(store.sessionsOfProject('p1')).toEqual(['c', 'b', 'a']);
    expect(store.projectRepositories('p1')).toEqual([]);
    store.saveProjectState({ ...state, sessionIds: ['c'] }, () => 0);
    expect(store.sessionsOfProject('p1')).toEqual(['c']);
    expect(store.projectOfSession('a')).toBeNull();
  });

  it('deletes the built rows of a project and keeps its log', () => {
    const store = memoryStore();
    store.insertProjectEvent(made('p1', 1));
    store.saveProjectState(state, () => 1);
    store.deleteProjectRows('p1');
    expect(store.project('p1')).toBeNull();
    expect(store.projectSteps('p1')).toEqual([]);
    expect(store.sessionsOfProject('p1')).toEqual([]);
    expect(store.projectRepositories('p1')).toEqual([]);
    expect(store.projectEvents('p1')).toHaveLength(1);
  });

  it('keeps pending changes by project, replaces one with the same id, and deletes one', () => {
    const store = memoryStore();
    const pending: PendingPlanChange = {
      id: 'c1',
      projectId: 'p1',
      changes: [{ kind: 'remove', stepId: 'x' }],
      reason: 'Scope cut',
      touches: [],
      requestedBy: 'a',
      at: 4,
    };
    store.insertPendingChange(pending);
    store.insertPendingChange({ ...pending, id: 'c2', projectId: 'p2' });
    expect(store.pendingChanges('p1')).toEqual([pending]);
    expect(store.pendingChange('c1')).toEqual(pending);
    const touched = { ...pending, touches: [touch] };
    store.insertPendingChange(touched);
    expect(store.pendingChanges('p1')).toEqual([touched]);
    store.deletePendingChange('c1');
    expect(store.pendingChange('c1')).toBeNull();
    expect(store.pendingChanges('p2')).toHaveLength(1);
  });

  it.each([
    [50, 'main'],
    [50, 'autopilot preview'],
    [51, 'main'],
    [51, 'autopilot preview'],
    [52, 'main'],
    [52, 'autopilot preview'],
  ] as const)('keeps data from schema %i on %s', (version, source) => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const old = new Store(openDatabase(file));
    const autopilot = { enabled: true, limit: 3, prompt: 'Run lint', failures: [] };
    const told = { sessionId: 'a', checks: ['lint https://ci/1'] };
    old.saveProjectState({ ...state, autopilot, archivedSessionIds: ['archived'] }, () => 1);
    old.recordCiResult('pr', 'c1', 'failed', 'due', 10);
    old.setCiResultStatus('pr', 'sent', { commit: 'c1', outcome: 'failed' }, told);
    const hasTold = source === 'main' || version >= 51;
    const hasNotes = version >= 52 || (source === 'main' && version === 51);
    const hasArchived = source === 'main' && version === 52;
    old.db.exec('ALTER TABLE artifacts DROP COLUMN shown');
    if (source === 'main') old.db.exec('ALTER TABLE projects DROP COLUMN autopilot');
    if (!hasArchived) old.db.exec('ALTER TABLE projects DROP COLUMN archived_sessions');
    if (!hasTold) old.db.exec('ALTER TABLE ci_results DROP COLUMN told');
    if (hasNotes)
      old.db.exec("INSERT INTO project_proposal_notes VALUES ('p1','a','d1','rejected',1)");
    else old.db.exec('DROP TABLE project_proposal_notes');
    old.db.exec(`PRAGMA user_version = ${version}`);
    old.db.close();

    const store = new Store(openDatabase(file));
    expect(store.project('p1')).toEqual(state.project);
    expect(store.archivedSessionsOfProject('p1')).toEqual(hasArchived ? ['archived'] : []);
    expect(store.projectAutopilot('p1')).toEqual(
      source === 'main' ? { enabled: false, limit: 2, prompt: null, failures: [] } : autopilot,
    );
    expect(store.ciResult('pr')).toMatchObject({
      commit: 'c1',
      told: hasTold ? told : null,
    });
    expect(store.db.prepare('SELECT * FROM project_proposal_notes').all()).toEqual(
      hasNotes
        ? [{ project_id: 'p1', session_id: 'a', decision_id: 'd1', due: 'rejected', told: 1 }]
        : [],
    );
    store.setCiResultStatus('pr', 'sent', { commit: 'c1', outcome: 'failed' }, told);
    expect(store.ciResult('pr')?.told).toEqual(told);
    store.db.close();
  });

  it('keeps older steps and their waits without treating them as declared', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const old = new Store(openDatabase(file));
    const steps = [
      state.steps[0]!,
      { ...state.steps[1]!, waits: [{ on: 'x', by: null, reason: 'Reads the parser' }] },
    ];
    old.saveProjectState({ ...state, steps }, () => 1);
    toVersion48(old.db);
    old.db.close();
    const store = new Store(openDatabase(file));
    expect(store.projectSteps('p1')).toEqual(steps);
    store.db.close();
  });

  it('opens a database from before the project tables and adds them', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-db-')), 'db.sqlite');
    const fresh = new Store(openDatabase(file));
    toVersion48(fresh.db);
    const version = (fresh.db.prepare('PRAGMA user_version').get() as { user_version: number })
      .user_version;
    fresh.insertSession(sessionRecord({ id: 'a' }));
    dropProjectTables(fresh.db);
    fresh.db
      .exec(`ALTER TABLE sessions DROP COLUMN independent_origin; ALTER TABLE status_reports DROP COLUMN briefing; ALTER TABLE reviews DROP COLUMN proposed_review; ALTER TABLE host_questions DROP COLUMN session_id; ALTER TABLE host_questions DROP COLUMN comment_id; ALTER TABLE host_questions DROP COLUMN answers_from; ALTER TABLE host_questions DROP COLUMN closed_at; DROP TABLE turn_results; ALTER TABLE messages DROP COLUMN private_reply_pending; ALTER TABLE messages DROP COLUMN quote_id; DROP TABLE host_discussions; ALTER TABLE sessions DROP COLUMN uses_codex; DROP TABLE artifact_requests; ALTER TABLE activity DROP COLUMN kind;
       ALTER TABLE host_questions DROP COLUMN reply_id; ALTER TABLE reviews DROP COLUMN overall; ALTER TABLE reviews DROP COLUMN host_data; ALTER TABLE review_comments DROP COLUMN host_review_id; ALTER TABLE reviews DROP COLUMN seen_comments; ALTER TABLE reviews DROP COLUMN notified_comments; ALTER TABLE reviews DROP COLUMN new_since; ALTER TABLE reviews DROP COLUMN suggestions; ALTER TABLE review_comments DROP COLUMN rejected_from; ALTER TABLE review_comments DROP COLUMN previous; ALTER TABLE threads DROP COLUMN about; ALTER TABLE threads DROP COLUMN applied_at; DROP TABLE thread_ids;
       DROP INDEX messages_agent_posts; DROP INDEX threads_host_thread; ALTER TABLE reviews DROP COLUMN reviewed_base; ALTER TABLE reviews DROP COLUMN covered_review;
       ALTER TABLE reviews DROP COLUMN ended_at;
       ALTER TABLE threads DROP COLUMN pending_comment; ALTER TABLE messages DROP COLUMN pending_answer; ALTER TABLE messages DROP COLUMN request_id;
       DROP TABLE told_reviews; ALTER TABLE reviews DROP COLUMN concern_marks; ALTER TABLE reviews DROP COLUMN following;
       ALTER TABLE sessions DROP COLUMN title_settled;
       PRAGMA user_version = ${version - 29}`);
    fresh.db.close();
    const store = new Store(openDatabase(file));
    expect(store.getSession('a')).not.toBeNull();
    store.saveProjectState(state, () => 1);
    expect(store.projects()).toEqual([state.project]);
    store.db.close();
  });
});

const touch: PlanChangeTouch = {
  stepId: 'x',
  stepTitle: 'Parser',
  sessionId: 'a',
  sessionTitle: 'Parser (Sam)',
  state: 'doing',
  phasesDone: 1,
  phasesTotal: 2,
};
