import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HostCheck } from '@sessionhub/protocol';
import {
  CI_LOG_LIMIT,
  logFileName,
  removeAllCiLogs,
  removeOldCiLogs,
  saveCiLogs,
} from './ci-logs.ts';

const COMMIT = '3f2a9c1d0e';

const check = (name: string, logId: string | null): HostCheck => ({
  name,
  state: 'failed',
  url: `https://ci.example.com/${name}`,
  logId,
});

const folder = () => mkdtempSync(join(tmpdir(), 'sessionhub-ci-logs-'));

function gitRepo(): string {
  const dir = folder();
  execFileSync('git', ['init', '-q', dir]);
  return dir;
}

/**
 * A session folder whose `.sessionhub` is a symbolic link to a folder outside it, which holds
 * a file at `ci-logs/acme/widgets/120-aaaaaaa/lint.log`. Gives both folders.
 */
function linkedOut(): { dir: string; outside: string } {
  const outside = folder();
  mkdirSync(join(outside, 'ci-logs', 'acme', 'widgets', '120-aaaaaaa'), { recursive: true });
  writeFileSync(join(outside, 'ci-logs', 'acme', 'widgets', '120-aaaaaaa', 'lint.log'), 'x');
  const dir = folder();
  symlinkSync(outside, join(dir, '.sessionhub'));
  return { dir, outside };
}

const outsideLog = (outside: string) =>
  join(outside, 'ci-logs', 'acme', 'widgets', '120-aaaaaaa', 'lint.log');

/** A fetch that gives `text` for each log id, and records the ids. */
function fetcher(text: (logId: string) => string = (id) => `log of ${id}\n`) {
  const asked: string[] = [];
  return {
    asked,
    fetchLog: async (logId: string) => {
      asked.push(logId);
      return text(logId);
    },
  };
}

describe('saveCiLogs', () => {
  it('saves the log of a failed check under the folder of its pull request and commit', async () => {
    const dir = folder();
    const { fetchLog } = fetcher(() => 'error: lint\n');
    const saved = await saveCiLogs(
      dir,
      'acme/widgets',
      120,
      COMMIT,
      [check('lint', '7')],
      fetchLog,
    );
    expect(saved).toEqual([
      {
        check: check('lint', '7'),
        path: '.sessionhub/ci-logs/acme/widgets/120-3f2a9c1/lint.log',
        bytes: 12,
      },
    ]);
    expect(readFileSync(join(dir, saved[0]!.path!), 'utf8')).toBe('error: lint\n');
  });

  it('gives no path and asks for no log for a check without a log', async () => {
    const { asked, fetchLog } = fetcher();
    const saved = await saveCiLogs(
      folder(),
      'acme/widgets',
      120,
      COMMIT,
      [check('deploy', null)],
      fetchLog,
    );
    expect(saved).toEqual([{ check: check('deploy', null), path: null, bytes: 0 }]);
    expect(asked).toEqual([]);
  });

  it('gives no path for a log that cannot be downloaded, and saves the others', async () => {
    const fetchLog = async (logId: string) => {
      if (logId === '1') throw new Error('expired');
      return 'ok\n';
    };
    const saved = await saveCiLogs(
      folder(),
      'acme/widgets',
      120,
      COMMIT,
      [check('a', '1'), check('b', '2')],
      fetchLog,
    );
    expect(saved.map((log) => log.path)).toEqual([
      null,
      '.sessionhub/ci-logs/acme/widgets/120-3f2a9c1/b.log',
    ]);
  });

  it('gives two checks with the same file name two files', async () => {
    const saved = await saveCiLogs(
      folder(),
      'acme/widgets',
      120,
      COMMIT,
      [check('test', '1'), check('test', '2')],
      fetcher().fetchLog,
    );
    expect(new Set(saved.map((log) => log.path)).size).toBe(2);
  });

  it('keeps the end of a log over the limit, after a line that says it cut the start', async () => {
    const dir = folder();
    const line = 'x'.repeat(1023) + '\n';
    const long = line.repeat(6 * 1024) + 'the error\n';
    const [saved] = await saveCiLogs(
      dir,
      'acme/widgets',
      120,
      COMMIT,
      [check('test', '1')],
      fetcher(() => long).fetchLog,
    );
    const text = readFileSync(join(dir, saved!.path!), 'utf8');
    expect(text.startsWith('[sessionhub cut the start of this log: it was 6 MB]\n')).toBe(true);
    expect(text.endsWith('x\nthe error\n')).toBe(true);
    expect(saved!.bytes).toBe(Buffer.byteLength(text));
    expect(saved!.bytes).toBeLessThanOrEqual(CI_LOG_LIMIT + 100);
    expect(saved!.bytes).toBeGreaterThan(CI_LOG_LIMIT - 2048);
  });

  it('keeps the logs out of git with one line in the exclude file of the repository', async () => {
    const dir = gitRepo();
    await saveCiLogs(dir, 'acme/widgets', 120, COMMIT, [check('lint', '1')], fetcher().fetchLog);
    await saveCiLogs(dir, 'acme/widgets', 121, COMMIT, [check('lint', '1')], fetcher().fetchLog);
    const exclude = readFileSync(join(dir, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude.split('\n').filter((entry) => entry === '.sessionhub/')).toHaveLength(1);
    expect(execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' })).toBe(
      '',
    );
  });

  it('writes the exclude line to the main repository for a folder in a worktree', async () => {
    const main = gitRepo();
    execFileSync('git', ['-C', main, 'commit', '-q', '--allow-empty', '-m', 'start'], {
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'a',
        GIT_AUTHOR_EMAIL: 'a@a',
        GIT_COMMITTER_NAME: 'a',
        GIT_COMMITTER_EMAIL: 'a@a',
      },
    });
    const worktree = join(folder(), 'wt');
    execFileSync('git', ['-C', main, 'worktree', 'add', '-q', worktree]);
    await saveCiLogs(
      worktree,
      'acme/widgets',
      120,
      COMMIT,
      [check('lint', '1')],
      fetcher().fetchLog,
    );
    expect(readFileSync(join(main, '.git', 'info', 'exclude'), 'utf8')).toContain('.sessionhub/');
    expect(
      execFileSync('git', ['-C', worktree, 'status', '--porcelain'], { encoding: 'utf8' }),
    ).toBe('');
  });

  it('saves no log through a symbolic link that leads out of the session folder', async () => {
    const { dir, outside } = linkedOut();
    const saved = await saveCiLogs(
      dir,
      'acme/widgets',
      7,
      COMMIT,
      [check('lint', '1')],
      fetcher().fetchLog,
    );
    expect(saved[0]!.path).toBeNull();
    expect(existsSync(join(outside, 'ci-logs', 'acme', 'widgets', '7-3f2a9c1'))).toBe(false);
  });

  it('saves the logs in a folder that is not in a git repository', async () => {
    const dir = folder();
    const [saved] = await saveCiLogs(
      dir,
      'acme/widgets',
      120,
      COMMIT,
      [check('lint', '1')],
      fetcher().fetchLog,
    );
    expect(existsSync(join(dir, saved!.path!))).toBe(true);
  });
});

describe('logFileName', () => {
  it('makes a safe file name of a check name with slashes and spaces', () => {
    expect(logFileName('build / test (ubuntu)')).toBe('build-test-ubuntu.log');
  });

  it('gives a name to a check whose name has nothing safe in it', () => {
    expect(logFileName('/// ..')).toBe('check.log');
  });
});

describe('removeOldCiLogs', () => {
  const logsOf = (dir: string) => join(dir, '.sessionhub', 'ci-logs', 'acme', 'widgets');

  function withLogs(): string {
    const dir = folder();
    for (const name of ['120-aaaaaaa', '120-bbbbbbb', '121-aaaaaaa']) {
      mkdirSync(join(logsOf(dir), name), { recursive: true });
      writeFileSync(join(logsOf(dir), name, 'lint.log'), 'x');
    }
    return dir;
  }

  it('removes the log folders of the other commits of the pull request only', () => {
    const dir = withLogs();
    removeOldCiLogs(dir, 'acme/widgets', 120, 'bbbbbbbcafe');
    expect(existsSync(join(logsOf(dir), '120-aaaaaaa'))).toBe(false);
    expect(existsSync(join(logsOf(dir), '120-bbbbbbb'))).toBe(true);
    expect(existsSync(join(logsOf(dir), '121-aaaaaaa'))).toBe(true);
  });

  it('removes every log folder of the pull request without a commit to keep', () => {
    const dir = withLogs();
    removeOldCiLogs(dir, 'acme/widgets', 120, null);
    expect(existsSync(join(logsOf(dir), '120-bbbbbbb'))).toBe(false);
    expect(existsSync(join(logsOf(dir), '121-aaaaaaa'))).toBe(true);
  });

  it('keeps the logs of a pull request with the same number in another repository', () => {
    const dir = withLogs();
    removeOldCiLogs(dir, 'acme/gadgets', 120, null);
    expect(existsSync(join(logsOf(dir), '120-aaaaaaa'))).toBe(true);
  });

  it('keeps apart two repositories whose names join to the same text with a dash', async () => {
    const dir = folder();
    await saveCiLogs(dir, 'acme/tools-web', 5, COMMIT, [check('lint', '1')], fetcher().fetchLog);
    await saveCiLogs(dir, 'acme-tools/web', 5, COMMIT, [check('lint', '1')], fetcher().fetchLog);
    removeOldCiLogs(dir, 'acme-tools/web', 5, null);
    expect(existsSync(join(dir, '.sessionhub/ci-logs/acme/tools-web/5-3f2a9c1/lint.log'))).toBe(
      true,
    );
  });

  it('deletes nothing through a symbolic link that leads out of the session folder', () => {
    const { dir, outside } = linkedOut();
    removeOldCiLogs(dir, 'acme/widgets', 120, null);
    expect(existsSync(outsideLog(outside))).toBe(true);
  });

  it('does nothing in a folder without logs', () => {
    expect(() => removeOldCiLogs(folder(), 'acme/widgets', 120, null)).not.toThrow();
  });
});

describe('removeAllCiLogs', () => {
  it('removes the logs and the then empty .sessionhub folder', () => {
    const dir = folder();
    mkdirSync(join(dir, '.sessionhub', 'ci-logs', '120-aaaaaaa'), { recursive: true });
    removeAllCiLogs(dir);
    expect(existsSync(join(dir, '.sessionhub'))).toBe(false);
  });

  it('keeps the .sessionhub folder when it holds another file', () => {
    const dir = folder();
    mkdirSync(join(dir, '.sessionhub', 'ci-logs', '120-aaaaaaa'), { recursive: true });
    writeFileSync(join(dir, '.sessionhub', 'other'), 'x');
    removeAllCiLogs(dir);
    expect(existsSync(join(dir, '.sessionhub', 'ci-logs'))).toBe(false);
    expect(existsSync(join(dir, '.sessionhub', 'other'))).toBe(true);
  });

  it('deletes nothing through a symbolic link that leads out of the session folder', () => {
    const { dir, outside } = linkedOut();
    removeAllCiLogs(dir);
    expect(existsSync(outsideLog(outside))).toBe(true);
  });

  it('does nothing in a folder without logs', () => {
    expect(() => removeAllCiLogs(folder())).not.toThrow();
  });
});
