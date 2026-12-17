import { describe, expect, it } from 'vitest';
import type { HostReviewThread } from '@sessionhub/protocol';
import { memoryStore, reviewRecord as baseRecord, sessionRecord } from '../../test/helpers.ts';
import type { ReviewRecord } from './store.ts';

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
  it('reads back a review as it was inserted', () => {
    const store = storeWithReview();
    expect(store.review('review-1')).toEqual(reviewRecord());
    expect(store.reviews()).toEqual([reviewRecord()]);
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
