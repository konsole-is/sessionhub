import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isBelow,
  isOnOtherShare,
  isWithin,
  pathFromGit,
  pathInRepository,
  realPath,
  realPathOrNull,
  realPathOrSame,
} from './folders.ts';

describe('isWithin and isBelow', () => {
  it.each([
    ['linux', '/a', '/a/b', true],
    ['linux', '/a/', '/a/b', true],
    ['linux', '/', '/a', true],
    ['linux', '/a', '/ab', false],
    ['linux', '/a', '/a/..b', true],
    ['linux', '/a', '/a/../b', false],
    ['linux', '/a', '/', false],
    ['linux', '/a', '/A/b', false],
    ['linux', '/a\\b', '/a/b', false],
    ['win32', 'C:\\a', 'C:\\a\\b', true],
    ['win32', 'C:\\a', 'c:\\A\\b', true],
    ['win32', 'C:\\a', 'C:/a/b', true],
    ['win32', 'C:\\', 'C:\\a', true],
    ['win32', 'C:\\a', 'C:\\ab', false],
    ['win32', 'C:\\a', 'C:\\a\\..b', true],
    ['win32', 'C:\\a', 'C:\\a\\..\\b', false],
    ['win32', 'C:\\a', 'D:\\a\\b', false],
    ['win32', 'C:\\a', '\\\\server\\share\\a\\b', false],
    ['win32', '\\\\server\\share\\a', '\\\\SERVER\\share\\a\\b', true],
    ['win32', '\\\\server\\share\\a', '\\\\server\\other\\a\\b', false],
  ] as const)('on %s, %s holds %s: %s', (platform, root, path, inside) => {
    expect(isWithin(root, path, platform)).toBe(inside);
    expect(isBelow(root, path, platform)).toBe(inside);
  });

  it.each([
    ['linux', '/a', '/a'],
    ['linux', '/a', '/a/'],
    ['win32', 'C:\\a', 'c:\\A\\'],
  ] as const)('on %s, %s is within, not below, %s', (platform, root, path) => {
    expect(isWithin(root, path, platform)).toBe(true);
    expect(isBelow(root, path, platform)).toBe(false);
  });
});

describe('pathFromGit', () => {
  it('gives the Windows form of a path on Windows only', () => {
    expect(pathFromGit('c:/Users/jon/my repo', 'win32')).toBe('C:\\Users\\jon\\my repo');
    expect(pathFromGit('//server/share/repo', 'win32')).toBe('\\\\server\\share\\repo');
    expect(pathFromGit('/home/jon/a\\b', 'linux')).toBe('/home/jon/a\\b');
  });
});

describe('isOnOtherShare', () => {
  it('holds for a share that no folder is on, on Windows only', () => {
    const folders = ['C:\\repo', '\\\\files\\team\\repo'];
    expect(isOnOtherShare('\\\\other\\team\\a.ts', folders, 'win32')).toBe(true);
    expect(isOnOtherShare('\\\\files\\team\\repo\\a.ts', folders, 'win32')).toBe(false);
    expect(isOnOtherShare('C:\\other\\a.ts', folders, 'win32')).toBe(false);
    expect(isOnOtherShare('//other/a.ts', folders, 'linux')).toBe(false);
  });
});

describe('pathInRepository', () => {
  it('has / on every system', () => {
    expect(pathInRepository('C:\\repo', 'c:\\Repo\\src\\a b.ts', 'win32')).toBe('src/a b.ts');
    expect(pathInRepository('/repo', '/repo/src/a\\b.ts', 'linux')).toBe('src/a\\b.ts');
  });
});

describe('realPath', () => {
  it('names a folder the same way through a link', () => {
    const dir = realPath(mkdtempSync(join(tmpdir(), 'sessionhub-folders-')));
    mkdirSync(join(dir, 'Real'));
    // A junction needs no extra rights on Windows. Other systems ignore the type.
    symlinkSync(join(dir, 'Real'), join(dir, 'link'), 'junction');
    expect(realPath(join(dir, 'link'))).toBe(join(dir, 'Real'));
  });

  it.runIf(process.platform === 'win32')('gives the case that the disk has, on Windows', () => {
    const dir = realPath(mkdtempSync(join(tmpdir(), 'sessionhub-folders-')));
    mkdirSync(join(dir, 'Real'));
    expect(realPath(join(dir, 'REAL').toLowerCase())).toBe(join(dir, 'Real'));
  });

  it('gives null or the path itself for a path that does not exist', () => {
    const gone = join(tmpdir(), 'sessionhub-gone');
    expect(() => realPath(gone)).toThrow('ENOENT');
    expect(realPathOrNull(gone)).toBeNull();
    expect(realPathOrSame(gone)).toBe(gone);
  });
});
