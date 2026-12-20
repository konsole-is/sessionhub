import { describe, expect, it } from 'vitest';
import { nextSide, shownSide, sidesOf, type Side } from './side.ts';

describe('sidesOf', () => {
  it.each<[string, Parameters<typeof sidesOf>[0], Side[]]>([
    [
      'activity and worktrees from the start',
      { phases: false, artifacts: 0, shells: 0 },
      ['activity', 'worktrees'],
    ],
    [
      'the activity beside the phases',
      { phases: true, artifacts: 0, shells: 0 },
      ['phases', 'activity', 'worktrees'],
    ],
    [
      'the activity beside the artifacts',
      { phases: false, artifacts: 2, shells: 0 },
      ['artifacts', 'activity', 'worktrees'],
    ],
    [
      'the activity beside the shells',
      { phases: false, artifacts: 0, shells: 1 },
      ['activity', 'worktrees', 'shells'],
    ],
    [
      'every side, in the order of the tabs',
      { phases: true, artifacts: 1, shells: 1 },
      ['phases', 'artifacts', 'activity', 'worktrees', 'shells'],
    ],
  ])('offers %s', (_, content, sides) => {
    expect(sidesOf(content)).toEqual(sides);
  });
});

describe('shownSide', () => {
  const all: Side[] = ['phases', 'artifacts', 'activity', 'shells'];
  it.each<[string, Side | null, Side[], Side | null]>([
    ['nothing without a side', 'shells', [], null],
    ['the shells before a choice', null, all, 'shells'],
    [
      'the phases before a choice, without shells',
      null,
      ['phases', 'artifacts', 'activity'],
      'phases',
    ],
    [
      'the artifacts before a choice, without shells and phases',
      null,
      ['artifacts', 'activity'],
      'artifacts',
    ],
    ['the side that was chosen', 'activity', all, 'activity'],
    ['the default when the chosen side is gone', 'shells', ['phases', 'activity'], 'phases'],
  ])('shows %s', (_, chosen, sides, shown) => {
    expect(shownSide(chosen, sides)).toBe(shown);
  });
});

describe('nextSide', () => {
  it('goes to the tab on the right, and from the last to the first', () => {
    const sides: Side[] = ['phases', 'activity', 'shells'];
    expect(nextSide('phases', sides)).toBe('activity');
    expect(nextSide('activity', sides)).toBe('shells');
    expect(nextSide('shells', sides)).toBe('phases');
  });
});
