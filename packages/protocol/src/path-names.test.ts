import { describe, expect, it } from 'vitest';
import { folderName, isWindowsPath, pathBelow, splitPath } from './path-names.ts';

describe('path names', () => {
  it.each([
    ['/home/jon/repo', '/home/jon', 'repo'],
    ['/home/jon/repo/', '/home/jon', 'repo'],
    ['/repo', '', 'repo'],
    ['~/repo', '~', 'repo'],
    ['repo', '', 'repo'],
    ['/home/a\\b', '/home', 'a\\b'],
    ['C:\\Users\\jon\\my repo', 'C:\\Users\\jon', 'my repo'],
    ['C:\\repo\\', 'C:', 'repo'],
    ['C:/Users/jon\\repo', 'C:/Users/jon', 'repo'],
    ['\\\\server\\share\\repo', '\\\\server\\share', 'repo'],
  ])('splits %s', (path, parent, name) => {
    expect(splitPath(path)).toEqual({ parent, name });
    expect(folderName(path)).toBe(name);
  });

  it('gives the path itself when it has no name', () => {
    expect(folderName('/')).toBe('/');
  });

  it.each([
    ['/repo', '/repo/src/a.ts', 'src/a.ts'],
    ['/repo', '/repository/a.ts', null],
    ['/repo', '/Repo/a.ts', null],
    ['C:\\repo', 'c:/Repo/src\\A.ts', 'src/A.ts'],
    ['C:\\repo', 'C:\\repository\\a.ts', null],
    ['C:\\repo', 'src\\a.ts', null],
    ['\\\\files\\team\\repo', '//files/team/repo/a.ts', 'a.ts'],
  ])('finds the path below %s of %s', (root, path, below) => {
    expect(pathBelow(root, path)).toBe(below);
  });

  it('takes only absolute paths for Windows paths', () => {
    expect(['C:\\a', 'c:/a', '\\\\s\\a', '//s/a'].map(isWindowsPath)).toEqual(Array(4).fill(true));
    expect(['/a', 'a\\b', 'C:', 'https://x.io'].map(isWindowsPath)).toEqual(Array(4).fill(false));
  });
});
