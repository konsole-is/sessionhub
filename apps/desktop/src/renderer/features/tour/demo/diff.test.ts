import { expect, it } from 'vitest';
import { demoFile } from './diff.ts';

it('gives the diff and the new content of a marked source', () => {
  const file = demoFile('src/a.ts', [' one', '-two', '+2', '+2.5', ' three'].join('\n'));
  expect(file.content).toBe('one\n2\n2.5\nthree\n');
  expect(file.diff).toMatchObject({ status: 'modified', additions: 2, deletions: 1 });
  expect(file.diff.hunks).toEqual([
    {
      context: '',
      oldStart: 1,
      oldLines: 3,
      newStart: 1,
      newLines: 4,
      lines: [
        { kind: 'ctx', text: 'one', oldNo: 1, newNo: 1 },
        { kind: 'del', text: 'two', oldNo: 2, newNo: null },
        { kind: 'add', text: '2', oldNo: null, newNo: 2 },
        { kind: 'add', text: '2.5', oldNo: null, newNo: 3 },
        { kind: 'ctx', text: 'three', oldNo: 3, newNo: 4 },
      ],
    },
  ]);
});

it('counts a file with added lines only as new', () => {
  const { diff } = demoFile('src/a.ts', '+one\n+two');
  expect(diff.status).toBe('added');
  expect(diff.hunks[0]).toMatchObject({ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2 });
});
