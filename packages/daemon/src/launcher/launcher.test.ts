import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultConfig } from '@sessionhub/protocol';
import { findRepositories, fuzzyScore, Launcher } from './launcher.ts';

function tree(): string {
  const root = mkdtempSync(join(tmpdir(), 'sessionhub-launcher-'));
  for (const dir of [
    'work/widgets-api/.git',
    'work/widgets-docs/.git',
    'work/widgets-api/nested/.git',
    'personal/notes',
    'node_modules/pkg/.git',
  ]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  return root;
}

describe('findRepositories', () => {
  it('finds repositories within the depth and does not enter one once found', () => {
    const root = tree();
    expect(findRepositories(root, 3).sort()).toEqual([
      join(root, 'work/widgets-api'),
      join(root, 'work/widgets-docs'),
    ]);
  });

  it('stops at the depth limit', () => {
    expect(findRepositories(tree(), 1)).toEqual([]);
  });
});

describe('fuzzyScore', () => {
  it('ranks a prefix above a substring above scattered letters', () => {
    const prefix = fuzzyScore('wid', 'widgets')!;
    const inside = fuzzyScore('wid', 'my-widgets')!;
    const scattered = fuzzyScore('wgt', 'widgets')!;
    expect(prefix).toBeGreaterThan(inside);
    expect(inside).toBeGreaterThan(scattered);
  });

  it('returns null when the letters are not in order', () => {
    expect(fuzzyScore('xyz', 'widgets')).toBeNull();
  });
});

describe('Launcher', () => {
  it('lists pinned folders, even when they are not repositories, and matching repositories', () => {
    const root = tree();
    const config = { ...defaultConfig(), roots: [root], pinned: [join(root, 'personal/notes')] };
    const launcher = new Launcher(() => config);
    expect(launcher.search('wid').map((entry) => entry.name)).toEqual([
      'widgets-api',
      'widgets-docs',
    ]);
    expect(launcher.search('notes')).toMatchObject([
      { kind: 'pinned', path: join(root, 'personal/notes') },
    ]);
  });

  it('completes a typed path to its folders', () => {
    const root = tree();
    const launcher = new Launcher(() => defaultConfig());
    expect(launcher.search(join(root, 'work/widgets-a')).map((entry) => entry.name)).toEqual([
      'widgets-api',
    ]);
    expect(launcher.search(join(root, 'work') + '/').map((entry) => entry.kind)).toEqual([
      'repo',
      'repo',
    ]);
  });
});
