import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, basename, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { slashed, windowsLacks } from '../../../../test/platform.ts';
import {
  currentBranch,
  diffText,
  fetchBranch,
  fetchFromOrigin,
  filesCommittedSince,
  gitRecords,
  GitTimeout,
  headCommit,
  headCommitOrFail,
  oldestFirst,
  uncommittedFiles,
  uncommittedFilesOrFail,
  filesOnRef,
  generatedByAttributes,
  repoFiles,
  repoRoot,
  repository,
  resolveBase,
  showFile,
  untrackedFiles,
  withGitSignal,
  withoutRepoFilters,
} from './git.ts';
import * as processes from '../processes/stop-tree.ts';
import {
  gitThatCannotListConfig,
  gitThatHoldsFirstFetch,
  testRepo,
} from '../worktrees/test-repo.ts';

function repo(): { dir: string; git: (...args: string[]) => string } {
  const dir = mkdtempSync(join(tmpdir(), 'sessionhub-git-'));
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

function commit(git: (...args: string[]) => string, dir: string, file: string, text: string) {
  writeFileSync(join(dir, file), text);
  git('add', '.');
  git('commit', '-q', '-m', file);
}

describe('repository', () => {
  it('names the main checkout and the worktree of a folder in a linked worktree', async () => {
    const { dir, git } = repo();
    const worktree = join(dir, '.claude', 'worktrees', 'fix-restore');
    git('worktree', 'add', '-q', worktree, '-b', 'fix/restore');
    mkdirSync(join(worktree, 'src'));
    const main = realpathSync(dir);
    expect(await repository(join(worktree, 'src'))).toEqual({
      main,
      worktree: join(main, '.claude', 'worktrees', 'fix-restore'),
    });
  });

  it('names only the main checkout of a folder in it', async () => {
    const { dir } = repo();
    expect(await repository(dir)).toEqual({ main: realpathSync(dir), worktree: null });
  });

  it('finds no repository outside one', async () => {
    expect(await repository(mkdtempSync(join(tmpdir(), 'sessionhub-plain-')))).toBeNull();
  });
});

describe('gitRecords', () => {
  it('keeps only the records that pass, with their spaces', async () => {
    const { dir } = repo();
    writeFileSync(join(dir, ' keep me '), 'a\n');
    writeFileSync(join(dir, 'drop.txt'), 'b\n');
    const records = await gitRecords(dir, ['ls-files', '--others', '-z'], (record) =>
      record.includes('keep'),
    );
    expect(records).toEqual([' keep me ']);
  });
});

describe('repoRoot', () => {
  it.skipIf(windowsLacks('names with these characters'))(
    'keeps a space at the end of the folder name',
    async () => {
      const { dir } = repo();
      const spaced = `${dir} `;
      renameSync(dir, spaced);
      expect(await repoRoot(spaced)).toBe(realpathSync(spaced));
    },
  );
});

describe('uncommittedFilesOrFail', () => {
  it('lists the uncommitted files', async () => {
    const { dir } = repo();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    expect(await uncommittedFilesOrFail(dir)).toEqual(['notes.txt']);
  });

  it('rejects when git status fails, where uncommittedFiles gives an empty list', async () => {
    const { dir } = repo();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    writeFileSync(join(dir, '.git', 'index'), 'broken');
    await expect(uncommittedFilesOrFail(dir)).rejects.toThrow();
    expect(await uncommittedFiles(dir)).toEqual([]);
  });
});

/** A repository whose configuration includes a FIFO that no one writes, so each git call in it hangs. */
function hangingRepo(): string {
  const { dir, git } = repo();
  const fifo = join(mkdtempSync(join(tmpdir(), 'sessionhub-fifo-')), 'config');
  execFileSync('mkfifo', [fifo]);
  git('config', 'include.path', fifo);
  return dir;
}

describe('git calls with a time limit', () => {
  it.skipIf(windowsLacks('FIFOs'))(
    'uncommittedFilesOrFail gives up after its time limit',
    async () => {
      const started = Date.now();
      await expect(uncommittedFilesOrFail(hangingRepo(), 200)).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(5000);
    },
  );

  it.skipIf(windowsLacks('FIFOs'))('headCommitOrFail gives up after its time limit', async () => {
    const started = Date.now();
    await expect(headCommitOrFail(hangingRepo(), 200)).rejects.toThrow(GitTimeout);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe('headCommitOrFail', () => {
  it('gives the commit of HEAD', async () => {
    const { dir, git } = repo();
    expect(await headCommitOrFail(dir)).toBe(git('rev-parse', 'HEAD'));
  });

  it('rejects when HEAD cannot be read, where headCommit gives null', async () => {
    const { dir } = repo();
    writeFileSync(join(dir, '.git', 'refs', 'heads', 'main'), 'broken\n');
    await expect(headCommitOrFail(dir)).rejects.toThrow();
    expect(await headCommit(dir)).toBeNull();
  });
});

describe('oldestFirst', () => {
  /** A repository, and a commit with the committer time `minute` on top of `parent`. */
  const history = () => {
    const { dir, git } = repo();
    const at = (minute: number, parent = 'main') => {
      git('checkout', '-q', '--detach', parent);
      vi.stubEnv('GIT_COMMITTER_DATE', `2026-01-01T00:${minute}:00Z`);
      git('commit', '-q', '--allow-empty', '-m', `${minute}`);
      vi.unstubAllEnvs();
      return git('rev-parse', 'HEAD');
    };
    return { dir, at };
  };

  it('puts a commit after its ancestors, also when its time is earlier', async () => {
    const { dir, at } = history();
    const first = at(50);
    const second = at(40, at(45, first));
    const third = at(30, second);
    expect(await oldestFirst(dir, [second, third, first])).toEqual([first, second, third]);
    expect(await oldestFirst(dir, [third, second])).toEqual([second, third]);
  });

  it('puts commits without a common line in the order of their time', async () => {
    const { dir, at } = history();
    const [late, early] = [at(50), at(20)];
    expect(await oldestFirst(dir, [late, early])).toEqual([early, late]);
  });

  it('gives one commit as it is, and nothing for no commits or an unknown commit', async () => {
    const { dir, at } = history();
    const only = at(20);
    expect(await oldestFirst(dir, [only])).toEqual([only]);
    expect(await oldestFirst(dir, [])).toEqual([]);
    expect(await oldestFirst(dir, [only, 'a'.repeat(40)])).toEqual([]);
  });
});

describe('resolveBase', () => {
  it('starts a stacked branch at the branch that its pull request merges into', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/a');
    commit(git, dir, 'a.txt', 'a\n');
    const tipOfA = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'b.txt', 'b\n');
    expect(await resolveBase(dir, 'feat/a')).toEqual({
      commit: tipOfA,
      ref: 'feat/a',
      tip: 'feat/a',
      mirror: null,
    });
  });

  it('falls back to the default branch when the base branch does not exist here', async () => {
    const { dir, git } = repo();
    const init = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'b.txt', 'b\n');
    const main = { commit: init, ref: 'main', tip: 'main', mirror: null };
    expect(await resolveBase(dir, 'feat/gone')).toEqual(main);
    expect(await resolveBase(dir)).toEqual(main);
  });
});

describe('filesOnRef', () => {
  it('checks committed edits outside a sparse checkout against the base', async () => {
    const { dir, git } = repo();
    const path = 'lines.txt';
    const original = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n';
    commit(git, dir, path, original);
    const since = git('rev-parse', 'HEAD');
    git('switch', '-qc', 'feature');
    const partial = original.replace('one', 'ONE');
    commit(git, dir, path, partial);
    git('switch', '-q', 'main');
    commit(git, dir, path, partial.replace('seven', 'SEVEN'));
    git('switch', '-q', 'feature');
    git('sparse-checkout', 'set', '--no-cone', '/base.txt');
    expect(existsSync(join(dir, path))).toBe(false);
    const check = () =>
      filesOnRef(dir, 'main', [{ path, status: 'modified' }], null, since, { committed: true });
    expect(await check()).toEqual(new Set([path]));
    git('sparse-checkout', 'disable');
    commit(git, dir, path, partial.replace('four', 'FOUR'));
    git('sparse-checkout', 'set', '--no-cone', '/base.txt');
    expect(await check()).toEqual(new Set());
  });

  it('checks the squash tree in a blobless mirror after the base advances', async () => {
    const { dir, git } = repo();
    git('switch', '-qc', 'feature');
    commit(git, dir, 'feature.txt', 'feature\n');
    const afterSquash = git('rev-parse', 'HEAD');
    const remote = repo();
    remote.git('fetch', '-q', dir, 'main', 'feature');
    remote.git('switch', '-qc', 'base', git('rev-parse', 'main'));
    commit(remote.git, remote.dir, 'base.txt', 'at merge\n');
    remote.git('merge', '--squash', '-q', afterSquash);
    remote.git('commit', '-qm', 'squash');
    const merge = remote.git('rev-parse', 'HEAD');
    commit(remote.git, remote.dir, 'base.txt', 'newer\n');
    const tip = remote.git('rev-parse', 'HEAD');
    remote.git('config', 'uploadpack.allowFilter', 'true');
    const mirror = mkdtempSync(join(tmpdir(), 'sessionhub-mirror-'));
    remote.git('clone', '--bare', '-q', '--filter=blob:none', `file://${remote.dir}`, mirror);
    const check = () =>
      filesOnRef(dir, tip, [{ path: 'base.txt', status: 'modified' }], mirror, merge, {
        committed: true,
        afterSquash,
      });
    commit(git, dir, 'base.txt', 'at merge\n');
    expect(await check()).toEqual(new Set(['base.txt']));
    commit(git, dir, 'base.txt', 'base\n');
    expect(await check()).toEqual(new Set());
  });

  it.each([false, true])(
    'recognizes part of an edit present at squash time (mirror: %s)',
    async (mirrored) => {
      const { dir, git } = repo();
      const path = 'lines.txt';
      const original = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n';
      commit(git, dir, path, original);
      git('switch', '-qc', 'feature');
      commit(git, dir, 'feature.txt', 'feature\n');
      const afterSquash = git('rev-parse', 'HEAD');
      const upstream = mirrored ? repo() : { dir, git };
      if (mirrored) {
        upstream.git('fetch', '-q', dir, 'main', 'feature');
        upstream.git('switch', '-qc', 'base', git('rev-parse', 'main'));
      } else git('switch', '-q', 'main');
      const partial = original.replace('one', 'ONE');
      commit(upstream.git, upstream.dir, path, partial.replace('seven', 'SEVEN'));
      upstream.git('merge', '--squash', '-q', afterSquash);
      upstream.git('commit', '-qm', 'squash');
      const merge = upstream.git('rev-parse', 'HEAD');
      commit(upstream.git, upstream.dir, path, original.replace('seven', 'SEVEN'));
      const tip = upstream.git('rev-parse', 'HEAD');
      upstream.git('rm', '-q', path);
      upstream.git('commit', '-qm', 'delete file');
      const deleted = upstream.git('rev-parse', 'HEAD');
      git('switch', '-q', 'feature');
      const check = (ref: string) =>
        filesOnRef(
          dir,
          ref,
          [{ path, status: 'modified' }],
          mirrored ? join(upstream.dir, '.git') : null,
          merge,
          { committed: true, afterSquash },
        );
      commit(git, dir, path, partial);
      for (const ref of [merge, tip, deleted]) expect(await check(ref)).toEqual(new Set([path]));
      commit(git, dir, path, partial.replace('four', 'FOUR'));
      for (const ref of [merge, tip, deleted]) expect(await check(ref)).toEqual(new Set());
    },
  );

  it('finds the files that a squash merge already put on the base branch', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'a.txt', 'from the merged pull request\n');
    commit(git, dir, 'b.txt', 'this pull request\n');
    git('rm', '-q', 'base.txt');
    git('commit', '-q', '-m', 'remove base');
    git('switch', '-q', 'main');
    commit(git, dir, 'a.txt', 'from the merged pull request\n');
    git('switch', '-q', 'feat/b');
    const landed = await filesOnRef(dir, 'main', [
      { path: 'a.txt', status: 'added' },
      { path: 'b.txt', status: 'added' },
      { path: 'base.txt', status: 'deleted' },
    ]);
    expect([...landed]).toEqual(['a.txt']);
  });

  it('finds a file that the base branch had after the merge base and changed again later', async () => {
    const { dir, git } = repo();
    const since = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'a.txt', 'from the merged pull request\n');
    git('switch', '-q', 'main');
    commit(git, dir, 'a.txt', 'from the merged pull request\n');
    commit(git, dir, 'a.txt', 'a later pull request\n');
    git('switch', '-q', 'feat/b');
    const candidates = [{ path: 'a.txt', status: 'added' }];
    expect([...(await filesOnRef(dir, 'main', candidates))]).toEqual([]);
    expect([...(await filesOnRef(dir, 'main', candidates, null, since))]).toEqual(['a.txt']);
  });

  it('does not count a file whose copy the base branch never had after the merge base', async () => {
    const { dir, git } = repo();
    const since = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'a.txt', 'only on the branch\n');
    git('switch', '-q', 'main');
    commit(git, dir, 'a.txt', 'something else\n');
    git('switch', '-q', 'feat/b');
    expect([
      ...(await filesOnRef(dir, 'main', [{ path: 'a.txt', status: 'added' }], null, since)),
    ]).toEqual([]);
  });

  it('finds a change that the base branch holds together with a change of other lines', async () => {
    const { dir, git } = repo();
    commit(git, dir, 'a.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n');
    const since = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'a.txt', 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n');
    git('switch', '-q', 'main');
    commit(git, dir, 'a.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n');
    commit(git, dir, 'a.txt', 'ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n');
    git('switch', '-q', 'feat/b');
    const candidates = [{ path: 'a.txt', status: 'modified' }];
    expect([...(await filesOnRef(dir, 'main', candidates))]).toEqual([]);
    expect([...(await filesOnRef(dir, 'main', candidates, null, since))]).toEqual(['a.txt']);
  });

  it('does not count a change that the base branch does not hold', async () => {
    const { dir, git } = repo();
    commit(git, dir, 'a.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n');
    const since = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'a.txt', 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n');
    git('switch', '-q', 'main');
    commit(git, dir, 'a.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n');
    git('switch', '-q', 'feat/b');
    expect([
      ...(await filesOnRef(dir, 'main', [{ path: 'a.txt', status: 'modified' }], null, since)),
    ]).toEqual([]);
  });

  it('finds a held change in a file whose checkout has other line endings', async () => {
    const { dir, git } = repo();
    writeFileSync(join(dir, '.gitattributes'), 'a.txt text eol=crlf\n');
    commit(git, dir, 'a.txt', 'one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\n');
    const since = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'a.txt', 'ONE\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\n');
    git('switch', '-q', 'main');
    commit(git, dir, 'a.txt', 'ONE\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nSEVEN\r\n');
    git('switch', '-q', 'feat/b');
    expect([
      ...(await filesOnRef(dir, 'main', [{ path: 'a.txt', status: 'modified' }], null, since)),
    ]).toEqual(['a.txt']);
  });

  /** `main` holds the edit of the branch feat/b to `name` together with a change of another line. */
  function heldEdit(name: string) {
    const { dir, git } = repo();
    commit(git, dir, name, 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n');
    const since = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, name, 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n');
    git('switch', '-q', 'main');
    commit(git, dir, name, 'ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n');
    git('switch', '-q', 'feat/b');
    const landed = async (root = dir) => [
      ...(await filesOnRef(root, 'main', [{ path: name, status: 'modified' }], null, since)),
    ];
    return { dir, git, landed };
  }

  it('compares an edit that several worktrees share one time', async () => {
    const { dir, git, landed } = heldEdit('shared.txt');
    const second = join(mkdtempSync(join(tmpdir(), 'sessionhub-git-')), 'second');
    git('worktree', 'add', '-q', second, '-b', 'feat/c');
    const calls = vi.spyOn(processes, 'spawnTree');
    try {
      expect(await Promise.all([landed(dir), landed(second)])).toEqual([
        ['shared.txt'],
        ['shared.txt'],
      ]);
      expect(await landed(second)).toEqual(['shared.txt']);
      expect(calls.mock.calls.filter(([, args]) => args.includes('merge-file'))).toHaveLength(1);
    } finally {
      calls.mockRestore();
    }
  });

  it('compares an edit again after a comparison that git could not finish', async () => {
    const { landed } = heldEdit('unfinished.txt');
    const spawnTree = processes.spawnTree;
    const failure = vi
      .spyOn(processes, 'spawnTree')
      .mockImplementation((command, args, options) =>
        spawnTree(
          command,
          args.includes('merge-file') ? ['rev-parse', '--verify', 'none'] : args,
          options,
        ),
      );
    try {
      expect(await landed()).toEqual([]);
    } finally {
      failure.mockRestore();
    }
    expect(await landed()).toEqual(['unfinished.txt']);
  });

  it('lets a second worktree compare for itself when the comparison that it waits for fails', async () => {
    const { dir, git, landed } = heldEdit('waiting.txt');
    const second = join(mkdtempSync(join(tmpdir(), 'sessionhub-git-')), 'second');
    git('worktree', 'add', '-q', second, '-b', 'feat/c');
    const spawnTree = processes.spawnTree;
    let failures = 0;
    const failure = vi
      .spyOn(processes, 'spawnTree')
      .mockImplementation((command, args, options) => {
        const fails = args.includes('merge-file') && failures++ === 0;
        return spawnTree(command, fails ? ['rev-parse', '--verify', 'none'] : args, options);
      });
    try {
      const results = await Promise.all([landed(dir), landed(second)]);
      expect(results.flat()).toEqual(['waiting.txt']);
    } finally {
      failure.mockRestore();
    }
  });

  it('compares an edit again after its line endings change with the attributes', async () => {
    const { dir, landed } = heldEdit('endings.txt');
    expect(await landed()).toEqual(['endings.txt']);
    writeFileSync(join(dir, '.gitattributes'), 'endings.txt text eol=crlf\n');
    expect(await landed()).toEqual([]);
  });

  it('compares an edit again after the older crlf attribute changes', async () => {
    const { dir, git, landed } = heldEdit('older.txt');
    git('config', 'core.autocrlf', 'true');
    expect(await landed()).toEqual([]);
    writeFileSync(join(dir, '.gitattributes'), 'older.txt crlf=input\n');
    expect(await landed()).toEqual(['older.txt']);
  });

  it('compares an edit each time when a filter program converts the file', async () => {
    const { dir, landed } = heldEdit('filtered.txt');
    writeFileSync(join(dir, '.gitattributes'), 'filtered.txt filter=swap\n');
    const home = mkdtempSync(join(tmpdir(), 'sessionhub-git-'));
    const rules = join(home, 'rules.sed');
    writeFileSync(rules, '');
    writeFileSync(
      join(home, 'config'),
      `[filter "swap"]\n\tsmudge = "sed -f '${slashed(rules)}'"\n`,
    );
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(home, 'config'));
    try {
      expect(await landed()).toEqual(['filtered.txt']);
      writeFileSync(rules, 's/ONE/one/\n');
      expect(await landed()).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('compares the bytes of a file that is not UTF-8', async () => {
    const { dir, git } = repo();
    const bytes = (last: number) => Buffer.from([0x61, 0x0a, last, 0x0a]);
    writeFileSync(join(dir, 'a.bin'), bytes(0xe9));
    git('add', '.');
    git('commit', '-q', '-m', 'a');
    const since = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    writeFileSync(join(dir, 'a.bin'), bytes(0xeb));
    git('commit', '-q', '-am', 'branch');
    git('switch', '-q', 'main');
    writeFileSync(join(dir, 'a.bin'), bytes(0xea));
    git('commit', '-q', '-am', 'main');
    git('switch', '-q', 'feat/b');
    expect([
      ...(await filesOnRef(dir, 'main', [{ path: 'a.bin', status: 'modified' }], null, since)),
    ]).toEqual([]);
  });

  it.skipIf(windowsLacks('file modes'))(
    'does not count a change of the executable bit that the base branch does not have',
    async () => {
      const { dir, git } = repo();
      commit(git, dir, 'a.sh', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n');
      const since = git('rev-parse', 'HEAD');
      git('switch', '-q', '-c', 'feat/b');
      chmodSync(join(dir, 'a.sh'), 0o755);
      git('commit', '-q', '-am', 'executable');
      git('switch', '-q', 'main');
      commit(git, dir, 'a.sh', 'one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n');
      git('switch', '-q', 'feat/b');
      expect([
        ...(await filesOnRef(dir, 'main', [{ path: 'a.sh', status: 'modified' }], null, since)),
      ]).toEqual([]);
    },
  );

  it('recognizes a committed mode change alongside unrelated text edits', async () => {
    const { dir, git } = repo();
    git('config', 'core.filemode', 'false');
    const since = git('rev-parse', 'HEAD');
    git('switch', '-qc', 'feature');
    git('update-index', '--chmod=+x', 'base.txt');
    git('commit', '-qm', 'executable');
    git('switch', '-q', 'main');
    commit(git, dir, 'base.txt', 'other text\n');
    git('update-index', '--chmod=+x', 'base.txt');
    git('commit', '-qm', 'also executable');
    git('switch', '-q', 'feature');
    const files = [{ path: 'base.txt', status: 'modified' }];
    expect(await filesOnRef(dir, 'main', files, null, since, { committed: true })).toEqual(
      new Set(['base.txt']),
    );
  });

  it('uses the indexed symlink type and the current target when symlinks are disabled', async () => {
    const { dir, git } = repo();
    git('config', 'core.symlinks', 'false');
    writeFileSync(join(dir, 'link'), 'base.txt');
    const blob = git('hash-object', '-w', 'link');
    git('update-index', '--add', '--cacheinfo', '120000', blob, 'link');
    git('commit', '-qm', 'link');
    const files = [{ path: 'link', status: 'added' }];
    expect(await filesOnRef(dir, 'main', files)).toEqual(new Set(['link']));
    writeFileSync(join(dir, 'link'), 'other.txt');
    expect(await filesOnRef(dir, 'main', files)).toEqual(new Set());
    writeFileSync(join(dir, 'link'), 'base.txt');
    git('config', 'core.symlinks', 'true');
    expect(await filesOnRef(dir, 'main', files)).toEqual(new Set());
  });

  it('uses the index mode when Git ignores filesystem modes', async () => {
    const { dir, git } = repo();
    git('config', 'core.filemode', 'false');
    git('update-index', '--chmod=+x', 'base.txt');
    git('commit', '-qm', 'executable');
    const files = [{ path: 'base.txt', status: 'modified' }];
    expect(await filesOnRef(dir, 'main', files)).toEqual(new Set(['base.txt']));
    git('update-index', '--chmod=-x', 'base.txt');
    expect(await filesOnRef(dir, 'main', files)).toEqual(new Set());
  });

  it('reads the mode as git does, from the execute bit of the owner', async () => {
    const { dir, git } = repo();
    commit(git, dir, 'a.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n');
    const since = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'a.txt', 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n');
    git('switch', '-q', 'main');
    commit(git, dir, 'a.txt', 'ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n');
    git('switch', '-q', 'feat/b');
    chmodSync(join(dir, 'a.txt'), 0o654);
    expect([
      ...(await filesOnRef(dir, 'main', [{ path: 'a.txt', status: 'modified' }], null, since)),
    ]).toEqual(['a.txt']);
  });

  it('compares a changed symlink by its target, not by the file that it points to', async () => {
    const { dir, git } = repo();
    writeFileSync(join(dir, 'two.txt'), 'one.txt');
    symlinkSync('one.txt', join(dir, 'link'));
    git('add', '.');
    git('commit', '-q', '-m', 'link');
    const since = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    rmSync(join(dir, 'link'));
    symlinkSync('two.txt', join(dir, 'link'));
    git('commit', '-q', '-am', 'retarget');
    git('switch', '-q', 'main');
    commit(git, dir, 'base.txt', 'later\n');
    git('switch', '-q', 'feat/b');
    expect([
      ...(await filesOnRef(dir, 'main', [{ path: 'link', status: 'modified' }], null, since)),
    ]).toEqual([]);
  });

  it('counts a deletion as landed when the base branch deleted the file and added it back later', async () => {
    const { dir, git } = repo();
    const since = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    git('rm', '-q', 'base.txt');
    git('commit', '-q', '-m', 'remove');
    git('switch', '-q', 'main');
    git('rm', '-q', 'base.txt');
    git('commit', '-q', '-m', 'remove');
    commit(git, dir, 'base.txt', 'back again\n');
    git('switch', '-q', 'feat/b');
    expect([
      ...(await filesOnRef(dir, 'main', [{ path: 'base.txt', status: 'deleted' }], null, since)),
    ]).toEqual(['base.txt']);
  });

  it('counts a deletion as landed when the base branch deleted the file too', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/b');
    git('rm', '-q', 'base.txt');
    git('commit', '-q', '-m', 'remove');
    git('switch', '-q', 'main');
    git('rm', '-q', 'base.txt');
    git('commit', '-q', '-m', 'remove');
    git('switch', '-q', 'feat/b');
    expect([...(await filesOnRef(dir, 'main', [{ path: 'base.txt', status: 'deleted' }]))]).toEqual(
      ['base.txt'],
    );
  });

  it('compares uncommitted changes too', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/b');
    writeFileSync(join(dir, 'base.txt'), 'edited\n');
    expect([
      ...(await filesOnRef(dir, 'main', [{ path: 'base.txt', status: 'modified' }])),
    ]).toEqual([]);
  });

  it('skips a changed symlink to a folder and a submodule instead of failing', async () => {
    const { dir, git } = repo();
    const sub = repo();
    git('switch', '-q', '-c', 'feat/b');
    mkdirSync(join(dir, 'target'));
    writeFileSync(join(dir, 'target/f.txt'), 'f\n');
    symlinkSync('target', join(dir, 'link'));
    git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sub.dir, 'sub');
    commit(git, dir, 'a.txt', 'a\n');
    expect([
      ...(await filesOnRef(dir, 'main', [
        { path: 'link', status: 'added' },
        { path: 'sub', status: 'added' },
        { path: 'a.txt', status: 'added' },
      ])),
    ]).toEqual([]);
  });

  it('compares a symlink by the path it points to, not by the file there', async () => {
    const { dir, git } = repo();
    writeFileSync(join(dir, 'one.txt'), 'same\n');
    writeFileSync(join(dir, 'two.txt'), 'same\n');
    symlinkSync('one.txt', join(dir, 'link'));
    git('add', '.');
    git('commit', '-q', '-m', 'link');
    git('switch', '-q', '-c', 'feat/b');
    rmSync(join(dir, 'link'));
    symlinkSync('two.txt', join(dir, 'link'));
    expect([...(await filesOnRef(dir, 'main', [{ path: 'link', status: 'modified' }]))]).toEqual(
      [],
    );
    rmSync(join(dir, 'link'));
    symlinkSync('one.txt', join(dir, 'link'));
    expect([...(await filesOnRef(dir, 'main', [{ path: 'link', status: 'modified' }]))]).toEqual([
      'link',
    ]);
  });
});

describe('filesOnRef with unusual names', () => {
  it.skipIf(windowsLacks('names with these characters'))(
    'finds landed files whose names git would quote or that hold a newline, tab or glob',
    async () => {
      const { dir, git } = repo();
      const names = ['"quoted".txt', 'new\nline.txt', 'tab\there.txt', '*.txt', ' lead.txt'];
      git('switch', '-q', '-c', 'feat/b');
      for (const name of names) writeFileSync(join(dir, name), `${name}\n`);
      git('add', '.');
      git('commit', '-q', '-m', 'names');
      git('switch', '-q', 'main');
      for (const name of names.slice(0, 4)) writeFileSync(join(dir, name), `${name}\n`);
      git('add', '.');
      git('commit', '-q', '-m', 'same names on main');
      git('switch', '-q', 'feat/b');
      const landed = await filesOnRef(
        dir,
        'main',
        names.map((path) => ({ path, status: 'added' })),
      );
      expect([...landed].sort()).toEqual(names.slice(0, 4).sort());
    },
  );

  it('counts nothing as landed when git cannot read the ref', async () => {
    const { dir } = repo();
    expect([
      ...(await filesOnRef(dir, 'no-such-ref', [{ path: 'gone.txt', status: 'deleted' }])),
    ]).toEqual([]);
  });
});

describe('generatedByAttributes', () => {
  it('reads the attributes of more paths than one command line holds', async () => {
    const { dir } = repo();
    writeFileSync(join(dir, '.gitattributes'), 'gen/** linguist-generated\n');
    const paths = Array.from({ length: 50_000 }, (_, index) => `gen/${'x'.repeat(40)}${index}.ts`);
    const generated = await generatedByAttributes(dir, [...paths, 'src/a.ts']);
    expect(generated.size).toBe(50_000);
    expect(generated.has('src/a.ts')).toBe(false);
  });

  it('gives no paths when git exits before it reads a large input', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-norepo-'));
    const paths = Array.from({ length: 200_000 }, (_, index) => `some/long/path/file${index}.ts`);
    await expect(generatedByAttributes(dir, paths)).resolves.toEqual(new Set());
  });
});

/** A shell script at `path` that appends its name to `marker`, and then runs `then`. */
function script(path: string, marker: string, then = 'exit 1'): string {
  writeFileSync(
    path,
    `#!/bin/sh\necho ${JSON.stringify(slashed(path))} >> '${slashed(marker)}'\n${then}\n`,
  );
  chmodSync(path, 0o755);
  return slashed(path);
}

/** Runs `body` with `config` as the global git configuration and no system one. */
async function withGlobalConfig<T>(config: string, body: () => Promise<T>): Promise<T> {
  const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-gitconfig-')), 'gitconfig');
  writeFileSync(file, config);
  const names = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_SSH_COMMAND', 'GIT_SSH'];
  const saved = names.map((name) => process.env[name]);
  process.env.GIT_CONFIG_GLOBAL = file;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  delete process.env.GIT_SSH_COMMAND;
  delete process.env.GIT_SSH;
  try {
    return await body();
  } finally {
    names.forEach((name, index) => {
      if (saved[index] === undefined) delete process.env[name];
      else process.env[name] = saved[index];
    });
  }
}

/** An empty folder for the mirrors of a test. */
function mirrorsDir(): string {
  return join(mkdtempSync(join(tmpdir(), 'sessionhub-mirrors-')), 'mirrors');
}

/**
 * Runs git in the mirror of acme/widgets in `mirrors`. Git fetches no missing object, so a
 * check for an object sees only what the mirror holds.
 */
function inMirror(mirrors: string, ...args: string[]): string {
  return execFileSync('git', ['--git-dir', join(mirrors, 'acme', 'widgets.git'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
  }).trim();
}

/** The refs and the object count of the repository in `dir`, to show that nothing wrote there. */
function stateOf(dir: string): string {
  const run = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  return run('for-each-ref') + run('count-objects', '-v');
}

// Each test runs many git processes and real fetches, which take longer than 5 s on a busy
// machine. A test that ran out of time would go on in the background and change the global
// git configuration of the tests after it.
describe('fetchBranch', manyGitCommands, () => {
  it('fetches <branch> from github.com into the mirror with the ssh command of the user, and writes nothing into the repository', async () => {
    const remote = repo();
    const { dir, git } = repo();
    const marker = join(dir, 'ran');
    git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
    git('config', 'core.sshCommand', script(join(dir, 'repo-ssh.sh'), marker));
    git('config', 'core.alternateRefsCommand', script(join(dir, 'refs.sh'), marker));
    script(join(dir, '.git', 'hooks', 'reference-transaction'), marker, 'exit 0');
    const userSsh = script(
      join(dir, 'user-ssh.sh'),
      marker,
      `exec git-upload-pack '${slashed(remote.dir)}'`,
    );
    commit(remote.git, remote.dir, 'new.txt', 'new\n');
    const before = stateOf(dir);
    const mirrors = mirrorsDir();
    const fetched = await withGlobalConfig(`[core]\n\tsshCommand = ${userSsh}\n`, () =>
      fetchBranch(dir, 'main', mirrors, 'acme/widgets'),
    );
    expect(fetched).toBe('fetched');
    expect(inMirror(mirrors, 'rev-parse', 'refs/remotes/origin/main')).toBe(
      remote.git('rev-parse', 'HEAD'),
    );
    expect(stateOf(dir)).toBe(before);
    expect(new Set(readFileSync(marker, 'utf8').trim().split('\n'))).toEqual(new Set([userSsh]));
  });

  it('uses GIT_SSH of the user when no configuration of the user names an ssh command', async () => {
    const remote = repo();
    const { dir, git } = repo();
    const marker = join(dir, 'ran');
    git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
    const userSsh = script(
      join(dir, 'user ssh'),
      marker,
      `exec git-upload-pack '${slashed(remote.dir)}'`,
    );
    const fetched = await withGlobalConfig('', async () => {
      process.env.GIT_SSH = userSsh;
      return fetchBranch(dir, 'main', mirrorsDir(), 'acme/widgets');
    });
    expect(fetched).toBe('fetched');
    expect(readFileSync(marker, 'utf8')).toContain(userSsh);
  });

  it('downloads only the new objects on the second fetch', async () => {
    const remote = repo();
    for (let index = 0; index < 30; index++)
      commit(remote.git, remote.dir, `f${index}.txt`, `${index}\n`);
    const { dir, git } = repo();
    git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
    const userSsh = script(
      join(dir, 'user-ssh.sh'),
      join(dir, 'ran'),
      `exec git-upload-pack '${slashed(remote.dir)}'`,
    );
    // Every fetch keeps its pack, so the packed count grows by what each fetch downloads.
    const config = `[core]\n\tsshCommand = ${userSsh}\n[fetch]\n\tunpackLimit = 1\n`;
    const mirrors = mirrorsDir();
    const inPack = () =>
      Number(/in-pack: (\d+)/.exec(inMirror(mirrors, 'count-objects', '-v'))![1]);
    expect(
      await withGlobalConfig(config, () => fetchBranch(dir, 'main', mirrors, 'acme/widgets')),
    ).toBe('fetched');
    const first = inPack();
    commit(remote.git, remote.dir, 'new.txt', 'new\n');
    expect(
      await withGlobalConfig(config, () => fetchBranch(dir, 'main', mirrors, 'acme/widgets')),
    ).toBe('fetched');
    expect(inPack() - first).toBeLessThan(10);
    expect(inMirror(mirrors, 'rev-parse', 'refs/remotes/origin/main')).toBe(
      remote.git('rev-parse', 'HEAD'),
    );
  });

  it.skipIf(windowsLacks('FIFOs'))(
    'writes nothing into another repository that the commondir of the repository names',
    async () => {
      const remote = repo();
      const other = repo();
      other.git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
      const plain = repo();
      const fifo = repo();
      for (const agent of [plain, fifo])
        agent.git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
      writeFileSync(join(plain.dir, '.git', 'commondir'), `${other.dir}/.git\n`);
      // The FIFO names the repository itself to the first reader, and then the other one.
      const serve = join(fifo.dir, 'serve.sh');
      writeFileSync(
        serve,
        // A reader can close the FIFO before the write, and SIGPIPE would end the shell.
        "trap '' PIPE\n" +
          'n=0\nwhile [ -p "$1" ]; do\n' +
          '  if [ $n -lt 1 ]; then echo . > "$1"; else echo "$2" > "$1"; fi\n' +
          '  n=$((n+1))\ndone\n',
      );
      const commondir = join(fifo.dir, '.git', 'commondir');
      execFileSync('mkfifo', [commondir]);
      const writer = spawn('sh', [serve, commondir, `${other.dir}/.git`], {
        detached: true,
        stdio: 'ignore',
      });
      const userSsh = script(
        join(other.dir, '..', 'user-ssh.sh'),
        join(other.dir, '..', 'ran'),
        `exec git-upload-pack '${slashed(remote.dir)}'`,
      );
      const before = stateOf(other.dir);
      try {
        for (const agent of [plain, fifo]) {
          await withGlobalConfig(`[core]\n\tsshCommand = ${userSsh}\n`, () =>
            fetchBranch(agent.dir, 'main', mirrorsDir(), 'acme/widgets'),
          );
        }
      } finally {
        process.kill(-writer.pid!, 'SIGKILL');
      }
      expect(stateOf(other.dir)).toBe(before);
    },
    30_000,
  );

  it('appends nothing to a file that a symlinked reflog of the repository names', async () => {
    const remote = repo();
    const { dir, git } = repo();
    git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
    git('config', 'core.logAllRefUpdates', 'always');
    const target = join(mkdtempSync(join(tmpdir(), 'sessionhub-target-')), 'target');
    writeFileSync(target, '');
    mkdirSync(join(dir, '.git', 'logs', 'refs', 'remotes', 'origin'), { recursive: true });
    symlinkSync(target, join(dir, '.git', 'logs', 'refs', 'remotes', 'origin', 'main'));
    const userSsh = script(
      join(dir, 'user-ssh.sh'),
      join(dir, 'ran'),
      `exec git-upload-pack '${slashed(remote.dir)}'`,
    );
    expect(
      await withGlobalConfig(`[core]\n\tsshCommand = ${userSsh}\n`, () =>
        fetchBranch(dir, 'main', mirrorsDir(), 'acme/widgets'),
      ),
    ).toBe('fetched');
    expect(readFileSync(target, 'utf8')).toBe('');
  });

  it.skipIf(windowsLacks('process groups'))(
    'leaves no process behind that the ssh command started',
    async () => {
      const remote = repo();
      const { dir, git } = repo();
      git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
      const pidFile = join(dir, 'pid');
      const userSsh = script(
        join(dir, 'user-ssh.sh'),
        join(dir, 'ran'),
        `sleep 30 >/dev/null 2>&1 </dev/null &\necho $! > '${slashed(pidFile)}'\nexec git-upload-pack '${slashed(remote.dir)}'`,
      );
      expect(
        await withGlobalConfig(`[core]\n\tsshCommand = ${userSsh}\n`, () =>
          fetchBranch(dir, 'main', mirrorsDir(), 'acme/widgets'),
        ),
      ).toBe('fetched');
      const pid = Number(readFileSync(pidFile, 'utf8'));
      const alive = () => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      for (let tries = 0; tries < 40 && alive(); tries++)
        await new Promise((done) => setTimeout(done, 50));
      expect(alive()).toBe(false);
    },
  );

  it('returns false when it cannot make the mirror', async () => {
    const { dir, git } = repo();
    git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
    writeFileSync(join(dir, 'mirrors'), 'a file, not a folder\n');
    expect(await fetchBranch(dir, 'main', join(dir, 'mirrors'), 'acme/widgets')).toBe('failed');
  });

  it.skipIf(windowsLacks('FIFOs'))(
    'reads no configuration of the repository in the fetch, also when it changes after the check',
    async () => {
      const { dir, git } = repo();
      git('remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
      const seen = new Map<Server, string[]>();
      const proxy = async () => {
        const server = createServer((socket) =>
          socket.once('data', (data) => {
            seen.get(server)!.push(data.toString().split('\r\n')[0]!);
            socket.destroy();
          }),
        );
        seen.set(server, []);
        await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
        return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
      };
      const user = await proxy();
      const agent = await proxy();
      // The FIFO gives the checked configuration to each reader until git-remote-https
      // runs, and then a configuration that sends the fetch through the proxy of the agent.
      const config = join(dir, '.git', 'config');
      const good = readFileSync(config, 'utf8');
      writeFileSync(join(dir, 'good'), good);
      writeFileSync(join(dir, 'bad'), `${good}[http]\n\tproxy = ${agent.url}\n`);
      const serve = join(dir, 'serve.sh');
      writeFileSync(
        serve,
        `while [ -p "$1" ]; do\n` +
          `  if pgrep -u "$(id -u)" -f 'remote-https.*github.com/acme/widgets' >/dev/null; then cat "$3" > "$1"\n` +
          `  else cat "$2" > "$1"; fi\n` +
          `done\n`,
      );
      rmSync(config);
      execFileSync('mkfifo', [config]);
      const writer = spawn('sh', [serve, config, join(dir, 'good'), join(dir, 'bad')], {
        detached: true,
        stdio: 'ignore',
      });
      try {
        await withGlobalConfig(`[http]\n\tproxy = ${user.url}\n`, () =>
          fetchBranch(dir, 'main', mirrorsDir(), 'acme/widgets'),
        );
      } finally {
        process.kill(-writer.pid!, 'SIGKILL');
        user.server.close();
        agent.server.close();
      }
      expect(seen.get(agent.server)).toEqual([]);
      expect(seen.get(user.server)![0]).toContain('CONNECT github.com:443');
    },
    30_000,
  );

  it('fetches nothing from a remote that is not one github.com URL', async () => {
    const remote = repo();
    const { dir, git } = repo();
    git('remote', 'add', 'origin', remote.dir);
    const mirrors = mirrorsDir();
    expect(await fetchBranch(dir, 'main', mirrors, 'acme/widgets')).toBe('skipped');
    git('remote', 'set-url', 'origin', 'https://github.com/acme/widgets.git');
    git('config', `url.${slashed(remote.dir)}.insteadOf`, 'https://github.com/');
    expect(await fetchBranch(dir, 'main', mirrors, 'acme/widgets')).toBe('skipped');
    expect(existsSync(mirrors)).toBe(false);
  });

  it('refuses a branch name that could change the refspec, and reports a failed fetch', async () => {
    const { dir, git } = repo();
    const mirrors = mirrorsDir();
    expect(await fetchBranch(dir, 'main:refs/heads/x', mirrors, 'acme/widgets')).toBe('skipped');
    git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
    const failSsh = slashed(join(dir, 'fail.sh'));
    script(failSsh, join(dir, 'ran'));
    expect(
      await withGlobalConfig(`[core]\n\tsshCommand = ${failSsh}\n`, () =>
        fetchBranch(dir, 'main', mirrors, 'acme/widgets'),
      ),
    ).toBe('failed');
    rmSync(dir, { recursive: true });
  });
});

describe('fetchBranch and the mirror', manyGitCommands, () => {
  /** A remote with `count` files that allows partial fetches, a folder whose origin is acme/widgets, and a user ssh command for the remote. */
  function setupFetch(count = 1) {
    const remote = repo();
    remote.git('config', 'uploadpack.allowFilter', 'true');
    for (let index = 0; index < count; index++)
      commit(remote.git, remote.dir, `f${index}.txt`, `${index}\n`);
    const agent = repo();
    agent.git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
    const userSsh = script(
      join(agent.dir, 'user-ssh.sh'),
      join(agent.dir, 'ran'),
      `exec git-upload-pack '${slashed(remote.dir)}'`,
    );
    const mirrors = mirrorsDir();
    const fetch = (slug = 'acme/widgets') =>
      withGlobalConfig(`[core]\n\tsshCommand = ${userSsh}\n`, () =>
        fetchBranch(agent.dir, 'main', mirrors, slug),
      );
    return { remote, agent, mirrors, fetch };
  }

  it.each(['tip', 'merge', 'history'])(
    'fetches only missing base blobs for partial matches (%s)',
    async (at) => {
      const { remote, agent, mirrors, fetch } = setupFetch();
      // The daemon remembers a comparison by its path and contents, so each case has its own file.
      const path = `lines-${at}.txt`;
      const original = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n';
      const partial = original.replace('one', 'ONE');
      commit(remote.git, remote.dir, path, original);
      const since = remote.git('rev-parse', 'HEAD');
      agent.git('fetch', '-q', remote.dir, 'main');
      agent.git('switch', '-qc', 'feature', since);
      commit(agent.git, agent.dir, path, partial);
      if (at === 'history') commit(remote.git, remote.dir, 'feature.txt', 'squash\n');
      const boundary = remote.git('rev-parse', 'HEAD');
      commit(remote.git, remote.dir, path, partial.replace('seven', 'SEVEN'));
      const merge = remote.git('rev-parse', 'HEAD');
      const blob = remote.git('rev-parse', `HEAD:${path}`);
      if (at === 'merge') commit(remote.git, remote.dir, path, original);
      if (at === 'history') {
        remote.git('rm', '-q', path);
        remote.git('commit', '-qm', 'delete after landing');
      }
      const tip = remote.git('rev-parse', 'HEAD');
      const unrelated = remote.git('rev-parse', 'HEAD:f0.txt');
      expect(await fetch()).toBe('fetched');
      const before = stateOf(agent.dir);
      const mirror = join(mirrors, 'acme', 'widgets.git');
      const check = (committed: boolean) =>
        filesOnRef(
          agent.dir,
          tip,
          [{ path, status: 'modified' }],
          mirror,
          at === 'merge' ? merge : boundary,
          { committed, afterSquash: at === 'tip' ? null : since },
        );
      await withGlobalConfig('[core]\n\tsshCommand = false\n', async () => {
        expect(await check(true)).toEqual(new Set());
      });
      const ssh = slashed(join(agent.dir, 'user-ssh.sh'));
      await withGlobalConfig(`[core]\n\tsshCommand = ${ssh}\n`, async () => {
        expect(await check(false)).toEqual(new Set());
        expect(() => inMirror(mirrors, 'cat-file', '-e', blob)).toThrow();
        expect(await check(true)).toEqual(new Set([path]));
        expect(inMirror(mirrors, 'cat-file', '-t', blob)).toBe('blob');
        expect(() => inMirror(mirrors, 'cat-file', '-e', unrelated)).toThrow();
        expect(stateOf(agent.dir)).toBe(before);
        commit(agent.git, agent.dir, path, partial.replace('four', 'FOUR'));
        expect(await check(true)).toEqual(new Set());
      });
    },
  );

  it('fetches commits and trees, but no blobs', async () => {
    const { remote, mirrors, fetch } = setupFetch();
    expect(await fetch()).toBe('fetched');
    const blob = remote.git('rev-parse', 'HEAD:f0.txt');
    const tree = remote.git('rev-parse', 'HEAD^{tree}');
    expect(inMirror(mirrors, 'cat-file', '-t', tree)).toBe('tree');
    expect(() => inMirror(mirrors, 'cat-file', '-e', blob)).toThrow();
  });

  it('removes what a killed fetch left in the mirror before the next fetch', async () => {
    const { mirrors, fetch } = setupFetch();
    expect(await fetch()).toBe('fetched');
    const objects = join(mirrors, 'acme', 'widgets.git', 'objects');
    writeFileSync(join(objects, 'pack', 'tmp_pack_left'), 'x'.repeat(1000));
    mkdirSync(join(objects, 'ab'), { recursive: true });
    writeFileSync(join(objects, 'ab', 'tmp_obj_left'), 'x');
    writeFileSync(join(objects, 'pack', '.tmp-1-pack-left.pack'), 'x');
    const git = join(mirrors, 'acme', 'widgets.git');
    writeFileSync(join(git, 'refs', 'remotes', 'origin', 'main.lock'), 'x');
    writeFileSync(join(git, 'packed-refs.lock'), 'x');
    expect(await fetch()).toBe('fetched');
    expect(existsSync(join(objects, 'pack', '.tmp-1-pack-left.pack'))).toBe(false);
    expect(existsSync(join(git, 'refs', 'remotes', 'origin', 'main.lock'))).toBe(false);
    expect(existsSync(join(git, 'packed-refs.lock'))).toBe(false);
    expect(existsSync(join(objects, 'pack', 'tmp_pack_left'))).toBe(false);
    expect(existsSync(join(objects, 'ab', 'tmp_obj_left'))).toBe(false);
  });

  it('completes a mirror that a crash left with only a HEAD', async () => {
    const { remote, mirrors, fetch } = setupFetch();
    mkdirSync(join(mirrors, 'acme', 'widgets.git'), { recursive: true });
    writeFileSync(join(mirrors, 'acme', 'widgets.git', 'HEAD'), 'ref: refs/heads/main\n');
    expect(await fetch()).toBe('fetched');
    expect(inMirror(mirrors, 'rev-parse', 'refs/remotes/origin/main')).toBe(
      remote.git('rev-parse', 'HEAD'),
    );
  });

  it('waits longer after each fetch that timed out before it fetches again', async () => {
    const agent = repo();
    agent.git('remote', 'add', 'origin', 'git@github.com:acme/slow.git');
    const marker = join(agent.dir, 'ran');
    const hang = script(join(agent.dir, 'hang.sh'), marker, 'exec sleep 600');
    const mirrors = mirrorsDir();
    const runs = () =>
      existsSync(marker) ? readFileSync(marker, 'utf8').split('\n').length - 1 : 0;
    const tick = () => new Promise((resolve) => setImmediate(resolve));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      await withGlobalConfig(`[core]\n\tsshCommand = ${hang}\n`, async () => {
        const timedOut = async (limit: number) => {
          const fetch = fetchBranch(agent.dir, 'main', mirrors, 'acme/slow');
          const before = runs();
          // The git calls before the fetch have fake timers too, so the clock moves only
          // when the ssh command of the fetch runs.
          for (const start = performance.now(); runs() === before; await tick())
            if (performance.now() - start > 20_000) throw new Error('the fetch did not start');
          let settled = false;
          void fetch.finally(() => (settled = true));
          await vi.advanceTimersByTimeAsync(limit - 1000);
          // Gives a killed fetch real time to exit.
          for (const start = performance.now(); performance.now() - start < 500;) await tick();
          expect(settled).toBe(false);
          await vi.advanceTimersByTimeAsync(1000);
          expect(await fetch).toBe('failed');
        };
        // A first fetch gets ten minutes. A fetch of another branch waits behind it.
        const queued = fetchBranch(agent.dir, 'dev', mirrors, 'acme/slow');
        await timedOut(10 * 60_000);
        expect(await queued).toBe('failed');
        expect(await fetchBranch(agent.dir, 'main', mirrors, 'acme/slow')).toBe('failed');
        expect(runs()).toBe(1);
        vi.setSystemTime(Date.now() + 61_000);
        await timedOut(10 * 60_000);
        expect(runs()).toBe(2);
        // The wait doubled to two minutes.
        vi.setSystemTime(Date.now() + 61_000);
        expect(await fetchBranch(agent.dir, 'main', mirrors, 'acme/slow')).toBe('failed');
        expect(runs()).toBe(2);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('fetches nothing when origin names another repository than the pull request', async () => {
    const { agent, mirrors, fetch } = setupFetch();
    agent.git('remote', 'set-url', 'origin', 'git@github.com:acme/huge.git');
    expect(await fetch()).toBe('skipped');
    expect(existsSync(mirrors)).toBe(false);
  });

  it('reads the mirror that it fetched into, whatever the case of the slug', async () => {
    const { remote, mirrors, fetch } = setupFetch();
    expect(await fetch('Acme/Widgets')).toBe('fetched');
    expect(inMirror(mirrors, 'rev-parse', 'refs/remotes/origin/main')).toBe(
      remote.git('rev-parse', 'HEAD'),
    );
  });

  it('reads the mirror of the pull request, whatever origin the folder names now', async () => {
    const { remote, agent, mirrors, fetch } = setupFetch();
    expect(await fetch()).toBe('fetched');
    // The branch of the folder starts at the tip of main, as the branch of a pull request does.
    // Without it, the folder and the remote share a commit only when both were made in the
    // same second.
    agent.git('fetch', '-q', remote.dir, 'main');
    agent.git('switch', '-q', '-c', 'feat/b', 'FETCH_HEAD');
    agent.git('remote', 'set-url', 'origin', 'git@github.com:acme/other.git');
    const base = await resolveBase(agent.dir, 'main', { mirrors, slug: 'acme/widgets' });
    expect(base.tip).toBe(remote.git('rev-parse', 'HEAD'));
  });
});

describe('the base of a pull request without a mirror', () => {
  it('trusts no ref of the folder for files already on the base branch', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/b');
    const base = await resolveBase(dir, 'main', { mirrors: mirrorsDir(), slug: 'acme/widgets' });
    expect(base).toMatchObject({ ref: 'main', tip: null, mirror: null });
  });
});

describe('replace refs of the folder', () => {
  it('change neither the base nor the diff', async () => {
    const { dir, git } = repo();
    const start = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'mine.txt', 'mine\n');
    // A commit whose tree already has mine.txt stands in for the base commit.
    const fake = git('commit-tree', 'HEAD^{tree}', '-m', 'fake');
    git('replace', start, fake);
    const base = await resolveBase(dir, 'main');
    expect(base.commit).toBe(start);
    expect((await diffText(dir, start)).text).toContain('+++ b/mine.txt');
  });
});

describe('resolveBase with a mirror', () => {
  it('starts at the merge base with the mirrored branch, which the repository does not have', async () => {
    const { dir, git } = repo();
    git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
    const remote = join(mkdtempSync(join(tmpdir(), 'sessionhub-remote-')), 'remote.git');
    execFileSync('git', ['clone', '-q', '--bare', dir, remote]);
    const upstream = mkdtempSync(join(tmpdir(), 'sessionhub-upstream-'));
    execFileSync('git', ['clone', '-q', remote, upstream]);
    const up = (...args: string[]) =>
      execFileSync('git', args, { cwd: upstream, encoding: 'utf8' });
    up('config', 'user.email', 'test@example.com');
    up('config', 'user.name', 'Test');
    commit(up, upstream, 'landed.txt', 'landed\n');
    up('push', '-q', 'origin', 'HEAD:main');
    const start = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'feat/b');
    commit(git, dir, 'mine.txt', 'mine\n');
    commit(git, dir, 'landed.txt', 'landed\n');
    const mirrors = mirrorsDir();
    execFileSync('git', ['init', '-q', '--bare', join(mirrors, 'acme', 'widgets.git')]);
    inMirror(mirrors, 'fetch', '-q', remote, '+refs/heads/main:refs/remotes/origin/main');
    const base = await resolveBase(dir, 'main', { mirrors, slug: 'acme/widgets' });
    expect(base).toMatchObject({
      commit: start,
      ref: 'origin/main',
      tip: inMirror(mirrors, 'rev-parse', 'refs/remotes/origin/main'),
    });
    const files = [
      { path: 'landed.txt', status: 'added' },
      { path: 'mine.txt', status: 'added' },
    ];
    expect(await filesOnRef(dir, base.tip!, files, base.mirror)).toEqual(new Set(['landed.txt']));
    expect(await filesOnRef(dir, base.tip!, files)).toEqual(new Set());
  });
});

describe('a repository whose configuration names programs', () => {
  it('runs none of them when sessionhub reads the repository', async () => {
    const { dir, git } = repo();
    const marker = join(dir, 'ran');
    const program = script(join(dir, 'program.sh'), marker, 'cat');
    writeFileSync(join(dir, '.gitattributes'), '* filter=evil diff=evil\n');
    git('add', '.');
    git('commit', '-q', '-m', 'attributes');
    git('config', 'core.fsmonitor', program);
    for (const key of ['clean', 'smudge', 'process']) git('config', `filter.evil.${key}`, program);
    git('config', 'diff.evil.textconv', program);
    writeFileSync(join(dir, 'base.txt'), 'changed\n');
    writeFileSync(join(dir, 'new.txt'), 'new\n');
    const head = git('rev-parse', 'HEAD');
    expect((await diffText(dir, head)).text).toContain('+changed');
    expect(await untrackedFiles(dir)).toContain('new.txt');
    expect(await repoFiles(dir)).toContain('new.txt');
    await filesOnRef(dir, head, [{ path: 'base.txt', status: 'modified' }]);
    await generatedByAttributes(dir, ['base.txt']);
    await showFile(dir, head, 'base.txt');
    await resolveBase(dir);
    expect(existsSync(marker)).toBe(false);
  });
});

describe('diffText', () => {
  it('stops a running diff when the signal aborts, and starts none after that', async () => {
    const { dir, git } = repo();
    const head = git('rev-parse', 'HEAD');
    writeFileSync(join(dir, 'base.txt'), 'changed\n');
    const limit = new AbortController();
    const stopped = vi.spyOn(processes, 'stopTree');
    let killed = false;
    let diffs = 0;
    const spawnTree = processes.spawnTree;
    const spawned = vi
      .spyOn(processes, 'spawnTree')
      .mockImplementation((command, args, options) => {
        const child = spawnTree(command, args, options);
        if (args.includes('diff')) {
          diffs++;
          queueMicrotask(() => {
            limit.abort();
            killed = stopped.mock.calls.some(([stoppedChild]) => stoppedChild === child);
          });
        }
        return child;
      });
    try {
      const diff = () => withGitSignal(limit.signal, () => diffText(dir, head));
      await expect(diff()).rejects.toThrow('was stopped');
      expect(killed).toBe(true);
      await expect(diff()).rejects.toThrow('was stopped');
      expect(diffs).toBe(1);
    } finally {
      spawned.mockRestore();
      stopped.mockRestore();
    }
    expect((await diffText(dir, head)).text).toContain('+changed');
  });

  it('fetches no missing object of a partial clone, which would run its ssh command', async () => {
    const remote = repo();
    remote.git('config', 'uploadpack.allowFilter', 'true');
    const old = remote.git('rev-parse', 'HEAD');
    commit(remote.git, remote.dir, 'base.txt', 'changed\n');
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-git-'));
    execFileSync('git', ['clone', '-q', '--filter=blob:none', `file://${remote.dir}`, dir]);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    const marker = join(dir, 'ran');
    git('remote', 'set-url', 'origin', 'ssh://git@example.invalid/acme/widgets.git');
    git('config', 'core.sshCommand', script(join(dir, 'ssh.sh'), marker));
    await diffText(dir, old).catch(() => null);
    expect(existsSync(marker)).toBe(false);
  });

  it('runs no filter of a submodule, and still shows a new commit of it', async () => {
    const sub = repo();
    const { dir, git } = repo();
    git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sub.dir, 'sub');
    git('commit', '-q', '-m', 'sub');
    const head = git('rev-parse', 'HEAD');
    const inSub = (...args: string[]) =>
      execFileSync('git', args, { cwd: join(dir, 'sub'), encoding: 'utf8' }).trim();
    const marker = join(dir, 'ran');
    inSub('config', 'filter.evil.clean', script(join(dir, 'program.sh'), marker, 'cat'));
    writeFileSync(join(dir, 'sub', '.gitattributes'), '* filter=evil\n');
    writeFileSync(join(dir, 'sub', 'base.txt'), 'dirty\n');
    expect((await diffText(dir, head)).text).toBe('');
    expect(existsSync(marker)).toBe(false);
    inSub('config', 'user.email', 'test@example.com');
    inSub('config', 'user.name', 'Test');
    inSub('-c', 'filter.evil.clean=', 'commit', '-q', '-am', 'moved');
    expect((await diffText(dir, head)).text).toContain('+Subproject commit');
  });
});

describe('currentBranch', () => {
  it('names the branch of HEAD', async () => {
    const { dir, git } = repo();
    git('switch', '-q', '-c', 'feat/x');
    expect(await currentBranch(dir)).toBe('feat/x');
  });
});

describe('uncommittedFiles', () => {
  it('lists changed, staged, renamed and untracked files', async () => {
    const { dir, git } = repo();
    commit(git, dir, 'retry.go', 'package app\n');
    writeFileSync(join(dir, 'base.txt'), 'changed\n');
    git('mv', 'retry.go', 'backoff.go');
    writeFileSync(join(dir, 'notes.md'), 'new\n');
    expect((await uncommittedFiles(dir)).sort()).toEqual(['backoff.go', 'base.txt', 'notes.md']);
  });

  it('runs no filter program of the repository for a file whose content git hashes again', async () => {
    const { dir, git } = repo();
    const marker = join(dir, 'ran');
    writeFileSync(join(dir, '.gitattributes'), '*.txt filter=evil\n');
    commit(git, dir, 'same.txt', 'aaaa\n');
    git('config', 'filter.evil.clean', script(join(dir, 'program.sh'), marker, 'cat'));
    writeFileSync(join(dir, 'same.txt'), 'bbbb\n');
    expect(await uncommittedFiles(dir)).toContain('same.txt');
    expect(existsSync(marker)).toBe(false);
  });
});

describe('withoutRepoFilters', () => {
  const keys = (env: NodeJS.ProcessEnv) =>
    Object.keys(env).filter((key) => key.startsWith('GIT_CONFIG_KEY_'));

  it('turns off no filter when the repository defines none', async () => {
    const { dir } = repo();
    expect(keys(await withoutRepoFilters(dir))).toEqual(keys(process.env));
  });

  it('turns off a filter that the repository defines', async () => {
    const { dir, git } = repo();
    git('config', 'filter.evil.smudge', 'false');
    const env = await withoutRepoFilters(dir);
    const values = keys(env).map((key) => env[key]);
    expect(values).toContain('filter.evil.smudge');
  });

  it('rejects when git cannot list the configuration', async () => {
    const { dir } = repo();
    const bin = gitThatCannotListConfig(
      mkdtempSync(join(tmpdir(), 'sessionhub-bin-')),
      basename(dir),
    );
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`);
    try {
      await expect(withoutRepoFilters(dir)).rejects.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('fetchFromOrigin', manyGitCommands, () => {
  /** A main checkout with a bare origin, and a way to push a new commit to origin. */
  function withOrigin() {
    const repo = testRepo();
    const origin = join(repo.home, 'origin.git');
    repo.git(repo.home, 'clone', '-q', '--bare', repo.dir, origin);
    repo.git(repo.dir, 'remote', 'add', 'origin', origin);
    repo.git(repo.dir, 'fetch', '-q', 'origin');
    const other = join(repo.home, 'other');
    repo.git(repo.home, 'clone', '-q', origin, other);
    let count = 0;
    const push = () => {
      writeFileSync(join(other, 'later.txt'), `${++count}\n`);
      repo.git(other, 'add', 'later.txt');
      repo.git(other, 'commit', '-q', '-m', `later ${count}`);
      repo.git(other, 'push', '-q', 'origin', 'main');
      return repo.git(other, 'rev-parse', 'HEAD');
    };
    const originMain = () => repo.git(repo.dir, 'rev-parse', 'refs/remotes/origin/main');
    return { ...repo, push, originMain };
  }

  async function holding(home: string) {
    const git = gitThatHoldsFirstFetch(home);
    vi.stubEnv('PATH', `${git.bin}${delimiter}${process.env.PATH}`);
    return git;
  }

  const until = async (done: () => boolean) => {
    while (!done()) await new Promise((resolve) => setTimeout(resolve, 10));
  };

  const settledWithin = (promise: Promise<unknown>, ms: number) =>
    Promise.race([
      promise.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms)),
    ]);

  it('fetches from the first URL of origin, as git does, when origin has two', async () => {
    const repo = withOrigin();
    const tip = repo.push();
    const backup = join(repo.home, 'backup.git');
    repo.git(repo.home, 'clone', '-q', '--bare', repo.dir, backup);
    repo.git(repo.dir, 'config', '--add', 'remote.origin.url', backup);
    expect(await fetchFromOrigin(repo.dir, 'main', 10_000)).toBe(tip);
    expect(repo.originMain()).toBe(tip);
  });

  it('leaves origin/<branch> at the newer commit when two fetches of one repository overlap', async () => {
    const repo = withOrigin();
    const older = repo.push();
    const git = await holding(repo.home);
    try {
      const first = fetchFromOrigin(repo.dir, 'main', 10_000);
      await until(git.held);
      const newer = repo.push();
      const second = fetchFromOrigin(repo.dir, 'main', 10_000);
      expect(await settledWithin(second, 1000)).toBe(false);
      git.release();
      expect(await first).toBe(older);
      expect(await second).toBe(newer);
      expect(repo.originMain()).toBe(newer);
    } finally {
      git.release();
      vi.unstubAllEnvs();
    }
  });

  it('keeps origin/<branch> that another writer moved during the fetch, and returns the fetched tip', async () => {
    const repo = withOrigin();
    const fetched = repo.push();
    const git = await holding(repo.home);
    try {
      const fetch = fetchFromOrigin(repo.dir, 'main', 10_000);
      await until(git.held);
      const newer = repo.push();
      repo.git(repo.dir, 'fetch', '-q', 'origin');
      git.release();
      expect(await fetch).toBe(fetched);
      expect(repo.originMain()).toBe(newer);
    } finally {
      git.release();
      vi.unstubAllEnvs();
    }
  });

  it('does not make a fetch of another repository wait', async () => {
    const held = withOrigin();
    held.push();
    const free = withOrigin();
    const tip = free.push();
    const git = await holding(held.home);
    try {
      const first = fetchFromOrigin(held.dir, 'main', 10_000);
      await until(git.held);
      expect(await fetchFromOrigin(free.dir, 'main', 10_000)).toBe(tip);
      git.release();
      await first;
    } finally {
      git.release();
      vi.unstubAllEnvs();
    }
  });
});

describe('filesCommittedSince', () => {
  it('lists the files of later commits', async () => {
    const { dir, git } = repo();
    const start = (await headCommit(dir))!;
    commit(git, dir, 'retry.go', 'package app\n');
    expect(await filesCommittedSince(dir, start, Date.now() - 60_000)).toEqual(['retry.go']);
  });

  it('leaves out commits that a remote branch holds, as after a pull', async () => {
    const remote = repo();
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-git-'));
    execFileSync('git', ['clone', '-q', remote.dir, dir]);
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    const start = git('rev-parse', 'HEAD');
    commit(remote.git, remote.dir, 'upstream.go', 'package app\n');
    git('pull', '-q', '--ff-only');
    commit(git, dir, 'mine.go', 'package app\n');
    expect(await filesCommittedSince(dir, start, Date.now() - 60_000)).toEqual(['mine.go']);
  });

  it('leaves out commits made before the given time', async () => {
    const { dir, git } = repo();
    const start = git('rev-parse', 'HEAD');
    commit(git, dir, 'retry.go', 'package app\n');
    expect(await filesCommittedSince(dir, start, Date.now() + 60_000)).toEqual([]);
  });
});
