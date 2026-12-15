import { describe, expect, it } from 'vitest';
import { markOpened, switchOrder } from './switch-order.ts';

describe('switchOrder', () => {
  it('starts at the open session, then the most recently opened ones', () => {
    expect(switchOrder(['b', 'a', 'c'], ['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c']);
  });

  it('puts the sessions never opened last, in the order of the sidebar', () => {
    expect(switchOrder(['a'], ['c', 'a', 'd'], 'a')).toEqual(['a', 'c', 'd']);
  });

  it('leaves out a session that is no longer active', () => {
    expect(switchOrder(['a', 'gone', 'b'], ['a', 'b'], 'a')).toEqual(['a', 'b']);
  });

  it('starts at the first active session when none is open', () => {
    expect(switchOrder([], ['a', 'b'], null)).toEqual(['a', 'b']);
  });
});

describe('markOpened', () => {
  it('moves the session to the front, once', () => {
    expect(markOpened(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b']);
    expect(markOpened([], 'a')).toEqual(['a']);
  });
});
