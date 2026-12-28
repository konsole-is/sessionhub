import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { diffCommitsText } from '../git/git.ts';
import { testRepoWithPullRequest } from '../worktrees/test-repo.ts';
import { fileAt, pinnedDiff, pinnedDiffChanges } from './pinned-diff.ts';

function fetchedRepo() {
  const repo = testRepoWithPullRequest();
  repo.git(repo.dir, 'fetch', '-q', 'origin', 'refs/pull/1/head');
  return repo;
}

describe('pinnedDiff', manyGitCommands, () => {
  it('lists the changed, added, renamed, deleted and binary files between two commits', async () => {
    const repo = fetchedRepo();
    const files = await pinnedDiff(repo.dir, repo.mergeBase, repo.head);
    const byPath = new Map(files.map((file) => [file.path, file]));
    expect([...byPath.keys()].sort()).toEqual([
      'added.txt',
      'changed.txt',
      'gone.txt',
      'image.bin',
      'new-name.txt',
    ]);
    expect(byPath.get('changed.txt')).toMatchObject({
      status: 'modified',
      additions: 1,
      deletions: 1,
    });
    expect(byPath.get('added.txt')).toMatchObject({ status: 'added' });
    expect(byPath.get('gone.txt')).toMatchObject({ status: 'deleted' });
    expect(byPath.get('new-name.txt')).toMatchObject({
      status: 'renamed',
      oldPath: 'old-name.txt',
    });
    expect(byPath.get('image.bin')).toMatchObject({ binary: true });
  });

  it('counts the lines of a file whose diff is too large to show', async () => {
    const repo = fetchedRepo();
    repo.git(repo.dir, 'checkout', '-q', '--detach', repo.head);
    const commit = (name: string) => {
      repo.git(repo.dir, 'add', '.');
      repo.git(repo.dir, 'commit', '-q', '-m', name);
      return repo.git(repo.dir, 'rev-parse', 'HEAD');
    };
    writeFileSync(join(repo.dir, 'lines.txt'), 'old\n'.repeat(3));
    writeFileSync(join(repo.dir, 'long.txt'), 'old\n');
    const base = commit('base');
    writeFileSync(join(repo.dir, 'lines.txt'), 'new line of text\n'.repeat(600_000));
    writeFileSync(join(repo.dir, 'long.txt'), `${'+'.repeat(25 * 1024 * 1024)}\nlast\n`);
    const files = await pinnedDiff(repo.dir, base, commit('head'));
    expect(files).toMatchObject([
      { path: 'lines.txt', tooLarge: true, hunks: [], additions: 600_000, deletions: 3 },
      { path: 'long.txt', tooLarge: true, hunks: [], additions: 2, deletions: 1 },
    ]);
  });

  it('does not call a rename too large when the diff as a whole is at its limit', async () => {
    const repo = fetchedRepo();
    repo.git(repo.dir, 'checkout', '-q', '--detach', repo.head);
    const write = (index: number, length: number) =>
      writeFileSync(join(repo.dir, `a${index}.txt`), `${'x'.repeat(length)}\n`);
    const commit = (...args: string[]) => {
      repo.git(repo.dir, 'add', '.');
      repo.git(repo.dir, 'commit', '-q', '-m', 'more', ...args);
      return repo.git(repo.dir, 'rev-parse', 'HEAD');
    };
    writeFileSync(join(repo.dir, 'y.txt'), 'moved\n');
    const base = commit();
    for (let index = 0; index < 8; index++) write(index, 8_000_000);
    write(8, 1_000_000);
    const { text } = await diffCommitsText(repo.dir, base, commit());
    write(8, 1_000_000 + 64 * 1024 * 1024 - text.length);
    repo.git(repo.dir, 'mv', 'y.txt', 'z.txt');
    const files = await pinnedDiff(repo.dir, base, commit('--amend'));
    expect(files).toHaveLength(10);
    expect(files.filter((file) => file.tooLarge)).toEqual([]);
    expect(files.at(-1)).toMatchObject({ path: 'z.txt', status: 'renamed' });
  });

  it('ignores uncommitted edits and new commits in the worktree', async () => {
    const repo = fetchedRepo();
    const before = await pinnedDiff(repo.dir, repo.mergeBase, repo.head);
    repo.git(repo.dir, 'checkout', '-q', '--detach', repo.head);
    writeFileSync(join(repo.dir, 'changed.txt'), 'edited\n');
    writeFileSync(join(repo.dir, 'untracked.txt'), 'new\n');
    writeFileSync(join(repo.dir, 'added.txt'), 'committed\n');
    repo.git(repo.dir, 'commit', '-q', '-m', 'agent commit', 'added.txt');
    writeFileSync(join(repo.dir, 'changed.txt'), 'edited again\n');
    expect(await pinnedDiff(repo.dir, repo.mergeBase, repo.head)).toEqual(before);
  });

  it('ignores the .gitattributes of the main checkout, also where git is older than 2.41', async () => {
    const repo = fetchedRepo();
    const before = await pinnedDiff(repo.dir, repo.mergeBase, repo.head);
    const beforeText = await diffCommitsText(repo.dir, repo.mergeBase, repo.head, {
      attrSource: false,
    });
    writeFileSync(join(repo.dir, '.gitattributes'), 'changed.txt -diff\n');
    repo.git(repo.dir, 'add', '.gitattributes');
    writeFileSync(join(repo.dir, '.gitattributes'), 'changed.txt -diff\nadded.txt -diff\n');
    expect(await pinnedDiff(repo.dir, repo.mergeBase, repo.head)).toEqual(before);
    expect(
      await diffCommitsText(repo.dir, repo.mergeBase, repo.head, { attrSource: false }),
    ).toEqual(beforeText);
  });

  it('rejects a commit that the repository does not have', async () => {
    const repo = fetchedRepo();
    await expect(pinnedDiff(repo.dir, repo.mergeBase, 'f'.repeat(40))).rejects.toThrow();
  });
});

describe('fileAt', manyGitCommands, () => {
  it('returns the content of a file at a commit, and null for a missing path', async () => {
    const repo = fetchedRepo();
    expect(await fileAt(repo.dir, repo.head, 'changed.txt')).toBe('one\nTWO\nthree\n');
    expect(await fileAt(repo.dir, repo.mergeBase, 'changed.txt')).toBe('one\ntwo\nthree\n');
    expect(await fileAt(repo.dir, repo.mergeBase, 'gone.txt')).toBe(
      'deleted by the pull request\n',
    );
    expect(await fileAt(repo.dir, repo.head, 'gone.txt')).toBeNull();
  });
});

describe('pinnedDiffChanges', manyGitCommands, () => {
  /** Commits `files` on top of the head of the pull request, and returns the commit. */
  const commitOnHead = (
    repo: ReturnType<typeof fetchedRepo>,
    files: Record<string, string | Buffer>,
  ) => {
    repo.git(repo.dir, 'checkout', '-q', '--detach', repo.head);
    for (const [path, text] of Object.entries(files)) writeFileSync(join(repo.dir, path), text);
    repo.git(repo.dir, 'commit', '-q', '-am', 'again');
    return repo.git(repo.dir, 'rev-parse', 'HEAD');
  };

  /** A repository whose `commitOn` commits long.txt, with its 40 lines changed by `changes`, on `parent`. */
  const longFileRepo = () => {
    const { dir, git, head } = fetchedRepo();
    const lines = (changes: Record<number, string>) =>
      Array.from(
        { length: 40 },
        (_, index) => `${changes[index + 1] ?? `line ${index + 1}`}\n`,
      ).join('');
    const commitOn = (parent: string, changes: Record<number, string>) => {
      git(dir, 'checkout', '-q', '--detach', parent);
      writeFileSync(join(dir, 'long.txt'), lines(changes));
      git(dir, 'add', 'long.txt');
      git(dir, 'commit', '-q', '-m', 'lines');
      return git(dir, 'rev-parse', 'HEAD');
    };
    return { dir, git, head, commitOn };
  };

  it('lists a binary file that changed again, whose parsed diff stays the same', async () => {
    const repo = fetchedRepo();
    const again = commitOnHead(repo, { 'image.bin': Buffer.from([9, 0, 8, 0, 7]) });
    const before = await pinnedDiff(repo.dir, repo.mergeBase, repo.head);
    const after = await pinnedDiff(repo.dir, repo.mergeBase, again);
    expect(after.find((file) => file.path === 'image.bin')).toEqual(
      before.find((file) => file.path === 'image.bin'),
    );
    expect([
      ...(await pinnedDiffChanges(
        repo.dir,
        { base: repo.mergeBase, head: repo.head },
        { base: repo.mergeBase, head: again },
      )),
    ]).toEqual(['image.bin']);
  });

  it('lists a renamed file with its old path, and nothing for the same pins', async () => {
    const repo = fetchedRepo();
    const again = commitOnHead(repo, { 'new-name.txt': 'other text\n'.repeat(9) + 'moved\n' });
    const pins = { base: repo.mergeBase, head: repo.head };
    expect(await pinnedDiffChanges(repo.dir, pins, pins)).toEqual(new Set());
    expect(await pinnedDiffChanges(repo.dir, pins, { base: repo.mergeBase, head: again })).toEqual(
      new Set(['new-name.txt', 'old-name.txt']),
    );
  });

  it('leaves out a file that only the base changed on other lines, and lists one with other changes', async () => {
    const { dir, commitOn, head } = longFileRepo();
    const base = commitOn(head, {});
    const reviewed = { base, head: commitOn(base, { 5: 'of the pull request' }) };
    const newBase = commitOn(base, { 35: 'of the base' });
    const merged = commitOn(newBase, { 5: 'of the pull request', 35: 'of the base' });
    const again = commitOn(newBase, { 5: 'of the author', 35: 'of the base' });
    expect(await pinnedDiffChanges(dir, reviewed, { base: newBase, head: merged })).toEqual(
      new Set(),
    );
    expect(await pinnedDiffChanges(dir, reviewed, { base: newBase, head: again })).toEqual(
      new Set(['long.txt']),
    );
  });

  it('lists a file that it cannot compare for lack of a temporary folder', async () => {
    const { dir, commitOn, head } = longFileRepo();
    const base = commitOn(head, {});
    const reviewed = { base, head: commitOn(base, { 5: 'of the pull request' }) };
    const newBase = commitOn(base, { 35: 'of the base' });
    const merged = commitOn(newBase, { 5: 'of the pull request', 35: 'of the base' });
    for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, join(dir, 'missing'));
    onTestFinished(() => void vi.unstubAllEnvs());
    const after = { base: newBase, head: merged };
    const failed = vi.fn();
    expect(await pinnedDiffChanges(dir, reviewed, after, failed)).toEqual(new Set(['long.txt']));
    expect(failed).toHaveBeenCalledOnce();
    vi.unstubAllEnvs();
    expect(await pinnedDiffChanges(dir, reviewed, after, failed)).toEqual(new Set());
    expect(failed).toHaveBeenCalledOnce();
  });

  it('lists a file when the base took over a part of its change', async () => {
    const { dir, commitOn, head } = longFileRepo();
    const base = commitOn(head, {});
    const reviewed = { base, head: commitOn(base, { 5: 'first', 35: 'second' }) };
    const newBase = commitOn(base, { 5: 'first' });
    const merged = commitOn(newBase, { 5: 'first', 35: 'second' });
    expect(await pinnedDiffChanges(dir, reviewed, { base: newBase, head: merged })).toEqual(
      new Set(['long.txt']),
    );
  });

  it('lists a file without a diff to show whenever its content changed', async () => {
    const { dir, git, commitOn, head } = longFileRepo();
    git(dir, 'checkout', '-q', '--detach', head);
    writeFileSync(join(dir, '.gitattributes'), 'long.txt -diff\n');
    git(dir, 'add', '.gitattributes');
    git(dir, 'commit', '-q', '-m', 'attributes');
    const base = commitOn(git(dir, 'rev-parse', 'HEAD'), {});
    const reviewed = { base, head: commitOn(base, { 5: 'of the pull request' }) };
    const newBase = commitOn(base, { 35: 'of the base' });
    const merged = commitOn(newBase, { 5: 'of the pull request', 35: 'of the base' });
    const files = await pinnedDiff(dir, newBase, merged);
    // Git before 2.41 does not read the attributes of a commit, and then the diff shows.
    const hidden = files.find((file) => file.path === 'long.txt')?.binary;
    expect(await pinnedDiffChanges(dir, reviewed, { base: newBase, head: merged })).toEqual(
      new Set(hidden ? ['long.txt'] : []),
    );
  });

  it('lists a file whose change moved to a place with the same lines around it', async () => {
    const { dir, git, head } = fetchedRepo();
    const commitOn = (parent: string, title: string, sizes: number[]) => {
      git(dir, 'checkout', '-q', '--detach', parent);
      const block = (size: number) =>
        `item:\n  kind: disk\n  on: yes\n  size: ${size}\n  a: 1\n  b: 2\n  c: 3\n`;
      writeFileSync(join(dir, 'items.yml'), `${title}\n\n\n\n\n${sizes.map(block).join('')}`);
      git(dir, 'add', 'items.yml');
      git(dir, 'commit', '-q', '-m', 'items');
      return git(dir, 'rev-parse', 'HEAD');
    };
    const base = commitOn(head, 'old title', [1, 1, 1, 1]);
    const reviewed = { base, head: commitOn(base, 'old title', [1, 9, 1, 1]) };
    const newBase = commitOn(base, 'new title', [1, 1, 1, 1]);
    const same = commitOn(newBase, 'new title', [1, 9, 1, 1]);
    const moved = commitOn(newBase, 'new title', [1, 1, 9, 1]);
    expect(await pinnedDiffChanges(dir, reviewed, { base: newBase, head: same })).toEqual(
      new Set(),
    );
    expect(await pinnedDiffChanges(dir, reviewed, { base: newBase, head: moved })).toEqual(
      new Set(['items.yml']),
    );
  });

  it('leaves out a renamed file whose old path only the base changed', async () => {
    const repo = fetchedRepo();
    const { dir, git } = repo;
    git(dir, 'checkout', '-q', '--detach', repo.mergeBase);
    const text = 'a file that only moves\n'.repeat(10);
    writeFileSync(join(dir, 'old-name.txt'), `${text}from the base\n`);
    git(dir, 'commit', '-q', '-am', 'base');
    const newBase = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'checkout', '-q', '--detach', repo.head);
    git(dir, 'merge', '-q', '-m', 'merge the base', newBase);
    expect(
      await pinnedDiffChanges(
        dir,
        { base: repo.mergeBase, head: repo.head },
        { base: newBase, head: git(dir, 'rev-parse', 'HEAD') },
      ),
    ).toEqual(new Set());
  });

  it('lists a submodule whose commit changed, also when git is set to ignore submodules', async () => {
    const repo = fetchedRepo();
    const { dir, git } = repo;
    git(dir, 'checkout', '-q', '--detach', repo.head);
    const pinSubmodule = (commit: string) => {
      git(dir, 'update-index', '--add', '--cacheinfo', `160000,${commit},lib`);
      git(dir, 'commit', '-q', '-m', `lib at ${commit}`);
      return git(dir, 'rev-parse', 'HEAD');
    };
    const first = pinSubmodule(repo.mergeBase);
    const second = pinSubmodule(repo.head);
    git(dir, 'config', 'diff.ignoreSubmodules', 'all');
    expect([
      ...(await pinnedDiffChanges(
        dir,
        { base: repo.mergeBase, head: first },
        { base: repo.mergeBase, head: second },
      )),
    ]).toEqual(['lib']);
  });

  it('rejects a value that is no full commit id', async () => {
    const repo = fetchedRepo();
    const pins = { base: repo.mergeBase, head: repo.head };
    await expect(
      pinnedDiffChanges(repo.dir, pins, { base: 'HEAD', head: repo.head }),
    ).rejects.toThrow();
  });
});
