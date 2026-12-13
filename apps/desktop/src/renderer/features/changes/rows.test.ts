import { describe, expect, it } from 'vitest';
import type { Hunk } from '@sessionhub/protocol';
import { diffRows, fileRows, gapKey, splitLines } from './rows.ts';

const hunk = (
  newStart: number,
  oldStart: number,
  lines: Array<['add' | 'del' | 'ctx', string]>,
  context = '',
): Hunk => {
  let oldNo = oldStart;
  let newNo = newStart;
  const mapped = lines.map(([kind, text]) => ({
    kind,
    text,
    oldNo: kind === 'add' ? null : oldNo++,
    newNo: kind === 'del' ? null : newNo++,
  }));
  return {
    context,
    oldStart,
    newStart,
    oldLines: mapped.filter((line) => line.kind !== 'add').length,
    newLines: mapped.filter((line) => line.kind !== 'del').length,
    lines: mapped,
  };
};

const file = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
const hunks = [
  hunk(
    3,
    3,
    [
      ['ctx', 'line 3'],
      ['add', 'line 4'],
      ['ctx', 'line 5'],
    ],
    'import (',
  ),
  hunk(
    10,
    9,
    [
      ['ctx', 'line 10'],
      ['del', 'old'],
      ['ctx', 'line 11'],
    ],
    'func restore() {',
  ),
];

describe('diffRows', () => {
  it('puts a gap between hunks, named after the function of the next hunk', () => {
    const rows = diffRows(hunks, null);
    expect(rows.filter((row) => row.kind === 'gap')).toEqual([
      { kind: 'gap', from: 6, to: 9, context: 'func restore() {' },
    ]);
  });

  it('adds gaps before the first and after the last hunk when the file is known', () => {
    const gaps = diffRows(hunks, file).filter((row) => row.kind === 'gap');
    expect(gaps.map((row) => row.kind === 'gap' && [row.from, row.to])).toEqual([
      [1, 2],
      [6, 9],
      [12, 20],
    ]);
  });

  it('shows the lines of an expanded gap with old and new line numbers', () => {
    const rows = diffRows(hunks, file, new Set([gapKey(6, 9)]));
    const shown = rows.filter(
      (row) => row.kind === 'line' && row.newNo !== null && row.newNo >= 6 && row.newNo <= 9,
    );
    expect(shown).toEqual([
      { kind: 'line', type: 'ctx', oldNo: 5, newNo: 6, text: 'line 6' },
      { kind: 'line', type: 'ctx', oldNo: 6, newNo: 7, text: 'line 7' },
      { kind: 'line', type: 'ctx', oldNo: 7, newNo: 8, text: 'line 8' },
      { kind: 'line', type: 'ctx', oldNo: 8, newNo: 9, text: 'line 9' },
    ]);
  });

  it('shows no gap between hunks that touch', () => {
    const touching = [hunk(1, 1, [['add', 'a']]), hunk(2, 1, [['add', 'b']])];
    expect(diffRows(touching, null).every((row) => row.kind === 'line')).toBe(true);
  });

  it('returns no rows for a file without hunks', () => {
    expect(diffRows([], file)).toEqual([]);
  });
});

describe('fileRows and splitLines', () => {
  it('numbers every line of a file and ignores the final new line', () => {
    expect(fileRows(splitLines('a\nb\n'))).toEqual([
      { kind: 'line', type: 'ctx', oldNo: null, newNo: 1, text: 'a' },
      { kind: 'line', type: 'ctx', oldNo: null, newNo: 2, text: 'b' },
    ]);
  });
});
