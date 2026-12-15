import { describe, expect, it } from 'vitest';
import { placeShells, selectShell, type Placement } from './placement.ts';

const shells = (placement: Placement) => placement.map((column) => column.shells);
const actives = (placement: Placement) => placement.map((column) => column.active);

/** Opens the shells one at a time, as the daemon reports them. */
function openInOrder(ids: string[], maxColumns: number): Placement {
  let placement: Placement = [];
  for (let count = 1; count <= ids.length; count++)
    placement = placeShells(placement, ids.slice(0, count), maxColumns);
  return placement;
}

describe('placeShells', () => {
  it('fills empty columns first, then adds tabs to the columns in turn', () => {
    const three = openInOrder(['s1', 's2', 's3'], 2);
    expect(shells(three)).toEqual([['s1', 's3'], ['s2']]);
    const four = placeShells(three, ['s1', 's2', 's3', 's4'], 2);
    expect(shells(four)).toEqual([
      ['s1', 's3'],
      ['s2', 's4'],
    ]);
  });

  it('shows a new shell as the open tab of its column', () => {
    expect(actives(openInOrder(['s1', 's2', 's3'], 2))).toEqual(['s3', 's2']);
  });

  it('places the shells that open together in turn', () => {
    expect(shells(placeShells([], ['s1', 's2', 's3', 's4', 's5'], 2))).toEqual([
      ['s1', 's3', 's5'],
      ['s2', 's4'],
    ]);
  });

  it('keeps one column per shell up to the maximum', () => {
    expect(shells(openInOrder(['s1', 's2', 's3'], 4))).toEqual([['s1'], ['s2'], ['s3']]);
  });

  it('removes a column whose last shell closed, and moves no other shell', () => {
    const four = openInOrder(['s1', 's2', 's3', 's4'], 2);
    const closed = placeShells(four, ['s1', 's3'], 2);
    expect(shells(closed)).toEqual([['s1', 's3']]);
    expect(closed[0]!.id).toBe(four[0]!.id);
  });

  it('keeps the place of the columns to the right of a column that went away', () => {
    const three = openInOrder(['s1', 's2', 's3'], 3);
    expect(shells(placeShells(three, ['s1', 's3'], 3))).toEqual([['s1'], ['s3']]);
  });

  it('keeps the open tab of a column when another tab of it closes', () => {
    const placement = selectShell(openInOrder(['s1', 's2', 's3', 's4', 's5'], 2), 's3');
    expect(actives(placeShells(placement, ['s1', 's2', 's3', 's4'], 2))).toEqual(['s3', 's4']);
    expect(actives(placeShells(placement, ['s2', 's3', 's4', 's5'], 2))).toEqual(['s3', 's4']);
  });

  it('opens the next tab when the open tab closes, or the previous one at the end', () => {
    const five = openInOrder(['s1', 's2', 's3', 's4', 's5'], 2);
    const middle = selectShell(five, 's3');
    expect(actives(placeShells(middle, ['s1', 's2', 's4', 's5'], 2))[0]).toBe('s5');
    expect(actives(placeShells(five, ['s1', 's2', 's3', 's4'], 2))[0]).toBe('s3');
  });

  it('moves the shells of removed columns into the remaining columns in turn', () => {
    const three = openInOrder(['s1', 's2', 's3', 's4', 's5', 's6'], 3);
    expect(shells(three)).toEqual([
      ['s1', 's4'],
      ['s2', 's5'],
      ['s3', 's6'],
    ]);
    expect(shells(placeShells(three, ['s1', 's2', 's3', 's4', 's5', 's6'], 1))).toEqual([
      ['s1', 's4', 's2', 's5', 's3', 's6'],
    ]);
    expect(shells(placeShells(three, ['s1', 's2', 's3', 's4', 's5', 's6'], 2))).toEqual([
      ['s1', 's4', 's3'],
      ['s2', 's5', 's6'],
    ]);
  });

  it('keeps the open tab of a column that takes shells from a removed column', () => {
    const three = openInOrder(['s1', 's2', 's3'], 3);
    expect(actives(placeShells(three, ['s1', 's2', 's3'], 1))).toEqual(['s1']);
  });

  it('gives an empty placement when no shell is open', () => {
    expect(placeShells(openInOrder(['s1', 's2'], 2), [], 2)).toEqual([]);
  });

  it('returns the same placement when nothing changed', () => {
    const placement = openInOrder(['s1', 's2', 's3'], 2);
    expect(placeShells(placement, ['s1', 's2', 's3'], 2)).toBe(placement);
  });
});

describe('selectShell', () => {
  it('opens the tab of a shell in its column, and changes no other column', () => {
    const placement = openInOrder(['s1', 's2', 's3', 's4'], 2);
    expect(actives(selectShell(placement, 's1'))).toEqual(['s1', 's4']);
  });

  it('returns the same placement for a shell that is not placed', () => {
    const placement = openInOrder(['s1'], 2);
    expect(selectShell(placement, 's9')).toBe(placement);
  });
});

describe('placeShells column ids', () => {
  it('gives a new column an id of its own when a shell opens again with the same id', () => {
    const two = openInOrder(['s1', 's2', 's3'], 2);
    const reopened = placeShells(placeShells(two, ['s2', 's3'], 2), ['s1', 's2', 's3'], 3);
    const ids = reopened.map((column) => column.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
