import { describe, expect, it } from 'vitest';
import { expandHome, fillTemplate } from './config.ts';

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
    expect(expandHome('~/a', '/home/me')).toBe('/home/me/a');
    expect(expandHome('~', '/home/me')).toBe('/home/me');
    expect(expandHome('/x/~/a', '/home/me')).toBe('/x/~/a');
  });
});
