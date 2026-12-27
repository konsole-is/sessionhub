import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isBelow,
  leadsToOtherShare,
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

describe('leadsToOtherShare', () => {
  const folders = ['C:\\repo', '\\\\files\\team\\MyRepository'];
  const leads = (path: string, links: Record<string, string> = {}) =>
    leadsToOtherShare(path, folders, 'win32', (name) => links[name] ?? null);

  it('holds for a share that no folder is on, on Windows only', () => {
    expect(leads('\\\\other\\team\\a.ts')).toBe(true);
    expect(leads('\\\\files\\private\\a.ts')).toBe(true);
    expect(leads('C:\\other\\a.ts')).toBe(false);
    expect(leadsToOtherShare('//other/team/a.ts', folders, 'linux')).toBe(false);
  });

  it('does not hold for another name of a folder on the same share', () => {
    expect(leads('\\\\FILES\\team\\MYREPO~1\\src\\a.ts')).toBe(false);
  });

  it.each(['\\\\?\\UNC\\', '\\\\.\\UNC\\', '\\\\?\\unc\\'])(
    'tells two shares apart in a name that starts with %s',
    (prefix) => {
      const trusted = [`${prefix}files\\team\\copies`];
      const links: Record<string, string> = {
        [`${prefix}files\\team\\copies\\alias`]: `${prefix}other\\team`,
        [`${prefix}files\\team\\copies\\up`]: '..\\..\\..\\other\\team',
        [`${prefix}files\\team\\copies\\near`]: '..\\src',
        [`${prefix}files\\team\\copies\\dots`]: `${prefix}other\\team\\..\\..\\files\\team`,
      };
      const leadsAway = (path: string) =>
        leadsToOtherShare(path, trusted, 'win32', (name) => links[name] ?? null);
      expect(leadsAway(`${prefix}files\\team\\copies\\a.md`)).toBe(false);
      expect(leadsAway('\\\\files\\team\\copies\\a.md')).toBe(false);
      expect(leadsAway(`${prefix}other\\team\\a.md`)).toBe(true);
      expect(leadsAway(`${prefix}files\\private\\a.md`)).toBe(true);
      expect(leadsAway(`${prefix}files\\team\\copies\\alias\\a.md`)).toBe(true);
      expect(leadsAway(`${prefix}files\\team\\copies\\up\\a.md`)).toBe(true);
      expect(leadsAway(`${prefix}files\\team\\copies\\near\\a.md`)).toBe(false);
      expect(leadsAway(`${prefix}files\\team\\copies\\dots\\a.md`)).toBe(true);
      expect(leadsAway(`${prefix}other`)).toBe(true);
    },
  );

  it.each([
    '\\\\?\\UNC\\other\\team\\..\\..\\files\\team\\a.md',
    '\\\\?\\UNC\\files\\team\\..\\..\\other\\team\\a.md',
    '\\\\.\\UNC\\other\\team\\..\\..\\files\\team\\a.md',
    '//?/UNC/other/team/../../files/team/a.md',
    '\\\\?\\UNC\\.\\files\\team\\a.md',
  ])('holds for the long name %s, which has more than one reading, and reads nothing', (path) => {
    const read: string[] = [];
    const readLink = (name: string) => (read.push(name), null);
    expect(leadsToOtherShare(path, folders, 'win32', readLink)).toBe(true);
    expect(read).toEqual([]);
  });

  it.each(['\\\\?\\D:\\', '\\\\.\\d:\\', '\\\\?\\Volume{0a1b2c3d-0000-4e5f-8a9b-0c1d2e3f4a5b}\\'])(
    'does not hold for the local name %s, but follows its links',
    (root) => {
      const links = { [`${root}docs\\alias`]: '\\\\other\\team', [`${root}docs\\near`]: '..\\src' };
      expect(leads(`${root}docs\\chart.png`, links)).toBe(false);
      expect(leads(`${root}docs\\near\\chart.png`, links)).toBe(false);
      expect(leads(`${root}docs\\alias\\chart.png`, links)).toBe(true);
      expect(leads(`${root}..\\UNC\\other\\team\\chart.png`)).toBe(true);
    },
  );

  it.each(['\\\\?\\GLOBALROOT\\Device\\Mup\\other\\team', '\\\\.\\pipe\\name', '\\\\?\\C:x\\a.md'])(
    'holds for the device name %s',
    (path) => expect(leads(path)).toBe(true),
  );

  it('does not hold for a usual name with dots on a share that holds a folder', () => {
    expect(leads('\\\\files\\team\\MyRepository\\..\\a.b\\..c.md')).toBe(false);
    expect(leads('\\\\?\\UNC\\files\\team\\MyRepository\\.git\\..c.md')).toBe(false);
  });

  it('holds for a link to another share, and does not look at anything on that share', () => {
    const links: Record<string, string> = {
      'C:\\repo\\alias': '\\\\other\\team',
      'C:\\repo\\src\\near': '..\\alias',
      'C:\\repo\\inside': 'C:\\repo\\src',
    };
    const read: string[] = [];
    const readLink = (name: string) => {
      read.push(name);
      return links[name] ?? null;
    };
    expect(leadsToOtherShare('C:\\repo\\alias\\a.ts', folders, 'win32', readLink)).toBe(true);
    expect(leadsToOtherShare('C:\\repo\\src\\near\\a.ts', folders, 'win32', readLink)).toBe(true);
    expect(read.filter((name) => name.startsWith('\\\\'))).toEqual([]);
    expect(leadsToOtherShare('C:\\repo\\inside\\a.ts', folders, 'win32', readLink)).toBe(false);
  });

  it('holds for a link to another share before a name that looks like a drive', () => {
    const links = { 'C:\\repo\\alias': '\\\\other\\team' };
    expect(leads('C:\\repo\\alias\\D:stream', links)).toBe(true);
    expect(leads('C:\\repo\\alias\\src\\D:a.ts', links)).toBe(true);
  });

  it('holds for a link to a device name, which can also lead to a share', () => {
    const target = '\\??\\GLOBALROOT\\Device\\Mup\\other\\team';
    expect(leads('C:\\repo\\alias\\a.ts', { 'C:\\repo\\alias': target })).toBe(true);
  });

  it('holds for links that make a ring', () => {
    expect(leads('C:\\repo\\a', { 'C:\\repo\\a': 'b', 'C:\\repo\\b': 'a' })).toBe(true);
  });

  it.runIf(process.platform === 'win32')('reads the links of the disk, on Windows', () => {
    const dir = realPath(mkdtempSync(join(tmpdir(), 'sessionhub-folders-')));
    symlinkSync('\\\\other.invalid\\team', join(dir, 'alias'), 'dir');
    expect(leadsToOtherShare(join(dir, 'alias', 'a.ts'), [dir])).toBe(true);
    expect(leadsToOtherShare(join(dir, 'a.ts'), [dir])).toBe(false);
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
