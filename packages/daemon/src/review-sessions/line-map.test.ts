import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DiffFile } from '@sessionhub/protocol';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { testRepo } from '../worktrees/test-repo.ts';
import { mapLines, mapPlace, oldSideFile } from './line-map.ts';
import { pinnedDiff } from './pinned-diff.ts';

/** Lines "1" to "n", one per line. */
const numbered = (count: number) =>
  Array.from({ length: count }, (_, index) => `${index + 1}`).join('\n') + '\n';

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0))
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The diff of the file `path` from the text `before` to the text `after`, as git gives it. */
async function diffOf(before: string, after: string, path = 'file.txt'): Promise<DiffFile | null> {
  const repo = testRepo();
  homes.push(repo.home);
  writeFileSync(join(repo.dir, path), before);
  repo.git(repo.dir, 'add', '.');
  repo.git(repo.dir, 'commit', '-q', '-m', 'before');
  const from = repo.git(repo.dir, 'rev-parse', 'HEAD');
  writeFileSync(join(repo.dir, path), after);
  repo.git(repo.dir, 'commit', '-q', '-am', 'after');
  const files = await pinnedDiff(repo.dir, from, repo.git(repo.dir, 'rev-parse', 'HEAD'));
  return files.find((file) => file.path === path) ?? null;
}

/** `numbered(count)` with `added` new lines after the line `after`. */
function withLinesAfter(count: number, after: number, added: number): string {
  const lines = numbered(count).split('\n').slice(0, count);
  lines.splice(after, 0, ...Array.from({ length: added }, (_, index) => `new ${index}`));
  return lines.join('\n') + '\n';
}

describe('mapLines', manyGitCommands, () => {
  it('keeps the number of a line above the first hunk', async () => {
    const diff = await diffOf(numbered(40), withLinesAfter(40, 30, 10));
    expect(mapLines(diff, 3, 5)).toEqual({ from: 3, to: 5 });
  });

  it('moves a line below a hunk that adds 10 lines down by 10', async () => {
    const diff = await diffOf(numbered(40), withLinesAfter(40, 10, 10));
    expect(mapLines(diff, 20, 22)).toEqual({ from: 30, to: 32 });
  });

  it('moves a line between two hunks by the net lines of the hunk above', async () => {
    const after = withLinesAfter(60, 10, 4)
      .split('\n')
      .filter((line) => line !== '50')
      .join('\n');
    const diff = await diffOf(numbered(60), after);
    expect(mapLines(diff, 30, 30)).toEqual({ from: 34, to: 34 });
    expect(mapLines(diff, 55, 55)).toEqual({ from: 58, to: 58 });
  });

  it('gives null for a line that the new head changed', async () => {
    const diff = await diffOf(numbered(20), numbered(20).replace('\n10\n', '\nten\n'));
    expect(mapLines(diff, 10, 10)).toBeNull();
    expect(mapLines(diff, 8, 12)).toBeNull();
  });

  it('keeps an unchanged line next to a changed one, inside the hunk', async () => {
    const diff = await diffOf(numbered(20), numbered(20).replace('\n10\n', '\nten\nmore\n'));
    expect(mapLines(diff, 8, 9)).toEqual({ from: 8, to: 9 });
    expect(mapLines(diff, 11, 12)).toEqual({ from: 12, to: 13 });
  });

  it('gives null for a range that spans a deleted line', async () => {
    const diff = await diffOf(numbered(20), numbered(20).replace('\n10\n', '\n'));
    expect(mapLines(diff, 9, 11)).toBeNull();
  });

  it('gives null for a range that new lines split', async () => {
    const diff = await diffOf(numbered(20), withLinesAfter(20, 10, 2));
    expect(mapLines(diff, 10, 11)).toBeNull();
    expect(mapLines(diff, 10, 10)).toEqual({ from: 10, to: 10 });
    expect(mapLines(diff, 11, 11)).toEqual({ from: 13, to: 13 });
  });

  it('keeps every line of a file that did not change', () => {
    expect(mapLines(null, 4, 9)).toEqual({ from: 4, to: 9 });
  });

  it('gives null for every line of a deleted file', async () => {
    const repo = testRepo();
    homes.push(repo.home);
    writeFileSync(join(repo.dir, 'file.txt'), numbered(5));
    repo.git(repo.dir, 'add', '.');
    repo.git(repo.dir, 'commit', '-q', '-m', 'before');
    const from = repo.git(repo.dir, 'rev-parse', 'HEAD');
    repo.git(repo.dir, 'rm', '-q', 'file.txt');
    repo.git(repo.dir, 'commit', '-q', '-m', 'gone');
    const [diff] = await pinnedDiff(repo.dir, from, repo.git(repo.dir, 'rev-parse', 'HEAD'));
    expect(mapLines(diff!, 1, 1)).toBeNull();
  });
});

describe('mapPlace', manyGitCommands, () => {
  it('keeps the lines of a renamed file and takes its new path', async () => {
    const repo = testRepo();
    homes.push(repo.home);
    writeFileSync(join(repo.dir, 'old.txt'), numbered(30));
    repo.git(repo.dir, 'add', '.');
    repo.git(repo.dir, 'commit', '-q', '-m', 'before');
    const from = repo.git(repo.dir, 'rev-parse', 'HEAD');
    repo.git(repo.dir, 'mv', 'old.txt', 'new.txt');
    repo.git(repo.dir, 'commit', '-q', '-m', 'rename');
    const files = await pinnedDiff(repo.dir, from, repo.git(repo.dir, 'rev-parse', 'HEAD'));
    expect(mapPlace(files, { path: 'old.txt', fromLine: 3, toLine: 4 })).toEqual({
      path: 'new.txt',
      fromLine: 3,
      toLine: 4,
    });
  });

  it('follows a rename, not a new file at the old path', () => {
    const file = (patch: Partial<DiffFile>): DiffFile => ({
      path: 'a.txt',
      oldPath: null,
      status: 'added',
      binary: false,
      additions: 1,
      deletions: 0,
      hunks: [],
      ...patch,
    });
    const files = [
      file({ path: 'a.txt', status: 'added' }),
      file({ path: 'z.txt', oldPath: 'a.txt', status: 'renamed' }),
    ];
    expect(mapPlace(files, { path: 'a.txt', fromLine: null, toLine: 3 })).toEqual({
      path: 'z.txt',
      fromLine: null,
      toLine: 3,
    });
    expect(oldSideFile(files, 'a.txt')?.path).toBe('z.txt');
  });

  it('keeps a comment on one line on one line', async () => {
    const diff = await diffOf(numbered(40), withLinesAfter(40, 10, 10));
    expect(mapPlace([diff!], { path: 'file.txt', fromLine: null, toLine: 20 })).toEqual({
      path: 'file.txt',
      fromLine: null,
      toLine: 30,
    });
  });

  it('keeps the place of a file that is not in the diff', () => {
    expect(mapPlace([], { path: 'other.txt', fromLine: 1, toLine: 2 })).toEqual({
      path: 'other.txt',
      fromLine: 1,
      toLine: 2,
    });
  });
});
