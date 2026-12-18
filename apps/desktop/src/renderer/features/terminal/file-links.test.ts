import { describe, expect, it } from 'vitest';
import { cellText, findPaths, pathOfFileUrl, type CellLine } from './file-links.ts';

/** The paths and lines that findPaths finds, without the indexes. */
const paths = (text: string) => findPaths(text).map(({ path, line }) => ({ path, line }));

describe('findPaths', () => {
  it('finds a relative path with a line, and gives the indexes of the whole match', () => {
    const text = 'see src/a.ts:42 now';
    expect(findPaths(text)).toEqual([{ start: 4, end: 15, path: 'src/a.ts', line: 42 }]);
    expect(text.slice(4, 15)).toBe('src/a.ts:42');
  });

  it('reads the line of line:column, and leaves out the punctuation after it', () => {
    expect(findPaths('at src/a.ts:42:7, then')).toEqual([
      { start: 3, end: 16, path: 'src/a.ts', line: 42 },
    ]);
  });

  it('finds a path without a line', () => {
    expect(paths('Edited apps/desktop/src/main/index.ts')).toEqual([
      { path: 'apps/desktop/src/main/index.ts', line: null },
    ]);
  });

  it('finds absolute paths, and paths that start with ./', () => {
    expect(paths('/home/me/x.md and ./b/c.tsx')).toEqual([
      { path: '/home/me/x.md', line: null },
      { path: './b/c.tsx', line: null },
    ]);
  });

  it('finds a file name with an extension and no folder', () => {
    expect(paths('Read README.md')).toEqual([{ path: 'README.md', line: null }]);
  });

  it('leaves out the quotes, backticks and brackets around a path', () => {
    expect(paths('`src/a.ts` (src/b.ts) "src/c.ts" \'src/d.ts\' [src/e.ts]')).toEqual(
      ['a', 'b', 'c', 'd', 'e'].map((name) => ({ path: `src/${name}.ts`, line: null })),
    );
  });

  it('leaves out a full stop at the end of a sentence', () => {
    expect(paths('I changed src/a.ts.')).toEqual([{ path: 'src/a.ts', line: null }]);
  });

  it('needs a folder for a name without an extension', () => {
    expect(paths('Makefile')).toEqual([]);
    expect(paths('apps/Makefile')).toEqual([{ path: 'apps/Makefile', line: null }]);
  });

  it('does not take version numbers, abbreviations or web addresses for paths', () => {
    expect(paths('1.2.3 v2.0 e.g. https://x.io/a.ts and/or 3/4')).toEqual([
      { path: 'and/or', line: null },
    ]);
  });

  it('finds no path in plain words', () => {
    expect(findPaths('Running the tests now')).toEqual([]);
  });
});

describe('pathOfFileUrl', () => {
  it('reads the path of a file URL', () => {
    expect(pathOfFileUrl('file:///home/me/a.ts')).toEqual({ path: '/home/me/a.ts', line: null });
  });

  it('reads a line from #L or from :line', () => {
    expect(pathOfFileUrl('file:///a/b.ts#L3')).toEqual({ path: '/a/b.ts', line: 3 });
    expect(pathOfFileUrl('file:///a/b.ts:12')).toEqual({ path: '/a/b.ts', line: 12 });
  });

  it('decodes the escaped characters of the path', () => {
    expect(pathOfFileUrl('file:///a/my%20file.ts')).toEqual({ path: '/a/my file.ts', line: null });
  });

  it('gives null for another scheme, or a file URL of another host', () => {
    expect(pathOfFileUrl('https://x.io/a.ts')).toBeNull();
    expect(pathOfFileUrl('file://server/a.ts')).toBeNull();
  });
});

/**
 * A terminal line of `cells`: a string per cell, '' for the second cell of a wide character,
 * and null for a cell that nothing was written to.
 */
const cellLine = (cells: Array<string | null>): CellLine => ({
  length: cells.length,
  getCell: (x) => {
    const chars = cells[x];
    if (chars === undefined) return undefined;
    const wide = cells[x + 1] === '' && !!chars;
    return { getChars: () => chars ?? '', getWidth: () => (chars === '' ? 0 : wide ? 2 : 1) };
  },
});

describe('cellText', () => {
  it('maps each character to its cell, also after a wide character', () => {
    const { text, cells } = cellText(cellLine(['界', '', ' ', 'a', '.', 't', 's']));
    expect(text).toBe('界 a.ts');
    expect(cells).toEqual([0, 2, 3, 4, 5, 6, 7]);
  });

  it('reads an empty cell as a space', () => {
    expect(cellText(cellLine(['a', ' ', 'b'])).text).toBe('a b');
    expect(cellText(cellLine(['a', null, 'b'])).text).toBe('a b');
  });
});

describe('paths on Windows', () => {
  it('finds paths with a drive and with either slash, with their line', () => {
    const text = 'C:\\repo\\src\\a.ts:42:7 and src\\b.ts, D:/x/c.ts.';
    expect(findPaths(text, true).map(({ path, line }) => [path, line])).toEqual([
      ['C:\\repo\\src\\a.ts', 42],
      ['src\\b.ts', null],
      ['D:/x/c.ts', null],
    ]);
    expect(findPaths('see https://x.io/a.ts', true)).toEqual([]);
  });

  it('finds a path on a network share, and no text with doubled backslashes', () => {
    const text = '\\\\server\\share\\repo\\src\\a.ts:12';
    expect(findPaths(text, true)).toEqual([
      { start: 0, end: text.length, path: '\\\\server\\share\\repo\\src\\a.ts', line: 12 },
    ]);
    expect(findPaths('\\\\\\\\server\\\\share\\\\a.ts //x.io/a.ts', true)).toEqual([]);
  });

  it('opens a file URL with a drive', () => {
    expect(pathOfFileUrl('file:///C:/my%20repo/a.ts#L3')).toEqual({
      path: 'C:/my repo/a.ts',
      line: 3,
    });
  });
});
