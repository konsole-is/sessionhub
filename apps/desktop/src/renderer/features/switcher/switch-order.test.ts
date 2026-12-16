import { describe, expect, it } from 'vitest';
import { switchOrder } from './switch-order.ts';

describe('switchOrder', () => {
  it('follows the sidebar from the open session and wraps to the top', () => {
    expect(switchOrder(['a', 'b', 'c', 'd'], 'c')).toEqual(['c', 'd', 'a', 'b']);
  });

  it('starts at the top when no session is open, or the open one is not active', () => {
    expect(switchOrder(['a', 'b'], null)).toEqual(['a', 'b']);
    expect(switchOrder(['a', 'b'], 'gone')).toEqual(['a', 'b']);
  });
});
