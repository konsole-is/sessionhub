import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { windowsLacks } from '../../../../test/platform.ts';
import { openTarget } from './open-path.ts';

const openAction = (path: string) => openTarget(path)?.action ?? 'missing';

const dir = mkdtempSync(join(tmpdir(), 'sessionhub-open-'));

function file(name: string, mode = 0o644, content: string | Buffer = 'content'): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  chmodSync(path, mode);
  return path;
}

function folder(name: string): string {
  const path = join(dir, name);
  mkdirSync(path);
  return path;
}

describe('openAction', () => {
  it('opens plain documents, images and data files, and a plain folder', () => {
    for (const name of ['report.md', 'Notes.PDF', 'chart.png', 'data.json', 'clip.mp4'])
      expect(openAction(file(name))).toBe('open');
    expect(openAction(folder('results'))).toBe('open');
  });

  it.skipIf(windowsLacks('file modes'))(
    'reveals a file with an execute bit, even with a plain extension',
    () => {
      expect(openAction(file('build', 0o755))).toBe('reveal');
      expect(openAction(file('notes.txt', 0o755))).toBe('reveal');
    },
  );

  it('reveals each file type that it does not know as plain', () => {
    for (const name of [
      'start.desktop',
      'run.command',
      'setup.sh',
      'link.fileloc',
      'page.webloc',
      'site.inetloc',
      'setup.exe',
      'setup.msi',
      'run.bat',
      'app.lnk',
      'app.flatpakref',
      'app.deb',
      'tool.py',
      'page.html',
      'page.htm',
      'image.svg',
      'feed.xml',
      'book.epub',
      'README',
    ])
      expect(openAction(file(name))).toBe('reveal');
  });

  it('reveals a plain file whose content starts with <, after a BOM and white space', () => {
    expect(openAction(file('page.txt', 0o644, '<!DOCTYPE html><script></script>'))).toBe('reveal');
    expect(openAction(file('bom.txt', 0o644, '\uFEFF\n  <html></html>'))).toBe('reveal');
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(' <html>', 'utf16le')]);
    expect(openAction(file('wide.txt', 0o644, utf16))).toBe('reveal');
    const big = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('\0<\0h\0', 'latin1')]);
    expect(openAction(file('big.txt', 0o644, big))).toBe('reveal');
    expect(openAction(file('empty.txt', 0o644, ''))).toBe('open');
    expect(openAction(file('math.txt', 0o644, '1 < 2'))).toBe('open');
  });

  it('reveals a folder with an extension, such as an app bundle', () => {
    expect(openAction(folder('Widgets.app'))).toBe('reveal');
    expect(openAction(folder('Widgets.prefPane'))).toBe('reveal');
  });

  it('judges a symlink by the path that it names', () => {
    const link = join(dir, 'calc-link');
    symlinkSync(folder('Calc.app'), link);
    expect(openAction(link)).toBe('reveal');
    const docLink = join(dir, 'doc-link.app');
    const doc = file('plain.md');
    symlinkSync(doc, docLink);
    expect(openTarget(docLink)).toEqual({ action: 'open', path: realpathSync(doc) });
  });

  it('reports a path that does not exist', () => {
    expect(openAction(join(dir, 'gone.txt'))).toBe('missing');
  });
});
