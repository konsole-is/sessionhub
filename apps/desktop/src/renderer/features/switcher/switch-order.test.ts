import { describe, expect, it } from 'vitest';
import { switchOrder } from './switch-order.ts';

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
