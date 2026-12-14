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

  it('numbers the old lines after a hunk that only adds lines', () => {
    // @@ -3,0 +4,2 @@ adds two lines after old line 3.
    const added: Hunk = {
      context: '',
      oldStart: 3,
      oldLines: 0,
      newStart: 4,
      newLines: 2,
      lines: [
        { kind: 'add', text: 'line 4', oldNo: null, newNo: 4 },
        { kind: 'add', text: 'line 5', oldNo: null, newNo: 5 },
      ],
    };
    const rows = diffRows([added], file.slice(0, 12), new Set([gapKey(6, 12)]));
    expect(rows.find((row) => row.kind === 'line' && row.newNo === 6)).toMatchObject({
      oldNo: 4,
    });
  });

  it('numbers the old lines after a hunk that only deletes lines', () => {
    // @@ -5,2 +4,0 @@ deletes old lines 5 and 6, after new line 4.
    const deleted: Hunk = {
      context: '',
      oldStart: 5,
      oldLines: 2,
      newStart: 4,
      newLines: 0,
      lines: [
        { kind: 'del', text: 'old 5', oldNo: 5, newNo: null },
        { kind: 'del', text: 'old 6', oldNo: 6, newNo: null },
      ],
    };
    const rows = diffRows([deleted], file.slice(0, 8), new Set([gapKey(1, 4), gapKey(5, 8)]));
    const oldOf = (newNo: number) => rows.find((row) => row.kind === 'line' && row.newNo === newNo);
    expect(oldOf(4)).toMatchObject({ oldNo: 4 });
    expect(oldOf(5)).toMatchObject({ oldNo: 7 });
  });

  it('shows the lines of a gap that holds a kept line', () => {
    const rows = diffRows(hunks, file, new Set(), { from: 8, to: 8 });
    expect(
      rows.filter((row) => row.kind === 'gap').map((row) => row.kind === 'gap' && row.from),
    ).toEqual([1, 12]);
    expect(rows.some((row) => row.kind === 'line' && row.newNo === 8)).toBe(true);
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
