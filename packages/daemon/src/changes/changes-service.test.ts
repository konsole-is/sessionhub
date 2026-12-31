import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { windowsLacks } from '../../../../test/platform.ts';
import { memoryStore, sessionRecord } from '../../test/helpers.ts';
import { leadsToOtherShare, realPathOrNull } from '../fs/folders.ts';
import { withGitSignal } from '../git/git.ts';
import type { PullRequestHead } from '../hosts/code-host.ts';
import * as processes from '../processes/stop-tree.ts';
import { MARKER_FILE } from '../worktrees/hooks.ts';
import { testRepo } from '../worktrees/test-repo.ts';
import { ChangesService, workspaceDiff } from './changes-service.ts';
import { untrackedContent } from './file-summaries.ts';

vi.mock('../fs/folders.ts', { spy: true });

function repo() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-changes-')));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(dir, 'base.txt'), 'base\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return { dir, git };
}

function service(cwd: string, workspaces: string[] = []) {
  const store = memoryStore();
  store.insertSession(sessionRecord({ id: 's', cwd, workspaces }));
  return {
    changes: new ChangesService(store, () => false),
    session: store.getSession('s')!,
    store,
  };
}

describe('workspaceDiff', () => {
  it.skipIf(windowsLacks('FIFOs'))(
    'lists an untracked symlink to a FIFO by its target path, without reading the FIFO',
    async () => {
      const { dir } = repo();
      const fifo = join(mkdtempSync(join(tmpdir(), 'sessionhub-fifo-')), 'pipe');
      execFileSync('mkfifo', [fifo]);
      symlinkSync(fifo, join(dir, 'pipe-link'));
      const { files } = await workspaceDiff(dir);
      expect(files).toMatchObject([
        { path: 'pipe-link', status: 'added', hunks: [{ lines: [{ text: fifo }] }] },
      ]);
    },
  );

  it('shows a change larger than 8 MiB as too large, and the other changes in full', async () => {
    const { dir, git } = repo();
    writeFileSync(join(dir, 'big.txt'), 'old\n');
    writeFileSync(join(dir, 'line.txt'), 'old\n');
    writeFileSync(join(dir, 'z.txt'), 'old\n');
    git('add', '.');
    git('commit', '-q', '-m', 'big');
    writeFileSync(join(dir, 'big.txt'), 'new line of text\n'.repeat(600_000));
    writeFileSync(join(dir, 'line.txt'), 'y'.repeat(9 * 1024 * 1024));
    writeFileSync(join(dir, 'base.txt'), 'changed\n');
    writeFileSync(join(dir, 'z.txt'), 'new\n');
    const { files } = await workspaceDiff(dir);
    expect(files.map((file) => [file.path, file.tooLarge ?? false, file.hunks.length])).toEqual([
      ['base.txt', false, 1],
      ['big.txt', true, 0],
      ['line.txt', true, 0],
      ['z.txt', false, 1],
    ]);
  });

  it.skipIf(windowsLacks('FIFOs'))('skips an untracked FIFO, which git cannot add', async () => {
    const { dir } = repo();
    execFileSync('mkfifo', [join(dir, 'pipe')]);
    writeFileSync(join(dir, 'new.txt'), 'new\n');
    expect((await workspaceDiff(dir)).files.map((file) => file.path)).toEqual(['new.txt']);
  });
});

describe('ChangesService.view', () => {
  it('still shows the changes when a changed path on the base branch cannot be compared', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/b');
    mkdirSync(join(dir, 'target'));
    writeFileSync(join(dir, 'target/f.txt'), 'f\n');
    symlinkSync('target', join(dir, 'link'));
    git('add', '.');
    git('commit', '-q', '-m', 'link');
    const { changes, session } = service(dir);
    const [workspace] = (await changes.view(session)).workspaces;
    expect(workspace!.changes.flatMap((change) => change.files.map((file) => file.path))).toEqual([
      'link',
      'target/f.txt',
    ]);
  });

  it('names the branch that the folder has checked out, and none when HEAD is detached', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/retries');
    const { changes, session } = service(dir);
    expect((await changes.view(session)).workspaces[0]!.branch).toBe('feat/retries');
    git('switch', '-q', '--detach');
    expect((await changes.view(session)).workspaces[0]!.branch).toBeNull();
  });
});

describe('ChangesService.unexplainedWork', () => {
  /**
   * A main checkout with an uncommitted change, and two worktrees with work in them: feat-a,
   * made by the session "s", and feat-b, made by another session. Both are folders of "s".
   */
  function setup() {
    const { home, dir, git } = testRepo();
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    writeFileSync(join(dir, 'base.txt'), 'changed by someone\n');
    const worktree = (name: string, maker: string) => {
      const path = join(home, name);
      git(dir, 'worktree', 'add', '-q', path, '-b', `feat/${name}`);
      writeFileSync(join(dir, '.git/worktrees', name, MARKER_FILE), `${maker}\n`);
      writeFileSync(join(path, 'retry.ts'), 'export const retry = 1;\n');
      git(path, 'add', '.');
      git(path, 'commit', '-q', '-m', 'retry');
      writeFileSync(join(path, 'backoff.ts'), 'export const backoff = 1;\n');
      return path;
    };
    const own = worktree('feat-a', 's');
    const other = worktree('feat-b', 'stranger');
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 's', cwd: dir, workspaces: [own, other] }));
    const changes = new ChangesService(store, () => false);
    return { own, store, changes, session: () => store.getSession('s')! };
  }

  it('lists the committed and uncommitted files of a worktree that the session made', async () => {
    const { own, changes, session } = setup();
    const work = await changes.unexplainedWork(session());
    expect([...work.keys()]).toEqual([own]);
    expect(work.get(own)!.sort()).toEqual(['backoff.ts', 'retry.ts']);
  });

  it('leaves out the files that an explanation covers', async () => {
    const { own, store, changes, session } = setup();
    store.replaceExplanations('s', own, [
      { title: 'Retries', summary: 'x', files: [{ path: 'retry.ts' }] },
    ]);
    expect((await changes.unexplainedWork(session())).get(own)).toEqual(['backoff.ts']);
  });

  it('leaves out a worktree whose files are all explained', async () => {
    const { own, store, changes, session } = setup();
    store.replaceExplanations('s', own, [
      { title: 'Retries', summary: 'x', files: [{ path: 'retry.ts' }, { path: 'backoff.ts' }] },
    ]);
    expect((await changes.unexplainedWork(session())).size).toBe(0);
  });
});

describe('ChangesService.pullRequestFiles', () => {
  it('leaves out a version that a later pull request replaced, and keeps the names', async () => {
    const { dir, git } = repo();
    const { changes, store } = service(dir);
    const current = new Map<string, PullRequestHead>();
    /** Lands a pull request as one commit. */
    const land = (work: () => void) => {
      work();
      git('add', '.');
      git('commit', '-qm', 'work');
      const commit = git('rev-parse', 'HEAD');
      const url = `https://github.com/acme/widgets/pull/${current.size + 1}`;
      current.set(url, { state: 'merged', headRefOid: commit, mergeCommitOid: commit });
      store.addArtifact('s', { kind: 'pr', title: 'PR', url });
      return commit;
    };
    const write = (file: string, last: string) =>
      writeFileSync(join(dir, file), 'A line that stays the same.\n'.repeat(10) + last);
    const first = land(() => {
      write('design.md', 'one');
      write('kept.md', 'one');
      write('gone.md', 'one');
    });
    land(() => {
      git('mv', 'design.md', 'architecture.md');
      git('rm', '-q', 'gone.md');
    });
    const third = land(() => write('architecture.md', 'three'));
    // Git cannot tell if this one, from before the others, is older or newer than they are.
    git('checkout', '-q', '--detach', 'main~3');
    const apart = land(() => write('architecture.md', 'apart'));
    git('checkout', '-q', 'main');
    writeFileSync(join(dir, 'base.txt'), 'another session\n');
    git('commit', '-qam', 'other');

    const names = ['architecture.md', 'design.md'];
    const files = await changes.pullRequestFiles('s', dir, current);
    expect(files.map((file) => ({ ...file, names: file.names.toSorted() }))).toEqual([
      { commit: first, path: 'gone.md', names: ['gone.md'] },
      { commit: first, path: 'kept.md', names: ['kept.md'] },
      { commit: third, path: 'architecture.md', names },
      { commit: apart, path: 'architecture.md', names },
    ]);
    expect(await changes.pullRequestFiles('other', dir, current)).toEqual([]);
  });
});

describe('ChangesService.view test files', () => {
  /** A branch that changes retry.ts and backoff.ts with their tests. */
  function testRepo() {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/retries');
    for (const name of ['retry', 'backoff']) {
      writeFileSync(join(dir, `${name}.ts`), `export const ${name} = 1;\n`);
      writeFileSync(join(dir, `${name}.test.ts`), `test('${name}', () => {});\n`);
    }
    const { changes, session, store } = service(dir);
    const link = (codePath: string, testPath: string) =>
      store.upsertTestLink('s', { root: dir, codePath, testPath, notes: [], coveragePath: null });
    const groups = async () =>
      (await changes.view(session)).workspaces[0]!.changes.map((change) => [
        change.title,
        change.files.map((file) => file.path),
      ]);
    return { dir, store, link, groups };
  }

  it('puts a changed test file in the group of the code file that it tests', async () => {
    const { dir, store, link, groups } = testRepo();
    store.replaceExplanations('s', dir, [
      { title: 'Retries', summary: 'x', files: [{ path: 'retry.ts' }] },
      { title: 'Backoff', summary: 'x', files: [{ path: 'backoff.ts' }] },
    ]);
    link('retry.ts', 'retry.test.ts');
    link('backoff.ts', 'backoff.test.ts');
    expect(await groups()).toEqual([
      ['Retries', ['retry.ts', 'retry.test.ts']],
      ['Backoff', ['backoff.ts', 'backoff.test.ts']],
    ]);
  });

  it('leaves a test file in the group that the agent put it in', async () => {
    const { dir, store, link, groups } = testRepo();
    store.replaceExplanations('s', dir, [
      { title: 'Retries', summary: 'x', files: [{ path: 'retry.ts' }, { path: 'backoff.ts' }] },
      {
        title: 'Tests',
        summary: 'x',
        files: [{ path: 'retry.test.ts' }, { path: 'backoff.test.ts' }],
      },
    ]);
    link('retry.ts', 'retry.test.ts');
    link('backoff.ts', 'backoff.test.ts');
    expect(await groups()).toEqual([
      ['Retries', ['backoff.ts', 'retry.ts']],
      ['Tests', ['backoff.test.ts', 'retry.test.ts']],
    ]);
  });

  it('puts the test of a file that no change claims under Not explained with it', async () => {
    const { link, groups } = testRepo();
    link('retry.ts', 'retry.test.ts');
    expect(await groups()).toEqual([
      ['Not explained', ['backoff.test.ts', 'backoff.ts', 'retry.ts', 'retry.test.ts']],
    ]);
  });

  it('lists a changed test of a code file that did not change under Not explained', async () => {
    const { dir, store, link, groups } = testRepo();
    store.replaceExplanations('s', dir, [
      { title: 'Retries', summary: 'x', files: [{ path: 'retry.ts' }, { path: 'backoff.ts' }] },
    ]);
    link('retry.ts', 'retry.test.ts');
    link('README.md', 'backoff.test.ts');
    expect(await groups()).toEqual([
      ['Not explained', ['backoff.test.ts']],
      ['Retries', ['backoff.ts', 'retry.ts', 'retry.test.ts']],
    ]);
  });
});

describe('ChangesService.view import folds', () => {
  /** A repository with src/auth.ts and src/app.ts, which imports it, on a new branch. */
  function importRepo() {
    const { dir, git } = repo();
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src/auth.ts'), 'export function check() {\n  return false;\n}\n');
    writeFileSync(
      join(dir, 'src/app.ts'),
      "import { check } from './auth';\nexport const x = check();\n",
    );
    git('add', '.');
    git('commit', '-q', '-m', 'auth');
    git('switch', '-q', '-c', 'feat/b');
    return { dir, git };
  }

  const roleOf = async (dir: string, path: string) => {
    const { changes, session } = service(dir);
    const [workspace] = (await changes.view(session)).workspaces;
    return workspace!.changes.flatMap((change) => change.files).find((file) => file.path === path)
      ?.role;
  };

  it('folds an importer that follows a file that git renamed', async () => {
    const { dir, git } = importRepo();
    mkdirSync(join(dir, 'src/lib'));
    git('mv', 'src/auth.ts', 'src/lib/auth.ts');
    writeFileSync(
      join(dir, 'src/app.ts'),
      "import { check } from './lib/auth';\nexport const x = check();\n",
    );
    expect(await roleOf(dir, 'src/app.ts')).toBe('mechanical');
  });

  it('keeps an importer that swaps to an unrelated new file', async () => {
    const { dir, git } = importRepo();
    git('rm', '-q', 'src/auth.ts');
    writeFileSync(join(dir, 'src/allow-all.ts'), 'export const check = () => true;\n');
    writeFileSync(
      join(dir, 'src/app.ts'),
      "import { check } from './allow-all';\nexport const x = check();\n",
    );
    expect(await roleOf(dir, 'src/app.ts')).toBe('core');
  });
});

describe('ChangesService.resolveFile', () => {
  it('refuses a path that leaves the folder', async () => {
    const { dir } = repo();
    const { changes, session } = service(dir);
    await expect(changes.resolveFile(session, dir, '../outside.txt')).rejects.toThrow(
      /leaves the folder/,
    );
  });

  it('refuses a folder that is not one of the session', async () => {
    const { dir } = repo();
    const other = repo();
    const { changes, session } = service(dir);
    await expect(changes.resolveFile(session, other.dir, 'base.txt')).rejects.toThrow(
      /not a folder of this session/,
    );
  });

  it('refuses a symlink that points out of the folder', async () => {
    const { dir } = repo();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-outside-')));
    writeFileSync(join(outside, 'secret.txt'), 'secret\n');
    symlinkSync(outside, join(dir, 'escape'));
    const { changes, session } = service(dir);
    await expect(changes.readFile(session, dir, 'escape/secret.txt')).rejects.toThrow(
      /leaves the folder/,
    );
  });

  it('refuses a new file below a symlink that points out of the folder', async () => {
    const { dir } = repo();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-outside-')));
    symlinkSync(outside, join(dir, 'escape'));
    const { changes, session } = service(dir);
    await expect(changes.resolveFile(session, dir, 'escape/new/file.txt')).rejects.toThrow(
      /leaves the folder/,
    );
  });

  it('refuses a symlink to a missing target out of the folder', async () => {
    const { dir } = repo();
    symlinkSync('/nonexistent-sessionhub-target/file.txt', join(dir, 'dangling'));
    const { changes, session } = service(dir);
    await expect(changes.resolveFile(session, dir, 'dangling')).rejects.toThrow(
      /leaves the folder/,
    );
  });

  it('refuses a path that leads to another share, and does not resolve it', async () => {
    const { dir } = repo();
    const { changes, session } = service(dir);
    vi.mocked(leadsToOtherShare).mockReturnValueOnce(true);
    vi.mocked(realPathOrNull).mockClear();
    await expect(changes.resolveFile(session, dir, 'base.txt')).rejects.toThrow(
      /leaves the folder/,
    );
    const resolved = vi.mocked(realPathOrNull).mock.calls.map(([path]) => basename(path));
    expect(resolved).not.toContain('base.txt');
  });

  it('gives the path of a file that does not exist yet', async () => {
    const { dir } = repo();
    const { changes, session } = service(dir);
    expect(await changes.resolveFile(session, dir, 'gone.txt')).toBe(join(dir, 'gone.txt'));
  });
});

describe('ChangesService.locate', () => {
  it('finds files from the folder of a terminal, by relative and absolute paths', async () => {
    const { dir } = repo();
    mkdirSync(join(dir, 'src', 'deep'), { recursive: true });
    writeFileSync(join(dir, 'src', 'deep', 'a.ts'), 'a\n');
    const { changes, session } = service(dir);
    expect(
      await changes.locate(session, join(dir, 'src'), [
        'deep/a.ts',
        './deep/a.ts',
        join(dir, 'base.txt'),
        '../base.txt',
      ]),
    ).toEqual([
      { root: dir, path: 'src/deep/a.ts' },
      { root: dir, path: 'src/deep/a.ts' },
      { root: dir, path: 'base.txt' },
      { root: dir, path: 'base.txt' },
    ]);
  });

  it('gives null for a missing file, a folder and a file outside the folders of the session', async () => {
    const { dir } = repo();
    const other = repo();
    mkdirSync(join(dir, 'src'));
    const { changes, session } = service(dir);
    expect(
      await changes.locate(session, dir, ['gone.ts', 'src', join(other.dir, 'base.txt')]),
    ).toEqual([null, null, null]);
  });

  it('follows a symlink inside the folder, and gives null for one that leaves it', async () => {
    const { dir } = repo();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-outside-')));
    writeFileSync(join(outside, 'secret.txt'), 'secret\n');
    symlinkSync(join(outside, 'secret.txt'), join(dir, 'escape.txt'));
    symlinkSync(join(dir, 'base.txt'), join(dir, 'alias.txt'));
    const { changes, session } = service(dir);
    expect(await changes.locate(session, dir, ['escape.txt', 'alias.txt'])).toEqual([
      null,
      { root: dir, path: 'base.txt' },
    ]);
  });

  it('finds a file in another workspace of the session', async () => {
    const { dir } = repo();
    const other = repo();
    const { changes, session } = service(dir, [other.dir]);
    expect(await changes.locate(session, dir, [join(other.dir, 'base.txt')])).toEqual([
      { root: other.dir, path: 'base.txt' },
    ]);
  });

  it('refuses too many paths at once', async () => {
    const { dir } = repo();
    const { changes, session } = service(dir);
    await expect(
      changes.locate(
        session,
        dir,
        Array.from({ length: 65 }, (_, index) => `f${index}.ts`),
      ),
    ).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('ChangesService.readOutside', () => {
  it('refuses a path that leads to another share, and does not resolve it', async () => {
    const { dir } = repo();
    const { changes, session } = service(dir);
    vi.mocked(leadsToOtherShare).mockReturnValueOnce(true);
    vi.mocked(realPathOrNull).mockClear();
    await expect(changes.readOutside(session, join(dir, 'base.txt'))).rejects.toMatchObject({
      code: 'not_found',
    });
    const resolved = vi.mocked(realPathOrNull).mock.calls.map(([path]) => basename(path));
    expect(resolved).not.toContain('base.txt');
  });
});

describe('ChangesService.trustedFolders', () => {
  it('gives the folders of the session, and its own folder only for a path in it', async () => {
    const { dir } = repo();
    const { changes, session } = service(dir);
    const copies = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-copies-')));
    const trusted = async (path: string) =>
      new Set(await changes.trustedFolders(session, path, copies));
    expect(await trusted(join(copies, 's-1'))).toEqual(new Set([dir, copies]));
    expect(await trusted(join(copies, '..', 'chart.png'))).toEqual(new Set([dir]));
  });

  it('gives a folder behind a link by both names', async () => {
    const { dir } = repo();
    const target = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-copies-')));
    const link = join(realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-link-'))), 'copies');
    symlinkSync(target, link, 'junction');
    const { changes, session } = service(dir);
    const folders = await changes.trustedFolders(session, join(link, 's-1'), link);
    expect(new Set(folders)).toEqual(new Set([dir, link, target]));
  });
});

describe('ChangesService.readFile', () => {
  it.skipIf(windowsLacks('FIFOs'))(
    'reads a file of the folder and refuses a FIFO without blocking',
    async () => {
      const { dir } = repo();
      execFileSync('mkfifo', [join(dir, 'pipe')]);
      const { changes, session } = service(dir);
      expect(await changes.readFile(session, dir, 'base.txt')).toBe('base\n');
      await expect(changes.readFile(session, dir, 'pipe')).rejects.toMatchObject({
        code: 'not_found',
      });
    },
  );

  it('refuses a file larger than 8 MiB as too large to show', async () => {
    const { dir } = repo();
    writeFileSync(join(dir, 'big.txt'), 'x'.repeat(9 * 1024 * 1024));
    const { changes, session } = service(dir);
    await expect(changes.readFile(session, dir, 'big.txt')).rejects.toMatchObject({
      code: 'too_large',
      message: 'big.txt is too large to show',
    });
  });

  it('reads a symlink that points to a file in the folder', async () => {
    const { dir } = repo();
    symlinkSync('base.txt', join(dir, 'link.txt'));
    const { changes, session } = service(dir);
    expect(await changes.readFile(session, dir, 'link.txt')).toBe('base\n');
  });
});

describe('ChangesService.rootOf', () => {
  it('turns a subfolder of a folder outside git into that folder', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-plain-')));
    mkdirSync(join(dir, 'src', 'deep'), { recursive: true });
    const { changes, session } = service(dir);
    expect(await changes.rootOf(session, 'src/deep')).toBe(dir);
  });

  it('turns a subfolder or a path with a trailing slash into the repository root', async () => {
    const { dir } = repo();
    mkdirSync(join(dir, 'src'));
    const { changes, session } = service(dir);
    expect(await changes.rootOf(session, join(dir, 'src'))).toBe(dir);
    expect(await changes.rootOf(session, `${dir}/`)).toBe(dir);
    expect(await changes.rootOf(session, 'src')).toBe(dir);
    expect(await changes.rootOf(session)).toBe(dir);
  });

  it('accepts a declared workspace and refuses any other folder', async () => {
    const { dir } = repo();
    const extra = repo();
    const other = repo();
    const { changes, session } = service(dir, [extra.dir]);
    expect(await changes.rootOf(session, extra.dir)).toBe(extra.dir);
    await expect(changes.rootOf(session, other.dir)).rejects.toThrow(
      /not a folder of this session/,
    );
    await expect(changes.rootOf(session, '/does/not/exist')).rejects.toThrow(
      /not a folder of this session/,
    );
  });
});

describe('loading a Changes list before opening a file', manyGitCommands, () => {
  it('bounds Git calls and reply size across 200 modified files, including the landed check', async () => {
    const { dir, git } = repo();
    const paths = Array.from({ length: 200 }, (_, i) => `edit-${i}.txt`);
    for (const path of paths) writeFileSync(join(dir, path), 'before\n');
    git('add', '.');
    git('commit', '-qm', 'files');
    git('switch', '-qc', 'feature');
    for (const path of paths) writeFileSync(join(dir, path), 'after\n'.repeat(1000));
    const { changes, session } = service(dir);
    const calls = vi.spyOn(processes, 'spawnTree');
    try {
      const first = await changes.view(session, 'summary');
      expect(calls.mock.calls.length).toBeLessThan(30);
      expect(first.workspaces[0]!.diff).toHaveLength(200);
      expect(first.workspaces[0]!.diff[0]).toMatchObject({
        additions: 1000,
        deletions: 1,
        hunks: [],
      });
      expect(JSON.stringify(first).length).toBeLessThan(128 * 1024);
      const ready = await changes.view(session, 'details');
      expect(ready.workspaces[0]!.changes.map((change) => change.kind)).toEqual(['unexplained']);
      expect(calls.mock.calls.length).toBeLessThan(65);
    } finally {
      calls.mockRestore();
    }
  });

  it('counts no file again when a session with 5000 changed files loads a second time', async () => {
    const { dir, git } = repo();
    const paths = Array.from({ length: 5000 }, (_, i) => `edit-${i}.txt`);
    for (const path of paths) writeFileSync(join(dir, path), 'before\n');
    git('add', '.');
    git('commit', '-qm', 'files');
    git('switch', '-qc', 'feature');
    for (const path of paths) writeFileSync(join(dir, path), 'after\n');
    const { changes, session } = service(dir);
    await changes.view(session, 'summary');
    const calls = vi.spyOn(processes, 'spawnTree');
    try {
      const again = await changes.view(session, 'summary');
      expect(again.workspaces[0]!.diff).toHaveLength(5000);
      expect(calls.mock.calls.filter(([, args]) => args.includes('--numstat'))).toHaveLength(0);
    } finally {
      calls.mockRestore();
    }
  });

  it('reads the patch of a file without a git call for each other folder', async () => {
    const { dir, git } = repo();
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-many-')));
    const folders = Array.from({ length: 12 }, (_, i) => join(home, `w${i}`));
    folders.forEach((folder, i) => git('worktree', 'add', '-q', folder, '-b', `b${i}`));
    for (const folder of [dir, ...folders]) writeFileSync(join(folder, 'base.txt'), 'changed\n');
    const { changes, session } = service(dir, folders);
    const view = await changes.view(session, 'summary');
    expect(view.workspaces.map((workspace) => workspace.root)).toEqual([dir, ...folders]);
    const version = view.workspaces[8]!.diff[0]!.patchVersion!;
    const calls = vi.spyOn(processes, 'spawnTree');
    try {
      const patch = await changes.patch(session, folders[7]!, 'base.txt', version);
      expect(patch.hunks).toHaveLength(1);
      expect(new Set(calls.mock.calls.map(([, , { cwd }]) => cwd))).toEqual(new Set([folders[7]]));
    } finally {
      calls.mockRestore();
    }
  });

  it('lists the folders without reading a file of them', async () => {
    const { dir, git } = repo();
    git('switch', '-qc', 'feature');
    writeFileSync(join(dir, 'base.txt'), 'changed\n');
    const plain = realpathSync(mkdtempSync(join(tmpdir(), 'sessionhub-plain-')));
    const { changes, session } = service(dir, [plain]);
    const calls = vi.spyOn(processes, 'spawnTree');
    try {
      const { workspaces } = await changes.view(session, 'folders');
      expect(workspaces).toMatchObject([
        { root: dir, filesPending: true, branch: 'feature', diff: [], changes: [] },
        { root: plain, isGit: false },
      ]);
      expect(workspaces[1]).not.toHaveProperty('filesPending');
      const reads = ['diff', 'ls-files', 'merge-base'];
      expect(
        calls.mock.calls.filter(([, args]) => reads.some((read) => args.includes(read))),
      ).toEqual([]);
    } finally {
      calls.mockRestore();
    }
  });

  it('reads the chosen folders as the whole view does, without the threads', async () => {
    const first = repo();
    const second = repo();
    for (const { dir } of [first, second]) writeFileSync(join(dir, 'base.txt'), 'changed\n');
    const { changes, session } = service(first.dir, [second.dir]);
    const all = await changes.view(session, 'summary');
    const one = await changes.folders(session, [second.dir], 'summary');
    expect(one).toEqual({ ...all, workspaces: [all.workspaces[1]], threads: [] });
    await expect(changes.folders(session, [repo().dir], 'summary')).rejects.toThrow(
      /not a folder of this session/,
    );
  });

  it('honors per-file limits without truncating later patches', async () => {
    const { dir } = repo();
    writeFileSync(join(dir, 'base.txt'), 'x'.repeat(9 * 1024 * 1024));
    writeFileSync(join(dir, 'later.txt'), 'new text');
    const { changes, session } = service(dir);
    const [first] = (await changes.view(session, 'summary')).workspaces;
    const [big, later] = first!.diff;
    expect(await changes.patch(session, dir, big!.path, big!.patchVersion!)).toMatchObject({
      tooLarge: true,
      hunks: [],
    });
    expect(await changes.patch(session, dir, later!.path, later!.patchVersion!)).toMatchObject({
      hunks: [{ lines: [{ text: 'new text' }] }],
    });
  });

  it('rechecks attributes and the base branch even if local files stay the same', async () => {
    const { dir, git } = repo();
    git('switch', '-qc', 'feature');
    writeFileSync(join(dir, 'base.txt'), 'after\n');
    git('commit', '-qam', 'after');
    const { changes, session } = service(dir);
    const details = async () => (await changes.view(session, 'details')).workspaces[0]!;
    const original = await details();
    expect(original.changes[0]!.kind).toBe('unexplained');
    writeFileSync(join(dir, '.gitattributes'), 'base.txt linguist-generated\n');
    const grouped = await details();
    expect(grouped.changes[0]!.files.find((file) => file.path === 'base.txt')!.role).toBe(
      'generated',
    );
    git('switch', '-q', 'main');
    writeFileSync(join(dir, 'base.txt'), 'after\n');
    git('commit', '-qam', 'landed upstream');
    git('switch', '-q', 'feature');
    expect((await details()).changes.at(-1)).toMatchObject({
      kind: 'landed',
      files: [{ path: 'base.txt' }],
    });
  });

  it('opens the same tracked, renamed, deleted, binary and untracked patches as a full view', async () => {
    const { dir, git } = repo();
    writeFileSync(join(dir, 'old.txt'), 'old text\n'.repeat(20));
    writeFileSync(join(dir, 'binary'), 'old');
    git('add', '.');
    git('commit', '-qm', 'files');
    git('mv', 'old.txt', 'new [file].txt');
    writeFileSync(join(dir, 'new [file].txt'), 'old text\n'.repeat(19) + 'renamed\n');
    git('rm', '-q', 'base.txt');
    writeFileSync(join(dir, 'binary'), Buffer.from([1, 0, 2]));
    writeFileSync(join(dir, 'new.txt'), 'new file\n');
    writeFileSync(join(dir, '.gitkeep'), '');
    writeFileSync(join(dir, 'large.bin'), Buffer.alloc(1_000_001, 65));
    const { changes, session } = service(dir);
    const [full] = (await changes.view(session)).workspaces;
    const [summary] = (await changes.view(session, 'summary')).workspaces;
    expect(summary!.diff).toHaveLength(6);
    expect(summary!.diff).toContainEqual(
      expect.objectContaining({ path: '.gitkeep', additions: 0 }),
    );
    for (const file of summary!.diff) {
      const expected = full!.diff.find((other) => other.path === file.path);
      expect(file).toEqual({ ...expected, hunks: [], patchVersion: expect.any(String) });
      expect(await changes.patch(session, dir, file.path, file.patchVersion!)).toEqual(expected);
    }
  });

  it('counts the lines of a large untracked text file, up to 8 MiB', async () => {
    const { dir } = repo();
    writeFileSync(join(dir, 'open.txt'), 'line of text\n'.repeat(100_000) + 'last');
    writeFileSync(join(dir, 'huge.txt'), 'line of text\n'.repeat(700_000));
    writeFileSync(join(dir, 'blob'), Buffer.alloc(2_000_000));
    writeFileSync(join(dir, 'huge-blob'), Buffer.alloc(9 * 1024 * 1024));
    const { changes, session } = service(dir);
    for (const mode of [undefined, 'summary'] as const) {
      const [workspace] = (await changes.view(session, mode)).workspaces;
      const found = workspace!.diff.map(({ path, additions, binary, tooLarge }) => [
        path,
        additions,
        binary,
        tooLarge ?? false,
      ]);
      expect(found.sort()).toEqual([
        ['blob', 0, true, false],
        ['huge-blob', 0, true, false],
        ['huge.txt', 0, false, true],
        ['open.txt', 100_001, false, true],
      ]);
    }
  });

  it('takes the same files for binary before and after git add', async () => {
    const { dir, git } = repo();
    writeFileSync(join(dir, '.gitattributes'), '*.dat -diff\n*.raw diff\n');
    git('add', '.');
    git('commit', '-qm', 'attributes');
    writeFileSync(join(dir, 'small.dat'), 'a\nb\n');
    writeFileSync(join(dir, 'large.dat'), 'line of text\n'.repeat(100_000));
    writeFileSync(join(dir, 'small.raw'), 'a\0\nb\n');
    writeFileSync(join(dir, 'large.raw'), 'line\0of text\n'.repeat(100_000));
    writeFileSync(join(dir, 'early.txt'), 'x'.repeat(7_999) + '\0\n');
    writeFileSync(join(dir, 'late.txt'), 'x'.repeat(8_000) + '\0\n');
    const { changes, session } = service(dir);
    const counts = async (mode?: 'summary') => {
      const [workspace] = (await changes.view(session, mode)).workspaces;
      return workspace!.diff.map((file) => [file.path, file.additions, file.binary]).sort();
    };
    const expected = [
      ['early.txt', 0, true],
      ['large.dat', 0, true],
      ['large.raw', 100_000, false],
      ['late.txt', 1, false],
      ['small.dat', 0, true],
      ['small.raw', 2, false],
    ];
    expect(await counts()).toEqual(expected);
    expect(await counts('summary')).toEqual(expected);
    git('add', '.');
    expect(await counts()).toEqual(expected);
    expect(await counts('summary')).toEqual(expected);
  });

  it('lets other work run while it counts the lines of a large untracked file', async () => {
    const { dir } = repo();
    const path = join(dir, 'large.txt');
    writeFileSync(path, '\n'.repeat(8 * 1024 * 1024));
    let turns = 0;
    const other = setInterval(() => turns++, 0);
    try {
      expect(await untrackedContent(path)).toEqual({ additions: 8 * 1024 * 1024 });
    } finally {
      clearInterval(other);
    }
    expect(turns).toBeGreaterThan(0);
  });

  it('keeps review context while computing import folds, landed edits and coverage in the background', async () => {
    const { dir, git } = repo();
    writeFileSync(join(dir, 'old.ts'), 'export const a = 1;\n');
    writeFileSync(join(dir, 'use.ts'), "import {a} from './old';\n");
    git('add', '.');
    git('commit', '-qm', 'files');
    git('branch', 'feature');
    writeFileSync(join(dir, 'base.txt'), 'landed\n');
    git('commit', '-qam', 'landed');
    git('switch', '-q', 'feature');
    writeFileSync(join(dir, 'base.txt'), 'landed\n');
    git('mv', 'old.ts', 'new.ts');
    writeFileSync(join(dir, 'use.ts'), "import {a} from './new';\n");
    writeFileSync(join(dir, 'code.ts'), 'a\nb\nc\n');
    writeFileSync(join(dir, 'generated.ts'), '// @generated\n');
    const { changes, session, store } = service(dir);
    store.replaceExplanations('s', dir, [
      { title: 'Feature', summary: 'Changes', files: [{ path: 'code.ts', note: 'start here' }] },
    ]);
    store.setReviewed('s', dir, 'code.ts', true);
    store.upsertTestLink('s', {
      root: dir,
      codePath: 'code.ts',
      testPath: 'test.ts',
      notes: [],
      coveragePath: null,
    });
    store.addCoverage('s', {
      root: dir,
      path: 'report',
      format: 'lcov',
      fileTimes: {},
      lines: { 'code.ts': { ran: [1], missed: [2, 3] } },
    });
    const [first] = (await changes.view(session, 'summary')).workspaces;
    expect(first!.detailsPending).toBe(true);
    expect(first!.changes).toContainEqual(
      expect.objectContaining({
        title: 'Feature',
        files: [
          expect.objectContaining({
            reviewed: true,
            note: 'start here',
            tests: [expect.objectContaining({ testPath: 'test.ts' })],
          }),
        ],
      }),
    );
    const [ready] = (await changes.view(session, 'details')).workspaces;
    expect(ready!.changes).toEqual((await changes.view(session)).workspaces[0]!.changes);
    expect(ready!.changes.at(-1)).toMatchObject({ kind: 'landed', files: [{ path: 'base.txt' }] });
    expect(ready!.changes.flatMap((change) => change.files)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'code.ts', uncovered: [[2, 3]] }),
        expect.objectContaining({ path: 'use.ts', role: 'mechanical' }),
        expect.objectContaining({ path: 'generated.ts', role: 'generated' }),
      ]),
    );
    const [cached] = (await changes.view(session, 'summary')).workspaces;
    expect(cached!.changes).toEqual(ready!.changes);
    expect(cached!.diff).toEqual(ready!.diff);
  });

  it('reuses unchanged files, rejects stale patches and checks folder and literal path membership', async () => {
    const { dir, git } = repo();
    writeFileSync(join(dir, 'stable.txt'), 'before\n');
    git('add', '.');
    git('commit', '-qm', 'files');
    writeFileSync(join(dir, 'stable.txt'), 'unchanged\n');
    writeFileSync(join(dir, 'base.txt'), 'after\n');
    const { changes, session } = service(dir);
    const files = async () => (await changes.view(session, 'details')).workspaces[0]!.diff;
    const [base, stable] = await files();
    writeFileSync(join(dir, 'base.txt'), 'later\n');
    const calls = vi.spyOn(processes, 'spawnTree');
    try {
      const [next, same] = await files();
      expect(same!.patchVersion).toBe(stable!.patchVersion);
      expect(next!.patchVersion).not.toBe(base!.patchVersion);
      expect(
        calls.mock.calls
          .filter(([, args]) => args.includes('hash-object') || args.includes('--numstat'))
          .flatMap(([, args]) => args),
      ).not.toContain('stable.txt');
    } finally {
      calls.mockRestore();
    }
    await expect(
      changes.patch(session, dir, 'base.txt', base!.patchVersion!),
    ).rejects.toMatchObject({ code: 'outdated' });
    await expect(
      changes.patch(session, repo().dir, 'stable.txt', stable!.patchVersion!),
    ).rejects.toMatchObject({ code: 'invalid' });
    for (const path of ['*.txt', '../stable.txt', '.git/config'])
      await expect(changes.patch(session, dir, path, stable!.patchVersion!)).rejects.toBeDefined();
  });

  it('defers reading the coverage report and checking file times until details', async () => {
    const { dir } = repo();
    writeFileSync(join(dir, 'base.txt'), 'new line\n');
    const { changes, session, store } = service(dir);
    const report = (missed: number[]) =>
      store.addCoverage('s', {
        root: dir,
        path: 'report',
        format: 'lcov',
        fileTimes: { 'base.txt': 0 },
        lines: { 'base.txt': { ran: [], missed } },
      });
    report([1]);
    const read = vi.spyOn(store, 'latestCoverage');
    const view = async (mode: 'summary' | 'details') =>
      (await changes.view(session, mode)).workspaces[0]!;
    const first = await view('summary');
    expect(read).not.toHaveBeenCalled();
    expect(first.detailsPending).toBe(true);
    expect(first.coverageAt).toBeNull();
    const ready = await view('details');
    expect(ready.coverageStale).toBe(true);
    expect(ready.changes[0]!.files[0]!.uncovered).toEqual([[1, 1]]);
    expect((await view('summary')).detailsPending).toBe(true);
    report([]);
    const replaced = await view('summary');
    expect(read).toHaveBeenCalledTimes(1);
    expect(replaced.changes[0]!.files[0]!.uncovered).toBeNull();
    expect((await view('details')).changes[0]!.files[0]!.uncovered).toEqual([]);
  });

  it.each(['file', 'symlink'])(
    'keeps both sides when replacing a tracked %s with the other type',
    async (before) => {
      const { dir, git } = repo();
      const path = 'base.txt';
      const full = join(dir, path);
      git('config', 'core.symlinks', 'true');
      if (before === 'symlink') {
        unlinkSync(full);
        symlinkSync('old-target', full);
        git('add', path);
        git('commit', '-qm', 'track link');
      }
      unlinkSync(full);
      if (before === 'file') symlinkSync('new-target', full);
      else writeFileSync(full, 'new\n');
      const { changes, session } = service(dir);
      const [file] = (await changes.view(session, 'summary')).workspaces[0]!.diff;
      expect(file).toMatchObject({ status: 'modified', additions: 1, deletions: 1 });
      const patch = await changes.patch(session, dir, path, file!.patchVersion!);
      expect(patch.hunks.flatMap((hunk) => hunk.lines)).toEqual([
        { kind: 'del', oldNo: 1, newNo: null, text: before === 'file' ? 'base' : 'old-target' },
        { kind: 'add', oldNo: null, newNo: 1, text: before === 'file' ? 'new-target' : 'new' },
      ]);
      expect(patch).toMatchObject({ status: 'modified', additions: 1, deletions: 1 });
    },
  );

  it('updates the patch version when an unstaged submodule changes commits', async () => {
    const { dir, git } = repo();
    const sub = repo();
    const path = 'modules/sub';
    git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sub.dir, path);
    git('commit', '-qm', 'track submodule');
    const { changes, session } = service(dir);
    const advance = async (text: string) => {
      writeFileSync(join(dir, path, 'base.txt'), text);
      git(
        '-C',
        path,
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        'commit',
        '-qam',
        text,
      );
      const { diff } = (await changes.view(session, 'summary')).workspaces[0]!;
      const file = diff.find((entry) => entry.path === path);
      return file!.patchVersion!;
    };
    const first = await advance('first');
    const second = await advance('second');
    expect(second).not.toBe(first);
    await expect(changes.patch(session, dir, path, first)).rejects.toMatchObject({
      code: 'outdated',
    });
    await expect(changes.readFile(session, dir, path, false, second)).rejects.toMatchObject({
      code: 'not_found',
    });
    const patch = await changes.patch(session, dir, path, second);
    expect(patch.hunks[0]!.lines.at(-1)!.text).toBe(
      'Subproject commit ' + git('-C', path, 'rev-parse', 'HEAD'),
    );
  });

  it('retries the landed check after a failed target tree read with no further edits', async () => {
    const { dir, git } = repo();
    git('branch', 'feature');
    writeFileSync(join(dir, 'base.txt'), 'landed\n');
    git('commit', '-qam', 'land on main');
    const tip = git('rev-parse', 'HEAD');
    git('switch', '-q', 'feature');
    writeFileSync(join(dir, 'base.txt'), 'landed\n');
    const { changes, session } = service(dir);
    const view = async (mode: 'summary' | 'details') =>
      (await changes.view(session, mode)).workspaces[0]!;
    const spawn = processes.spawnTree;
    const failure = vi
      .spyOn(processes, 'spawnTree')
      .mockImplementation((command, args, options) => {
        if (args.includes('ls-tree') && args.includes(tip)) throw new Error('target unavailable');
        return spawn(command, args, options);
      });
    try {
      expect((await view('details')).changes[0]!.kind).toBe('unexplained');
    } finally {
      failure.mockRestore();
    }
    expect((await view('summary')).detailsPending).toBe(true);
    expect((await view('details')).changes[0]!.kind).toBe('landed');
    expect((await view('summary')).changes[0]!.kind).toBe('landed');
  });

  it.each([
    ['a kill', false],
    ['exit code 1, as on Windows', true],
  ])('keeps no answer of a landed check that ended with %s', async (end, exits) => {
    const { dir, git } = repo();
    // The daemon keeps the answer for the same contents, so each case has its own.
    const text = (first: string, last: string) => `${first}\n\n${end}\n\n\n${last}\n`;
    writeFileSync(join(dir, 'base.txt'), text('one', 'two'));
    git('commit', '-qam', 'lines');
    git('branch', 'feature');
    writeFileSync(join(dir, 'base.txt'), text('ONE', 'TWO'));
    git('commit', '-qam', 'land both edits on main');
    git('switch', '-q', 'feature');
    writeFileSync(join(dir, 'base.txt'), text('ONE', 'two'));
    const { changes, session } = service(dir);
    const kind = async () =>
      (await changes.view(session, 'details')).workspaces[0]!.changes[0]!.kind;
    const limit = new AbortController();
    const stopped = vi.spyOn(processes, 'stopTree');
    if (exits) stopped.mockImplementation(() => {});
    let killed = false;
    const spawnTree = processes.spawnTree;
    const spawned = vi
      .spyOn(processes, 'spawnTree')
      .mockImplementation((command, args, options) => {
        if (!args.includes('merge-file')) return spawnTree(command, args, options);
        const child = exits
          ? spawnTree(process.execPath, ['-e', 'process.exit(1)'], options)
          : spawnTree(command, args, options);
        // After this call returns, git.ts listens to the signal.
        queueMicrotask(() => {
          limit.abort();
          killed = stopped.mock.calls.some(([stoppedChild]) => stoppedChild === child);
        });
        return child;
      });
    try {
      await expect(withGitSignal(limit.signal, kind)).rejects.toThrow();
      expect(killed).toBe(true);
    } finally {
      spawned.mockRestore();
      stopped.mockRestore();
    }
    expect(await kind()).toBe('landed');
  });

  it('identifies symlinks whose patch stays the same when the preview content changes', async () => {
    const { dir } = repo();
    symlinkSync('base.txt', join(dir, 'alias.txt'));
    const { changes, session } = service(dir);
    const alias = async () =>
      (await changes.view(session, 'summary')).workspaces[0]!.diff.find(
        (file) => file.path === 'alias.txt',
      )!;
    const listed = await alias();
    expect(listed).toMatchObject({ symlink: true });
    writeFileSync(join(dir, 'base.txt'), 'new content\n');
    expect((await alias()).patchVersion).toBe(listed.patchVersion);
    expect(await changes.readFile(session, dir, listed.path)).toBe('new content\n');
  });

  it('uses only own coverage entries for paths that match Object prototype names', async () => {
    const { dir } = repo();
    const names = ['constructor', 'toString', '__proto__'];
    for (const path of names) writeFileSync(join(dir, path), 'added\n');
    const { changes, session, store } = service(dir);
    const report = (paths: string[]) =>
      store.addCoverage('s', {
        root: dir,
        path: 'report',
        format: 'lcov',
        fileTimes: {},
        lines: Object.fromEntries(paths.map((path) => [path, { ran: [], missed: [1] }])),
      });
    const uncovered = async (mode?: 'details') => {
      const { workspaces } = await changes.view(session, mode);
      return workspaces[0]!.changes.flatMap((change) => change.files.map((file) => file.uncovered));
    };
    report([]);
    expect(await uncovered('details')).toEqual([null, null, null]);
    expect(await uncovered()).toEqual([null, null, null]);
    report(names);
    expect(await uncovered('details')).toEqual(names.map(() => [[1, 1]]));
    expect(await uncovered()).toEqual(names.map(() => [[1, 1]]));
  });

  it.skipIf(windowsLacks('names with these characters'))(
    'opens a tracked patch with a tab and emoji in its quoted name',
    async () => {
      const { dir, git } = repo();
      const path = 'a\t😀.ts';
      writeFileSync(join(dir, path), 'before\n');
      git('add', '.');
      git('commit', '-qm', 'quoted file');
      writeFileSync(join(dir, path), 'after\n');
      const { changes, session } = service(dir);
      const [summary] = (await changes.view(session, 'summary')).workspaces[0]!.diff;
      expect(summary!.path).toBe(path);
      const patch = await changes.patch(session, dir, path, summary!.patchVersion!);
      expect(patch.path).toBe(path);
      expect(patch.hunks[0]!.lines).toContainEqual(
        expect.objectContaining({ kind: 'add', text: 'after' }),
      );
    },
  );
});
