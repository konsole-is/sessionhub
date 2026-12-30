import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { HostReview, HostReviewThread } from '@sessionhub/protocol';
import {
  memoryStore,
  reviewRecord as baseRecord,
  sessionRecord,
  toVersion48,
} from '../../test/helpers.ts';
import { NOT_FOLLOWED } from '../review-sessions/following.ts';
import { openDatabase } from './db.ts';
import { Store, type ReviewRecord } from './store.ts';

const head = 'a'.repeat(40);

const hostThread: HostReviewThread = {
  id: 'T1',
  path: 'src/a.ts',
  startLine: null,
  line: 3,
  resolved: false,
  outdated: false,
  comments: [],
  reviewId: null,
};

const reviewRecord = (patch: Partial<ReviewRecord> = {}) =>
  baseRecord({ hostThreads: [hostThread], ...patch });

function storeWithReview() {
  const store = memoryStore();
  store.insertSession(sessionRecord({ id: 'review-1' }));
  store.insertReview(reviewRecord());
  return store;
}

describe('the reviews of the store', () => {
  it('keeps review marks and discussion ownership when adding comment recovery', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-discussion-'));
    const file = join(dir, 'db.sqlite');
    const old = new Store(openDatabase(file));
    old.insertSession(sessionRecord({ id: 'A' }));
    const review = reviewRecord({
      sessionId: 'A',
      reviewedHead: head,
      reviewedBase: 'c'.repeat(40),
      coveredReview: 'R_1',
      concernMarks: {
        T1: { group: 'waiting', resolved: false, known: ['C1'], at: 123, code: 'v1' },
      },
      following: { ...NOT_FOLLOWED, message: 3, handled: ['C1'] },
    });
    old.insertReview(review);
    old.openDiscussion('pr', 'T1', 42, 'A');
    const id = old.createThread({ sessionId: 'A', root: '/r', path: 'a', fromLine: 1, toLine: 1 });
    toVersion48(old.db);
    const version = Number(old.db.prepare('PRAGMA user_version').get()!.user_version);
    old.db.exec(`ALTER TABLE threads DROP COLUMN pending_comment;
      ALTER TABLE messages DROP COLUMN pending_answer;
      ALTER TABLE messages DROP COLUMN request_id;
      ALTER TABLE project_steps DROP COLUMN waits; ALTER TABLE projects DROP COLUMN recommended;
      ALTER TABLE sessions DROP COLUMN title_settled;
      PRAGMA user_version = ${version - 6};`);
    old.db.close();
    const upgraded = new Store(openDatabase(file));
    try {
      expect(upgraded.review('A')).toEqual(review);
      expect(upgraded.discussionWaits().get('pr')?.get('T1')).toEqual({
        sessionId: 'A',
        stopped: false,
      });
      const request = upgraded.localComment(id, 'Check this.');
      upgraded.setPendingComment(id, request);
      expect(upgraded.pendingComment(id)).toEqual(request);
    } finally {
      upgraded.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([42, 43, 44])(
    'keeps pending feedback from Gemini schema %i without review tracking',
    (version) => {
      const dir = mkdtempSync(join(tmpdir(), 'sessionhub-gemini-upgrade-'));
      const file = join(dir, 'db.sqlite');
      const old = new Store(openDatabase(file));
      old.insertSession(sessionRecord({ id: 'A' }));
      const id = old.createThread({
        sessionId: 'A',
        root: '/r',
        path: 'a',
        fromLine: 1,
        toLine: 1,
      });
      const fix = { key: 'pr', ref: 'T1', askedAt: 123, body: 'Fix it.' };
      old.setPendingComment(id, fix);
      toVersion48(old.db);
      old.db
        .exec(`ALTER TABLE reviews DROP COLUMN following; ALTER TABLE project_steps DROP COLUMN waits; ALTER TABLE projects DROP COLUMN recommended;
        ALTER TABLE sessions DROP COLUMN title_settled;
        PRAGMA user_version = ${version};`);
      if (version < 44) old.db.exec('ALTER TABLE messages DROP COLUMN request_id');
      if (version === 42) {
        old.db.exec(`ALTER TABLE threads RENAME COLUMN pending_comment TO pending_fix;
        ALTER TABLE messages DROP COLUMN pending_answer;`);
      }
      old.db.close();
      const upgraded = new Store(openDatabase(file));
      try {
        expect(upgraded.pendingComment(id)).toEqual(fix);
        const review = reviewRecord({ sessionId: 'A' });
        upgraded.insertReview(review);
        expect(upgraded.review('A')).toEqual(review);
      } finally {
        upgraded.db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('preserves a pending fix when upgrading to recover other comments', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-pending-'));
    const file = join(dir, 'db.sqlite');
    const old = new Store(openDatabase(file));
    old.insertSession(sessionRecord({ id: 'A' }));
    const id = old.createThread({ sessionId: 'A', root: '/r', path: 'a', fromLine: 1, toLine: 1 });
    const fix = { key: 'pr', ref: 'T1', askedAt: 123, body: 'Fix it.' };
    toVersion48(old.db);
    const version = Number(old.db.prepare('PRAGMA user_version').get()!.user_version);
    old.db.exec(`ALTER TABLE threads RENAME COLUMN pending_comment TO pending_fix;
      ALTER TABLE messages DROP COLUMN pending_answer; ALTER TABLE messages DROP COLUMN request_id;
      ALTER TABLE project_steps DROP COLUMN waits; ALTER TABLE projects DROP COLUMN recommended;
      ALTER TABLE sessions DROP COLUMN title_settled;
      PRAGMA user_version = ${version - 5};`);
    old.db.prepare('UPDATE threads SET pending_fix = ? WHERE id = ?').run(JSON.stringify(fix), id);
    old.db.close();
    const upgraded = new Store(openDatabase(file));
    try {
      expect(upgraded.pendingComment(id)).toEqual(fix);
      expect(upgraded.getThread(id)?.fix).toBe(false);
    } finally {
      upgraded.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps an uncertain auto-fix delivery out of retries across a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-host-send-'));
    const file = join(dir, 'db.sqlite');
    const store = new Store(openDatabase(file));
    store.reserveHostSend('pr', 'C1', 42);
    store.db.close();
    const restarted = new Store(openDatabase(file));
    try {
      restarted.replaceHostSkips(new Map(), 43);
      expect(restarted.hostSends(true).get('pr')).toContain('C1');
      expect(restarted.hostSends().has('pr')).toBe(false);
      restarted.removeHostSend('pr', 'C1');
      restarted.reserveHostSend('pr', 'C1', 44);
      restarted.finishHostSend('pr', 'C1', 42, false);
      expect(restarted.hostSends(true).get('pr')).toContain('C1');
      restarted.finishHostSend('pr', 'C1', 44, true);
      expect(restarted.hostSends().get('pr')).toContain('C1');
    } finally {
      restarted.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads back a review as it was inserted', () => {
    const store = storeWithReview();
    expect(store.review('review-1')).toEqual(reviewRecord());
    expect(store.reviews()).toEqual([reviewRecord()]);
  });

  it('reads a decision about a concern from before the time of it was stored', () => {
    const store = storeWithReview();
    const old = { group: 'waiting' as const, resolved: false, known: ['C1'] };
    store.db.prepare('UPDATE reviews SET concern_marks = ?').run(JSON.stringify({ T1: old }));
    expect(store.review('review-1')!.concernMarks).toEqual({ T1: { ...old, at: 0, code: '' } });
  });

  it('has no review for a session without one', () => {
    const store = storeWithReview();
    store.insertSession(sessionRecord({ id: 'plain' }));
    expect(store.review('plain')).toBeNull();
    expect(store.review('nowhere')).toBeNull();
  });

  it('changes only the patched fields of a review', () => {
    const store = storeWithReview();
    store.updateReview('review-1', {
      head: 'c'.repeat(40),
      reviewedHead: head,
      proposedOnce: true,
      hostThreads: [],
    });
    expect(store.review('review-1')).toEqual(
      reviewRecord({
        head: 'c'.repeat(40),
        reviewedHead: head,
        proposedOnce: true,
        hostThreads: [],
      }),
    );
  });

  it('round-trips a comment with its reply target and the head it was written at', () => {
    const store = storeWithReview();
    const reply = store.insertReviewComment('review-1', {
      sessionId: 'review-1',
      path: 'src/a.ts',
      fromLine: null,
      toLine: 3,
      replyTo: 'T1',
      body: 'Agreed.',
      origin: 'you',
      state: 'draft',
      outdated: false,
      writtenAt: head,
    });
    const range = store.insertReviewComment('review-1', {
      sessionId: 'review-1',
      path: 'src/b.ts',
      fromLine: 4,
      toLine: 9,
      replyTo: null,
      body: 'Split this.',
      origin: 'agent',
      state: 'proposed',
      outdated: false,
      writtenAt: head,
    });
    expect(reply).toMatchObject({ replyTo: 'T1', writtenAt: head, sessionId: 'review-1' });
    expect(reply.createdAt).toBeGreaterThan(0);
    expect(reply.updatedAt).toBe(reply.createdAt);
    expect(store.reviewComments('review-1')).toEqual([reply, range]);
  });

  it('updates a comment and gives back the new row, or null for an unknown id', () => {
    const store = storeWithReview();
    const comment = store.insertReviewComment('review-1', {
      sessionId: 'review-1',
      path: 'src/a.ts',
      fromLine: null,
      toLine: 3,
      replyTo: null,
      body: 'Why?',
      origin: 'agent',
      state: 'proposed',
      outdated: false,
      writtenAt: head,
    });
    const updated = store.updateReviewComment(comment.id, { state: 'draft', body: 'Why so?' });
    const { updatedAt: _, ...unchanged } = comment;
    expect(updated).toMatchObject({ ...unchanged, state: 'draft', body: 'Why so?' });
    expect(updated!.updatedAt).toBeGreaterThanOrEqual(comment.updatedAt);
    expect(store.reviewComments('review-1')).toEqual([updated]);
    expect(store.updateReviewComment(999, { state: 'draft' })).toBeNull();
    store.deleteReviewComment(comment.id);
    expect(store.reviewComments('review-1')).toEqual([]);
  });

  it('gives no new thread the id of a discussion that went away with its comment', () => {
    const store = storeWithReview();
    const comment = store.insertReviewComment('review-1', {
      sessionId: 'review-1',
      path: 'src/a.ts',
      fromLine: null,
      toLine: 3,
      replyTo: null,
      body: 'Why?',
      origin: 'you',
      state: 'draft',
      outdated: false,
      writtenAt: head,
    });
    const thread = (about?: { kind: 'comment'; id: number }) =>
      store.createThread({
        sessionId: 'review-1',
        root: '/repo',
        path: 'src/a.ts',
        fromLine: null,
        toLine: 3,
        about,
      });
    const deleted = thread({ kind: 'comment', id: comment.id });
    store.deleteReviewComment(comment.id);
    expect(thread()).toBeGreaterThan(deleted);
  });

  it('deletes the review and its comments with the session', () => {
    const store = storeWithReview();
    store.insertReviewComment('review-1', {
      sessionId: 'review-1',
      path: 'src/a.ts',
      fromLine: null,
      toLine: 3,
      replyTo: null,
      body: 'Why?',
      origin: 'you',
      state: 'draft',
      outdated: false,
      writtenAt: head,
    });
    store.db.prepare('DELETE FROM sessions WHERE id = ?').run('review-1');
    expect(store.review('review-1')).toBeNull();
    expect(store.reviewComments('review-1')).toEqual([]);
  });

  it('lists a session with a review with its pull request, and others with null', () => {
    const store = storeWithReview();
    store.insertSession(sessionRecord({ id: 'plain', createdAt: 2 }));
    const sessions = new Map(store.listSessions().map((session) => [session.id, session]));
    expect(sessions.get('review-1')!.review).toEqual({
      slug: 'acme/widgets',
      number: 7,
      title: 'Faster export',
      author: 'mona',
    });
    expect(sessions.get('plain')!.review).toBeNull();
    expect(store.getSession('review-1')!.review).toMatchObject({ number: 7 });
    expect(store.getSession('plain')!.review).toBeNull();
  });
});

describe('the heads of private threads', () => {
  it('keeps the head that a thread was written at, and moves it', () => {
    const store = storeWithReview();
    const id = store.createThread({
      sessionId: 'review-1',
      root: '/w',
      path: 'src/a.ts',
      fromLine: 1,
      toLine: 2,
      writtenAt: head,
    });
    const plain = store.createThread({
      sessionId: 'review-1',
      root: '/w',
      path: 'src/a.ts',
      fromLine: 1,
      toLine: 2,
    });
    expect(store.threadsWrittenAt('review-1')).toEqual(new Map([[id, head]]));
    store.updateThread(id, { writtenAt: 'c'.repeat(40), fromLine: 4, toLine: 5 });
    expect(store.threadsWrittenAt('review-1')).toEqual(new Map([[id, 'c'.repeat(40)]]));
    store.updateThread(id, { writtenAt: null });
    expect(store.threadsWrittenAt('review-1').size).toBe(0);
    expect(store.getThread(plain)).not.toBeNull();
  });
});

describe('the migration of the heads of private threads', () => {
  it('gives each private thread of a review session the pinned head, and no other thread', () => {
    const folder = mkdtempSync(join(tmpdir(), 'sessionhub-db-'));
    try {
      const file = join(folder, 'db.sqlite');
      const store = new Store(openDatabase(file));
      store.insertSession(sessionRecord({ id: 'review-1' }));
      store.insertReview(reviewRecord());
      store.insertSession(sessionRecord({ id: 'plain' }));
      const place = { root: '/w', path: 'src/a.ts', fromLine: 1, toLine: 2 };
      const asked = store.createThread({ sessionId: 'review-1', ...place });
      store.createThread({ sessionId: 'plain', ...place });
      store.createThread({
        sessionId: 'review-1',
        ...place,
        host: {
          host: 'github',
          hostName: 'GitHub',
          prUrl: 'https://github.com/acme/widgets/pull/7',
          threadId: 'PRRT_1',
          outdated: false,
        },
      });
      // Back to the version before the column, and before the columns of the next migrations.
      toVersion48(store.db);
      const { user_version: version } = store.db.prepare('PRAGMA user_version').get() as {
        user_version: number;
      };
      store.db.exec(
        `ALTER TABLE sessions DROP COLUMN independent_origin; ALTER TABLE status_reports DROP COLUMN briefing; ALTER TABLE reviews DROP COLUMN proposed_review; ALTER TABLE threads DROP COLUMN written_at; ALTER TABLE reviews DROP COLUMN notified_head;
        ALTER TABLE sessions DROP COLUMN model;
        DROP TABLE project_designs; DROP TABLE project_updates; DROP TABLE project_discussions;
        DROP TABLE projects; DROP TABLE project_events; DROP TABLE project_steps;
        DROP TABLE project_sessions; DROP TABLE project_repositories;
        DROP TABLE project_pending_changes;
        ALTER TABLE activity DROP COLUMN kind;
        DROP TABLE turn_results; ALTER TABLE sessions DROP COLUMN uses_codex;
        DROP TABLE artifact_requests;
        ALTER TABLE host_questions DROP COLUMN session_id; ALTER TABLE host_questions DROP COLUMN comment_id; ALTER TABLE host_questions DROP COLUMN answers_from; ALTER TABLE host_questions DROP COLUMN closed_at;
        ALTER TABLE messages DROP COLUMN private_reply_pending; ALTER TABLE messages DROP COLUMN quote_id; DROP TABLE host_discussions;
        ALTER TABLE host_questions DROP COLUMN reply_id; ALTER TABLE reviews DROP COLUMN overall; ALTER TABLE reviews DROP COLUMN host_data; ALTER TABLE review_comments DROP COLUMN host_review_id; ALTER TABLE reviews DROP COLUMN seen_comments; ALTER TABLE reviews DROP COLUMN notified_comments; ALTER TABLE reviews DROP COLUMN new_since; ALTER TABLE reviews DROP COLUMN suggestions; ALTER TABLE review_comments DROP COLUMN rejected_from; ALTER TABLE review_comments DROP COLUMN previous; ALTER TABLE threads DROP COLUMN about; ALTER TABLE threads DROP COLUMN applied_at; DROP TABLE thread_ids;
        DROP INDEX messages_agent_posts; DROP INDEX threads_host_thread; ALTER TABLE reviews DROP COLUMN reviewed_base; ALTER TABLE reviews DROP COLUMN covered_review;
        ALTER TABLE reviews DROP COLUMN ended_at;
        ALTER TABLE threads DROP COLUMN pending_comment; ALTER TABLE messages DROP COLUMN pending_answer; ALTER TABLE messages DROP COLUMN request_id;
        DROP TABLE told_reviews; ALTER TABLE reviews DROP COLUMN concern_marks; ALTER TABLE reviews DROP COLUMN following;
        ALTER TABLE sessions DROP COLUMN title_settled;
        PRAGMA user_version = ${version - 32};`,
      );
      store.db.close();
      const migrated = new Store(openDatabase(file));
      expect(migrated.threadsWrittenAt('review-1')).toEqual(new Map([[asked, head]]));
      expect(migrated.threadsWrittenAt('plain').size).toBe(0);
      expect(migrated.review('review-1')!.notifiedHead).toBe(head);
      migrated.db.close();
    } finally {
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});

it('takes the newest listed review of the reviewed commit, else the newest one, as the covered one of a record from before that field', () => {
  const folder = mkdtempSync(join(tmpdir(), 'sessionhub-db-'));
  try {
    const file = join(folder, 'db.sqlite');
    const old = new Store(openDatabase(file));
    toVersion48(old.db);
    const { user_version: version } = old.db.prepare('PRAGMA user_version').get() as {
      user_version: number;
    };
    const other = 'c'.repeat(40);
    const lists: Record<string, string[]> = {
      listed: [head, head],
      empty: [],
      unsent: [head],
      later: [head, other],
      onlyRepliesAtHead: [other],
    };
    for (const [sessionId, commits] of Object.entries(lists)) {
      old.insertSession(sessionRecord({ id: sessionId }));
      const sentReviews = commits.map((commitOid, index): HostReview => ({
        id: `R_${index + 1}`,
        author: { login: 'owner', bot: false },
        state: 'commented',
        body: '',
        submittedAt: 1,
        commitOid,
      }));
      const { hostData } = reviewRecord();
      old.insertReview(
        reviewRecord({
          sessionId,
          reviewedHead: sessionId === 'unsent' ? null : head,
          hostData: { ...hostData, sentReviews },
        }),
      );
    }
    old.db.exec(
      `ALTER TABLE reviews DROP COLUMN reviewed_base; ALTER TABLE reviews DROP COLUMN covered_review;
       ALTER TABLE reviews DROP COLUMN ended_at;
       ALTER TABLE threads DROP COLUMN pending_comment; ALTER TABLE messages DROP COLUMN pending_answer; ALTER TABLE messages DROP COLUMN request_id;
       DROP TABLE told_reviews; ALTER TABLE reviews DROP COLUMN concern_marks; ALTER TABLE reviews DROP COLUMN following;
       ALTER TABLE project_steps DROP COLUMN waits; ALTER TABLE projects DROP COLUMN recommended;
       ALTER TABLE sessions DROP COLUMN title_settled;
       PRAGMA user_version = ${version - 12};`,
    );
    old.db.close();
    const upgraded = new Store(openDatabase(file));
    const covered = Object.keys(lists).map((id) => upgraded.review(id)!.coveredReview);
    expect(covered).toEqual(['R_2', null, null, 'R_1', 'R_1']);
    upgraded.db.close();
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

it('sets the end of a merged review once in an upgrade, and keeps it across a restart', () => {
  const folder = mkdtempSync(join(tmpdir(), 'sessionhub-db-'));
  try {
    const file = join(folder, 'db.sqlite');
    const old = new Store(openDatabase(file));
    for (const [id, state] of [
      ['merged', 'merged'],
      ['open', 'open'],
    ] as const) {
      old.insertSession(sessionRecord({ id }));
      old.insertReview(reviewRecord({ sessionId: id, state }));
    }
    toVersion48(old.db);
    const { user_version: version } = old.db.prepare('PRAGMA user_version').get() as {
      user_version: number;
    };
    old.db.exec(
      `ALTER TABLE reviews DROP COLUMN ended_at;
       ALTER TABLE threads DROP COLUMN pending_comment; ALTER TABLE messages DROP COLUMN pending_answer; ALTER TABLE messages DROP COLUMN request_id;
       DROP TABLE told_reviews; ALTER TABLE reviews DROP COLUMN concern_marks; ALTER TABLE reviews DROP COLUMN following;
       ALTER TABLE project_steps DROP COLUMN waits; ALTER TABLE projects DROP COLUMN recommended;
       ALTER TABLE sessions DROP COLUMN title_settled;
       PRAGMA user_version = ${version - 11};`,
    );
    old.db.close();
    const before = Math.floor(Date.now() / 1000) * 1000;
    const upgraded = new Store(openDatabase(file));
    expect(upgraded.review('merged')!.endedAt).toBeGreaterThanOrEqual(before);
    expect(upgraded.review('open')!.endedAt).toBeNull();
    upgraded.updateReview('merged', { endedAt: 5000 });
    upgraded.db.close();
    const restarted = new Store(openDatabase(file));
    expect(restarted.review('merged')!.endedAt).toBe(5000);
    restarted.db.close();
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

it('keeps only pending questions as open discussions across an upgrade and restart', () => {
  const folder = mkdtempSync(join(tmpdir(), 'sessionhub-db-'));
  try {
    const file = join(folder, 'db.sqlite');
    const old = new Store(openDatabase(file));
    toVersion48(old.db);
    const { user_version: version } = old.db.prepare('PRAGMA user_version').get() as {
      user_version: number;
    };
    old.db.exec(
      `DROP TABLE project_designs; DROP TABLE project_updates; DROP TABLE project_discussions;
       ALTER TABLE sessions DROP COLUMN independent_origin; ALTER TABLE status_reports DROP COLUMN briefing; ALTER TABLE reviews DROP COLUMN proposed_review;
       ALTER TABLE host_questions DROP COLUMN session_id; ALTER TABLE host_questions DROP COLUMN comment_id; ALTER TABLE host_questions DROP COLUMN answers_from; ALTER TABLE host_questions DROP COLUMN closed_at;
       DROP TABLE turn_results; ALTER TABLE messages DROP COLUMN private_reply_pending; ALTER TABLE messages DROP COLUMN quote_id; DROP TABLE host_discussions;
       ALTER TABLE host_questions DROP COLUMN reply_id; ALTER TABLE reviews DROP COLUMN overall; ALTER TABLE reviews DROP COLUMN host_data; ALTER TABLE review_comments DROP COLUMN host_review_id; ALTER TABLE reviews DROP COLUMN seen_comments; ALTER TABLE reviews DROP COLUMN notified_comments; ALTER TABLE reviews DROP COLUMN new_since; ALTER TABLE reviews DROP COLUMN suggestions; ALTER TABLE review_comments DROP COLUMN rejected_from; ALTER TABLE review_comments DROP COLUMN previous; ALTER TABLE threads DROP COLUMN about; ALTER TABLE threads DROP COLUMN applied_at; DROP TABLE thread_ids;
       DROP INDEX messages_agent_posts; DROP INDEX threads_host_thread; ALTER TABLE reviews DROP COLUMN reviewed_base; ALTER TABLE reviews DROP COLUMN covered_review;
       ALTER TABLE reviews DROP COLUMN ended_at;
       ALTER TABLE threads DROP COLUMN pending_comment; ALTER TABLE messages DROP COLUMN pending_answer; ALTER TABLE messages DROP COLUMN request_id;
       DROP TABLE told_reviews; ALTER TABLE reviews DROP COLUMN concern_marks; ALTER TABLE reviews DROP COLUMN following;
       ALTER TABLE project_steps DROP COLUMN waits; ALTER TABLE projects DROP COLUMN recommended;
       ALTER TABLE sessions DROP COLUMN title_settled;
       PRAGMA user_version = ${version - 25};`,
    );
    old.db
      .prepare('INSERT INTO host_items (key,detail) VALUES (?,?)')
      .run('pr', JSON.stringify({ threads: [{ id: 'thread', comments: [{ id: 'last' }] }] }));
    for (const ref of ['pending', 'closed', 'thread'])
      old.db
        .prepare('INSERT INTO host_questions (key, ref, question, asked_at) VALUES (?, ?, ?, ?)')
        .run('pr', ref, 'Proceed?', 10);
    old.markHostItemRead('pr', ['closed', 'last'], 11);
    old.db.close();
    const upgraded = new Store(openDatabase(file));
    expect(upgraded.hostDiscussions().get('pr')).toEqual(new Map([['pending', 10]]));
    upgraded.clearHostQuestion('pr', 'pending');
    upgraded.db.close();
    const restarted = new Store(openDatabase(file));
    expect(restarted.hasDiscussion('pr', 'pending')).toBe(true);
    expect(restarted.hostQuestions().size).toBe(0);
    restarted.db.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it.each([
  ['the agent replies among comments', (store: Store) => store.postedAgentReplies(['IC_1'])],
  ['the copies of a review thread', (store: Store) => store.hostThreadCopies('PRRT_1')],
  ['what sessionhub posted in a review thread', (store: Store) => store.postedHostIds('PRRT_1')],
])('finds %s without a read of every row', (_, find) => {
  const store = memoryStore();
  const prepare = vi.spyOn(store.db, 'prepare');
  find(store);
  const [sql] = prepare.mock.calls[0]!;
  const plan = store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
  const scans = plan.map((step) => String(step.detail)).filter((step) => /^SCAN [mt]/.test(step));
  expect(scans).toEqual([]);
});
