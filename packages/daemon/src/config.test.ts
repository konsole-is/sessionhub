import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { windowsLacks } from '../../../test/platform.ts';
import { defaultConfig } from '@sessionhub/protocol';
import { expandHome, fillTemplate, literalFolder, loadConfig, saveConfig } from './config.ts';

describe('loadConfig', () => {
  it.each([{ command: 'gemini' }, { command: 'gemini', resume: null, model: '--model {model}' }])(
    'upgrades the stock Gemini profile once and keeps later edits (%j)',
    (gemini) => {
      const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-config-')), 'config.json');
      const other = { command: 'my-agent', extra: 1 };
      writeFileSync(file, JSON.stringify({ agents: { gemini, other }, defaultAgent: 'other' }));
      const config = loadConfig(file);
      expect(config.agents.gemini?.command).toBe('agy --server');
      expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
        defaultAgent: 'other',
        agents: { gemini: { command: 'agy --server' }, other },
      });
      config.agents.gemini = { command: 'gemini', resume: null };
      saveConfig(file, config);
      expect(loadConfig(file).agents.gemini?.command).toBe('gemini');
    },
  );

  it('keeps the launcher profile order when the Gemini upgrade is reloaded', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-config-')), 'config.json');
    const agents = {
      work: { command: 'my-agent' },
      gemini: { command: 'gemini' },
      codex: { command: 'codex' },
    };
    writeFileSync(file, JSON.stringify({ agents }));
    const upgraded = loadConfig(file);
    expect(upgraded.agents.gemini?.command).toBe('agy --server');
    expect(Object.keys(upgraded.agents)).toEqual(Object.keys(agents));
    expect(Object.keys(loadConfig(file).agents)).toEqual(Object.keys(agents));
  });

  it.skipIf(windowsLacks('file modes') || process.getuid?.() === 0)(
    'upgrades the stock Gemini profile in memory when the config folder is read-only',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'sessionhub-config-'));
      const file = join(dir, 'config.json');
      const original = JSON.stringify({ agents: { gemini: { command: 'gemini' } } });
      writeFileSync(file, original);
      chmodSync(dir, 0o555);
      const warning = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      try {
        expect(loadConfig(file).agents.gemini?.command).toBe('agy --server');
        expect(warning).toHaveBeenCalledWith(expect.stringContaining(file));
        expect(readFileSync(file, 'utf8')).toBe(original);
      } finally {
        warning.mockRestore();
        chmodSync(dir, 0o755);
      }
    },
  );

  it.each([
    undefined,
    { command: 'my-gemini' },
    { command: 'gemini', resume: 'restore {id}' },
    { command: 'gemini', model: '-m {model}' },
    { command: 'gemini', defaultModel: 'my-choice' },
    { command: 'gemini', prompt: '{prompt}' },
    { command: 'gemini', extra: 'custom' },
  ])('keeps an edited or removed Gemini profile (%j)', (gemini) => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-config-')), 'config.json');
    const original = JSON.stringify({ agents: { gemini } });
    writeFileSync(file, original);
    expect(loadConfig(file).agents.gemini?.command).toBe(gemini?.command);
    expect(readFileSync(file, 'utf8')).toBe(original);
  });

  it('loads a file whose shortcuts hold a value of the wrong type', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-config-')), 'config.json');
    writeFileSync(file, JSON.stringify({ editor: 'zed {file}', shortcuts: { archive: false } }));
    expect(loadConfig(file)).toMatchObject({ editor: 'zed {file}', shortcuts: { archive: false } });
  });

  it('reads the old terminal.shellColumns setting of a file as terminal.shellRows', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-config-')), 'config.json');
    writeFileSync(file, JSON.stringify({ terminal: { shellColumns: 3 } }));
    expect(loadConfig(file).terminal.shellRows).toBe(3);
  });
});

describe('fillTemplate', () => {
  it('fills placeholders and splits the command into words', () => {
    expect(fillTemplate('code -g {file}:{line}', { file: '/r/a.go', line: '12' })).toEqual([
      'code',
      '-g',
      '/r/a.go:12',
    ]);
  });

  it('keeps a quoted word with spaces as one word', () => {
    expect(fillTemplate('terminator "--working-directory={dir}"', { dir: '/my repo' })).toEqual([
      'terminator',
      '--working-directory=/my repo',
    ]);
  });

  it('keeps a word that is only partly quoted as one word without its quotes', () => {
    expect(
      fillTemplate('kitty --directory="{dir}" --title \'my tab\'', { dir: '/my repo' }),
    ).toEqual(['kitty', '--directory=/my repo', '--title', 'my tab']);
  });

  it('leaves unknown placeholders as they are', () => {
    expect(fillTemplate('edit {nope} {toString}', {})).toEqual(['edit', '{nope}', '{toString}']);
  });
});

describe('expandHome', () => {
  it('replaces a leading tilde only', () => {
    expect(expandHome('~/a', '/home/me')).toBe(join('/home/me/a'));
    expect(expandHome('~', '/home/me')).toBe('/home/me');
    expect(expandHome('/x/~/a', '/home/me')).toBe('/x/~/a');
  });
});

describe('saveConfig', () => {
  it('writes through a symlinked configuration file and keeps the link', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-config-'));
    const real = join(dir, 'dotfiles-config.json');
    const link = join(dir, 'config.json');
    writeFileSync(real, '{}\n');
    symlinkSync(real, link);
    saveConfig(link, { ...defaultConfig(), editor: 'zed {file}' });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(real, 'utf8'))).toMatchObject({ editor: 'zed {file}' });
  });

  it('leaves no temporary file when the rename fails', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-config-'));
    const file = join(dir, 'config.json');
    mkdirSync(file);
    expect(() => saveConfig(file, defaultConfig())).toThrow();
    expect(readdirSync(dir)).toEqual(['config.json']);
  });

  it.skipIf(windowsLacks('file modes'))('keeps the mode of the file', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-config-')), 'config.json');
    writeFileSync(file, '{}\n');
    chmodSync(file, 0o600);
    saveConfig(file, defaultConfig());
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('creates the file that a dangling symlink points to and keeps the link', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-config-'));
    const link = join(dir, 'config.json');
    symlinkSync(join('dotfiles', 'config.json'), link);
    saveConfig(link, defaultConfig());
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(existsSync(join(dir, 'dotfiles', 'config.json'))).toBe(true);
  });
});

describe('literalFolder', () => {
  it.skipIf(process.platform === 'win32')(
    'gives an absolute folder, and none that a shell still changes',
    () => {
      expect(literalFolder('~/work', '/home/jon', 'linux')).toBe('/home/jon/work');
      for (const path of ['$ROOT/work', '/a/`b`', 'work', '/a\\b'])
        expect(literalFolder(path, '/home/jon', 'linux')).toBeNull();
    },
  );

  it('takes backslashes on Windows, and no path without a drive', () => {
    for (const path of ['C:\\Users\\jon\\work', 'C:/Users/jon/work', '/c/Users/jon/work'])
      expect(literalFolder(path, 'C:\\Users\\jon', 'win32')).toBe('C:\\Users\\jon\\work');
    for (const path of ['\\\\server\\share\\work', '//server/share/work'])
      expect(literalFolder(path, 'C:\\Users\\jon', 'win32')).toBe('\\\\server\\share\\work');
    for (const path of ['/tmp/work', '/c/$ROOT', 'C:work', 'work', 'C:\\$ROOT'])
      expect(literalFolder(path, 'C:\\Users\\jon', 'win32')).toBeNull();
  });
});
