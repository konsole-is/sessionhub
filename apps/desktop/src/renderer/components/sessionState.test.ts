import { describe, expect, it } from 'vitest';
import { statusText } from './sessionState.ts';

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
