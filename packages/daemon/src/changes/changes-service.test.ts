import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { windowsLacks } from '../../../../test/platform.ts';
import { memoryStore, sessionRecord } from '../../test/helpers.ts';
import { MARKER_FILE } from '../worktrees/hooks.ts';
import { testRepo } from '../worktrees/test-repo.ts';
import { ChangesService, workspaceDiff } from './changes-service.ts';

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
