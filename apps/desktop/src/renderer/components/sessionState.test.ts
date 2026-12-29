import { describe, expect, it } from 'vitest';
import type { ReviewTurn, SessionState } from '@sessionhub/protocol';
import { session } from '../test/fixtures.ts';
import { isDone, liveBelow, statusText } from './sessionState.ts';

const reviewSession = {
  slug: 'acme/api',
  number: 9,
  title: 'Fix the cache',
  author: 'sam',
};

describe('statusText', () => {
  it('shows what a session waits for when it needs the owner', () => {
    expect(statusText({ state: 'needs_you', attention: 'Wants to run make' })).toBe(
      'Wants to run make',
    );
  });

  it('shows what a waiting session waits on', () => {
    expect(statusText({ state: 'waiting', attention: 'CI on #120' })).toBe('Waiting: CI on #120');
    expect(statusText({ state: 'waiting', attention: null })).toBe('Waiting');
  });

  it('shows whose turn it is in a review that nothing else happens in', () => {
    const of = (turn: ReviewTurn, state: SessionState = 'idle') => {
      const { review } = session({ review: { ...reviewSession, turn } });
      return statusText({ state, attention: null, agent: 'claude', review });
    };
    expect(of('agent')).toBe('Claude is checking');
    expect(of('author')).toBe('Waiting for the author');
    expect(of('approved')).toBe('Approved');
    expect(of('stopped')).toBe('Needs you: the pull request changed, and the agent does not run');
    expect(of('stopped', 'ended')).toBe(of('stopped'));
    expect(of('author', 'ended')).toBe('Ended');
    expect(of('agent', 'working')).toBe('Working');
  });

  it('shows the state otherwise', () => {
    expect(statusText({ state: 'needs_you', attention: null })).toBe('Needs you');
    expect(statusText({ state: 'working', attention: 'stale text' })).toBe('Working');
  });
});

describe('liveBelow', () => {
  it('counts the live sessions below a session at every level', () => {
    const sessions = [
      session({ id: 'top', state: 'ended' }),
      session({ id: 'child', parentId: 'top', state: 'working' }),
      session({ id: 'ended', parentId: 'top', state: 'ended' }),
      session({ id: 'below', parentId: 'ended', state: 'idle' }),
      session({ id: 'other', state: 'working' }),
    ];
    expect(liveBelow(sessions, 'top')).toBe(2);
    expect(liveBelow(sessions, 'ended')).toBe(1);
  });

  it('leaves out the ended and the archived sessions', () => {
    const sessions = [
      session({ id: 'top', state: 'idle' }),
      session({ id: 'ended', parentId: 'top', state: 'ended' }),
      session({ id: 'archived', parentId: 'top', state: 'archived' }),
    ];
    expect(liveBelow(sessions, 'top')).toBe(0);
    expect(liveBelow(sessions, 'gone')).toBe(0);
  });

  it('counts each session once when the parent links form a cycle', () => {
    const sessions = [
      session({ id: 'a', parentId: 'b', state: 'idle' }),
      session({ id: 'b', parentId: 'a', state: 'idle' }),
    ];
    expect(liveBelow(sessions, 'a')).toBe(1);
  });
});

describe('isDone', () => {
  const done = { delivered: [], leftOut: [], summary: 'All done.', at: 1, clearedAt: null };

  it('shows a session as done while it is idle or ended with a done report', () => {
    expect(isDone({ state: 'idle', done })).toBe(true);
    expect(isDone({ state: 'ended', done })).toBe(true);
    expect(statusText({ state: 'idle', attention: null, done })).toBe('Done');
    expect(statusText({ state: 'ended', attention: null, done })).toBe('Done');
  });

  it('shows a review as done, with how its pull request ended, until something needs the owner', () => {
    const review = { slug: 'acme/api', number: 7, title: 'Renew', author: 'sam' };
    const merged = { attention: null, review: { ...review, ended: 'merged' as const } };
    expect(statusText({ state: 'idle', ...merged })).toBe('Done · Merged');
    expect(
      statusText({ state: 'ended', attention: null, review: { ...review, ended: 'closed' } }),
    ).toBe('Done · Closed');
    expect(statusText({ state: 'working', ...merged })).toBe('Working');
    expect(statusText({ state: 'needs_you', ...merged, attention: '1 new comment' })).toBe(
      '1 new comment',
    );
    expect(statusText({ state: 'idle', attention: null, review })).toBe('Idle');
  });

  it('shows the state of a session that works again, or waits for the owner', () => {
    expect(isDone({ state: 'working', done })).toBe(false);
    expect(isDone({ state: 'idle', done: null })).toBe(false);
    expect(isDone({ state: 'idle' })).toBe(false);
    expect(statusText({ state: 'working', attention: null, done })).toBe('Working');
    expect(statusText({ state: 'needs_you', attention: 'New review', done })).toBe('New review');
  });
});
