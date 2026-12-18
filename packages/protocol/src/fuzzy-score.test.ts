import { describe, expect, it } from 'vitest';
import { fuzzyScore } from './fuzzy-score.ts';

describe('fuzzyScore', () => {
  it('ranks a prefix above a substring above scattered letters', () => {
    const prefix = fuzzyScore('wid', 'widgets')!;
    const inside = fuzzyScore('wid', 'my-widgets')!;
    const scattered = fuzzyScore('wgt', 'widgets')!;
    expect(prefix).toBeGreaterThan(inside);
    expect(inside).toBeGreaterThan(scattered);
  });

  it('returns null when the letters are not in order', () => {
    expect(fuzzyScore('xyz', 'widgets')).toBeNull();
  });
});
