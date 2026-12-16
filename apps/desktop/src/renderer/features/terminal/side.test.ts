import { describe, expect, it } from 'vitest';
import { otherSide, shownSide, type Side } from './side.ts';

describe('shownSide', () => {
  it.each<[string, Side | null, number, boolean, Side | null]>([
    ['nothing without shells or phases', null, 0, false, null],
    ['the phases when no shell is open', null, 0, true, 'phases'],
    ['the phases when no shell is open, whatever the choice', 'shells', 0, true, 'phases'],
    ['the shells when there are no phases', null, 2, false, 'shells'],
    ['the shells when there are no phases, whatever the choice', 'phases', 2, false, 'shells'],
    ['the shells when nothing was chosen and both exist', null, 2, true, 'shells'],
    ['the phases when they were chosen and both exist', 'phases', 2, true, 'phases'],
    ['the shells when they were chosen and both exist', 'shells', 2, true, 'shells'],
  ])('shows %s', (_, chosen, shells, hasPhases, shown) => {
    expect(shownSide(chosen, shells, hasPhases)).toBe(shown);
  });
});

describe('otherSide', () => {
  it('gives the side that the column does not show', () => {
    expect(otherSide('phases')).toBe('shells');
    expect(otherSide('shells')).toBe('phases');
  });
});
