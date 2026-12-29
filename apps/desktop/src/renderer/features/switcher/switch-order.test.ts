import { describe, expect, it } from 'vitest';
import { needsYouSwitchOrder, switchOrder } from './switch-order.ts';

describe('switchOrder', () => {
  it('follows the sidebar from the open session and wraps to the top', () => {
    expect(switchOrder(['a', 'b', 'c', 'd'], 'c')).toEqual(['c', 'd', 'a', 'b']);
  });

  it('starts at the top when no session is open', () => {
    expect(switchOrder(['a', 'b'], null)).toEqual(['a', 'b']);
  });

  it('puts an open session that is not in the list first, so Ctrl+Tab marks the top row', () => {
    expect(switchOrder(['a', 'b'], 'hidden')).toEqual(['hidden', 'a', 'b']);
    expect(switchOrder(['a'], 'hidden')).toEqual(['hidden', 'a']);
  });
});

describe('needsYouSwitchOrder', () => {
  it('starts at the open session when that one needs the owner', () => {
    expect(needsYouSwitchOrder(['a', 'b', 'c'], 'b')).toEqual(['b', 'c', 'a']);
  });

  it('starts at the top when the open session does not need the owner, or none is open', () => {
    expect(needsYouSwitchOrder(['a', 'b'], 'other')).toEqual(['a', 'b']);
    expect(needsYouSwitchOrder(['a', 'b'], null)).toEqual(['a', 'b']);
  });
});
