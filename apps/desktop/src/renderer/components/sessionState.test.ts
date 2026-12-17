import { describe, expect, it } from 'vitest';
import { isDone, statusText } from './sessionState.ts';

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

  it('shows the state otherwise', () => {
    expect(statusText({ state: 'needs_you', attention: null })).toBe('Needs you');
    expect(statusText({ state: 'working', attention: 'stale text' })).toBe('Working');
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

  it('shows the state of a session that works again, or waits for the owner', () => {
    expect(isDone({ state: 'working', done })).toBe(false);
    expect(isDone({ state: 'idle', done: null })).toBe(false);
    expect(isDone({ state: 'idle' })).toBe(false);
    expect(statusText({ state: 'working', attention: null, done })).toBe('Working');
    expect(statusText({ state: 'needs_you', attention: 'New review', done })).toBe('New review');
  });
});
