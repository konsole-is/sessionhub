import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { memoryStore, sessionRecord } from '../../test/helpers.ts';
import { git } from '../git/git.ts';
import { END_TURN_CHOICES, TurnReports } from './turn-reports.ts';

function repo(): { dir: string; git: (...args: string[]) => string } {
  const dir = mkdtempSync(join(tmpdir(), 'sessionhub-turn-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(dir, 'restore.go'), 'package app\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return { dir, git };
}

/**
 * A turn tracker for one session in `dir`, whose explanations cover `covered` and whose test
 * links hold the tests `linked`.
 */
function setup(dir: string, covered: string[] = [], linked: string[] = []) {
  const turns = new TurnReports({
    roots: async () => [dir],
    covered: () => new Set(covered),
    linkedTests: () => new Set(linked),
  });
  return turns;
}

/** Ends the turn of s1 after the agent said with end_turn that it waits for nothing. */
function endSaid(turns: TurnReports): Promise<string | null> {
  turns.noteCall('s1', 'end_turn', { waiting_for: 'nothing' });
  return turns.end('s1', false);
}

describe('TurnReports', () => {
  it.each(['new turn', 'interrupt', 'ordinary wait'])(
    'cancels a saved dependency wait before the conversation reconnects (%s)',
    async (change) => {
      const store = memoryStore();
      const reports = () =>
        new TurnReports({
          store,
          roots: async () => [],
          covered: () => new Set(),
          linkedTests: () => new Set(),
        });
      try {
        store.insertSession(
          sessionRecord({
            id: 's1',
            state: 'waiting',
            agentSessionId: 'original',
            attention: 'Parser',
            waitingSince: 7,
          }),
        );
        const first = reports();
        const wait = { waiting_for: 'external', waiting_on: 'Parser' };
        first.noteCall('s1', 'end_turn', { ...wait, dependency_step_id: 'docs' });
        first.saveDependencyWait('s1');
        const restarted = reports();
        if (change === 'new turn') await restarted.start('s1', 10);
        else if (change === 'interrupt') restarted.forget('s1');
        else restarted.noteCall('s1', 'end_turn', wait);
        expect(reports().restoreDependencyWait('s1', 'original')).toBe(false);
      } finally {
        store.db.close();
      }
    },
  );

  it('remembers a dependency wait only until the next report or turn', async () => {
    const turns = new TurnReports({
      roots: async () => [],
      covered: () => new Set(),
      linkedTests: () => new Set(),
    });
    const wait = { waiting_for: 'external', waiting_on: 'Parser', dependency_step_id: 'docs' };
    turns.noteCall('s1', 'end_turn', wait);
    expect(turns.turnEnd('s1')?.dependencyStepId).toBe('docs');
    turns.noteCall('s1', 'end_turn', { waiting_for: 'external', waiting_on: 'CI' });
    expect(turns.turnEnd('s1')?.dependencyStepId).toBeUndefined();
    turns.noteCall('s1', 'end_turn', wait);
    await turns.start('s1', Date.now());
    expect(turns.turnEnd('s1')).toBeNull();
  });

  it('asks for end_turn when the turn did not call it', async () => {
    const { dir } = repo();
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    const reminder = await turns.end('s1', false);
    expect(reminder).toContain('Call end_turn');
    expect(reminder).not.toContain('report_status');
  });

  it('asks for end_turn after the other reasons', async () => {
    const { dir } = repo();
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    writeFileSync(join(dir, 'restore.go'), 'package app\n\nfunc restore() {}\n');
    const reminder = (await turns.end('s1', false))!;
    expect(reminder.indexOf('report_status')).toBeLessThan(reminder.indexOf('end_turn'));
  });

  it('drops a done choice for a blocked Stop, and no other choice', async () => {
    const { dir } = repo();
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    turns.noteCall('s1', 'end_turn', { waiting_for: 'external', waiting_on: 'CI' });
    expect(turns.dropDone('s1')).toBe(false);
    expect(turns.turnEnd('s1')).toMatchObject({ waitingFor: 'external' });
    turns.noteCall('s1', 'end_turn', { waiting_for: 'done', summary: 'All done.' });
    expect(turns.dropDone('s1')).toBe(true);
    expect(turns.turnEnd('s1')).toBeNull();
  });

  it('keeps done through a reminder, for the daemon to drop', async () => {
    const { dir } = repo();
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    writeFileSync(join(dir, 'restore.go'), 'package app\n\nfunc restore() {}\n');
    turns.noteCall('s1', 'end_turn', { waiting_for: 'done', summary: 'All done.' });
    expect(await turns.end('s1', false)).toContain('report_status');
    expect(turns.turnEnd('s1')).toMatchObject({ waitingFor: 'done' });
  });

  it('keeps the choice of a call after the turn ended, until the next turn starts', async () => {
    const { dir } = repo();
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    await turns.end('s1', false);
    turns.noteCall('s1', 'end_turn', { waiting_for: 'answer', question: 'Merge it?' });
    expect(turns.turnEnd('s1')).toEqual({
      waitingFor: 'answer',
      question: 'Merge it?',
      waitingOn: null,
      options: null,
    });
    await turns.start('s1', Date.now());
    expect(turns.turnEnd('s1')).toBeNull();
  });

  it('keeps the last choice of a turn', () => {
    const turns = setup(repo().dir);
    turns.noteCall('s1', 'end_turn', { waiting_for: 'answer', question: 'Merge it?' });
    turns.noteCall('s1', 'end_turn', { waiting_for: 'nothing' });
    expect(turns.turnEnd('s1')).toEqual({
      waitingFor: 'nothing',
      question: null,
      waitingOn: null,
      options: null,
    });
  });

  it('keeps what an outside wait waits on', () => {
    const turns = setup(repo().dir);
    turns.noteCall('s1', 'end_turn', { waiting_for: 'external', waiting_on: ' CI on #120 ' });
    expect(turns.turnEnd('s1')).toEqual({
      waitingFor: 'external',
      question: null,
      waitingOn: 'CI on #120',
      options: null,
    });
  });

  it('keeps a turn that ended as done', () => {
    const turns = setup(repo().dir);
    turns.noteCall('s1', 'end_turn', { waiting_for: 'done', summary: 'All done.' });
    expect(turns.turnEnd('s1')).toMatchObject({ waitingFor: 'done' });
  });

  it('keeps the answer options of a question', () => {
    const turns = setup(repo().dir);
    turns.noteCall('s1', 'end_turn', {
      waiting_for: 'answer',
      question: 'Merge it?',
      options: [' Approve ', 'Deny'],
    });
    expect(turns.turnEnd('s1')).toMatchObject({ options: ['Approve', 'Deny'] });
  });

  it('forgets the choice when the session ends', () => {
    const turns = setup(repo().dir);
    turns.noteCall('s1', 'end_turn', { waiting_for: 'nothing' });
    turns.forget('s1');
    expect(turns.turnEnd('s1')).toBeNull();
  });

  it('names the changed files that no explanation covers, and asks for a status report', async () => {
    const { dir } = repo();
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    writeFileSync(join(dir, 'restore.go'), 'package app\n\nfunc restore() {}\n');
    turns.noteTool('s1', 'Edit', { file_path: join(dir, 'restore.go') });
    const reminder = await turns.end('s1', false);
    expect(reminder).toContain('no explanation covers: restore.go.');
    expect(reminder).toContain('explain_changes');
    expect(reminder).toContain('read_explanations');
    expect(reminder).toContain('report_status');
  });

  it('is null when the explanations cover the files and the agent reported', async () => {
    const { dir } = repo();
    const turns = setup(dir, ['restore.go']);
    await turns.start('s1', Date.now());
    writeFileSync(join(dir, 'restore.go'), 'package app\n\nfunc restore() {}\n');
    turns.noteCall('s1', 'report_status');
    expect(await endSaid(turns)).toBeNull();
  });

  it('finds files that a shell command changed, but not files changed before the turn', async () => {
    const { dir } = repo();
    writeFileSync(join(dir, 'old.txt'), 'from an earlier turn\n');
    const past = new Date(Date.now() - 60_000);
    utimesSync(join(dir, 'old.txt'), past, past);
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    writeFileSync(join(dir, 'backup.sh'), 'echo backup\n');
    const reminder = await turns.end('s1', false);
    expect(reminder).toContain('backup.sh');
    expect(reminder).not.toContain('old.txt');
  });

  it('finds files that the turn committed', async () => {
    const { dir, git } = repo();
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    writeFileSync(join(dir, 'retry.go'), 'package app\n');
    git('add', '.');
    git('commit', '-q', '-m', 'retry');
    expect(await turns.end('s1', false)).toContain('retry.go');
  });

  it('asks about a pull request that the turn opened without an explanation', async () => {
    const { dir } = repo();
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    turns.notePullRequest('s1', 'https://github.com/example/widgets-api/pull/7');
    const reminder = await turns.end('s1', false);
    expect(reminder).toContain('opened https://github.com/example/widgets-api/pull/7');
    expect(reminder).toContain('declare_workspace');
    expect(reminder).toContain('report_status');
  });

  it('asks for coverage when the turn changed a test file and sent none', async () => {
    const { dir } = repo();
    const turns = setup(dir, ['restore_test.go'], ['restore_test.go']);
    await turns.start('s1', Date.now());
    writeFileSync(join(dir, 'restore_test.go'), 'package app\n');
    turns.noteCall('s1', 'link_tests');
    turns.noteCall('s1', 'report_status');
    const reminder = await turns.end('s1', false);
    expect(reminder).toContain('coverage_file');
    expect(reminder).toContain('report_coverage');
    expect(reminder).not.toContain('explain_changes');
  });

  it('asks for coverage when the turn linked tests without a report', async () => {
    const { dir } = repo();
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    turns.noteCall('s1', 'link_tests');
    expect(await turns.end('s1', false)).toContain('coverage_file');
  });

  it('is satisfied by a test link with a coverage file', async () => {
    const { dir } = repo();
    const turns = setup(dir, ['restore.test.ts'], ['restore.test.ts']);
    await turns.start('s1', Date.now());
    writeFileSync(join(dir, 'restore.test.ts'), 'export {};\n');
    turns.noteCall('s1', 'link_tests', { coverage_file: 'coverage/lcov.info' });
    turns.noteCall('s1', 'report_status');
    expect(await endSaid(turns)).toBeNull();
  });

  it('is satisfied by a coverage report of the full suite', async () => {
    const { dir } = repo();
    const turns = setup(dir, ['test_restore.py'], ['test_restore.py']);
    await turns.start('s1', Date.now());
    writeFileSync(join(dir, 'test_restore.py'), 'def test_restore(): pass\n');
    turns.noteCall('s1', 'report_coverage', { coverage_file: 'coverage/lcov.info' });
    turns.noteCall('s1', 'report_status');
    expect(await endSaid(turns)).toBeNull();
  });

  it('names the changed test files that no test link holds, and asks for link_tests', async () => {
    const { dir } = repo();
    const turns = setup(
      dir,
      ['restore.go', 'restore_test.go', 'backup_test.go'],
      ['backup_test.go'],
    );
    await turns.start('s1', Date.now());
    writeFileSync(join(dir, 'restore_test.go'), 'package app\n');
    writeFileSync(join(dir, 'backup_test.go'), 'package app\n');
    turns.noteCall('s1', 'report_coverage', { coverage_file: 'coverage/lcov.info' });
    turns.noteCall('s1', 'report_status');
    turns.noteCall('s1', 'end_turn', { waiting_for: 'nothing' });
    expect(await turns.end('s1', false)).toBe(
      'sessionhub: Test files changed in this turn that no test link holds: restore_test.go. Call link_tests to link each one to the code file that it tests. Then end your reply.',
    );
  });

  it('does not ask to link a test file that the turn deleted', async () => {
    const { dir, git } = repo();
    writeFileSync(join(dir, 'restore_test.go'), 'package app\n');
    git('add', '.');
    git('commit', '-q', '-m', 'test');
    const turns = setup(dir, ['restore_test.go']);
    await turns.start('s1', Date.now());
    rmSync(join(dir, 'restore_test.go'));
    turns.noteCall('s1', 'report_coverage', { coverage_file: 'coverage/lcov.info' });
    turns.noteCall('s1', 'report_status');
    expect(await endSaid(turns)).toBeNull();
  });

  it('does not ask for coverage when the turn changed no test file and linked no test', async () => {
    const { dir } = repo();
    const turns = setup(dir, ['restore.go']);
    await turns.start('s1', Date.now());
    writeFileSync(join(dir, 'restore.go'), 'package app\n\nfunc restore() {}\n');
    turns.noteCall('s1', 'report_status');
    expect(await endSaid(turns)).toBeNull();
  });

  it('asks a session that only reads for end_turn alone, whatever its turn changed', async () => {
    const { dir } = repo();
    const turns = new TurnReports({
      roots: async () => [dir],
      covered: () => new Set(),
      linkedTests: () => new Set(),
      earlierWork: async () => new Map([[dir, ['earlier.go']]]),
      readsOnly: (sessionId) => sessionId === 's1',
    });
    await turns.start('s1', Date.now());
    writeFileSync(join(dir, 'restore.go'), 'package app\n\nfunc restore() {}\n');
    writeFileSync(join(dir, 'restore_test.go'), 'package app\n');
    turns.noteCall('s1', 'link_tests', {});
    turns.notePullRequest('s1', 'https://github.com/acme/widgets/pull/5');
    const reminder = await turns.end('s1', false);
    expect(reminder).toBe(
      `sessionhub: Call end_turn last: ${END_TURN_CHOICES} Then end your reply.`,
    );
    await turns.start('s1', Date.now());
    expect(await endSaid(turns)).toBeNull();
  });

  it('is null for a turn that changed nothing', async () => {
    const { dir } = repo();
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    expect(await endSaid(turns)).toBeNull();
  });

  it('reminds once a turn: not when the agent stops again, and not after the turn ended', async () => {
    const { dir } = repo();
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    writeFileSync(join(dir, 'backup.sh'), 'echo backup\n');
    expect(await turns.end('s1', true)).toBeNull();
    expect(await endSaid(turns)).toBeNull();
  });

  it('does not count a change that was there before the turn, deleted or not', async () => {
    const { dir, git } = repo();
    writeFileSync(join(dir, 'gone.go'), 'package app\n');
    git('add', '.');
    git('commit', '-q', '-m', 'gone');
    rmSync(join(dir, 'gone.go'));
    writeFileSync(join(dir, 'draft.md'), 'draft\n');
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    expect(await endSaid(turns)).toBeNull();
  });

  it('counts a file that was changed before the turn and changed again in it', async () => {
    const { dir } = repo();
    writeFileSync(join(dir, 'restore.go'), 'package app\n\n// draft\n');
    const past = new Date(Date.now() - 60_000);
    utimesSync(join(dir, 'restore.go'), past, past);
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    writeFileSync(join(dir, 'restore.go'), 'package app\n\nfunc restore() {}\n');
    expect(await turns.end('s1', false)).toContain('restore.go');
  });

  it('does not count an edited file that git ignores', async () => {
    const { dir, git } = repo();
    writeFileSync(join(dir, '.gitignore'), 'plans/\n');
    git('add', '.');
    git('commit', '-q', '-m', 'ignore');
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    const plan = join(dir, 'plans', 'restore.md');
    mkdirSync(join(dir, 'plans'));
    writeFileSync(plan, '# Plan\n');
    turns.noteTool('s1', 'Write', { file_path: plan });
    expect(await endSaid(turns)).toBeNull();
  });

  it('does not count commits that a pull brought in', async () => {
    const remote = repo();
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-turn-'));
    execFileSync('git', ['clone', '-q', remote.dir, dir]);
    writeFileSync(join(remote.dir, 'upstream.go'), 'package app\n');
    remote.git('add', '.');
    remote.git('commit', '-q', '-m', 'upstream');
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    execFileSync('git', ['pull', '-q', '--ff-only'], { cwd: dir });
    expect(await endSaid(turns)).toBeNull();
  });

  it('forgets the turn of a session that ended without a stop', async () => {
    const { dir } = repo();
    const turns = setup(dir);
    await turns.start('s1', Date.now());
    writeFileSync(join(dir, 'backup.sh'), 'echo backup\n');
    turns.forget('s1');
    expect(await endSaid(turns)).toBeNull();
  });

  it('counts the uncommitted and committed files of a repository that joined in the turn', async () => {
    const { dir } = repo();
    const joined = repo();
    // The branch of a new worktree starts at a commit of a remote branch.
    joined.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const roots = [dir];
    const turns = new TurnReports({
      roots: async () => [...roots],
      covered: () => new Set(),
      linkedTests: () => new Set(),
    });
    await turns.start('s1', Date.now());
    roots.push(joined.dir);
    writeFileSync(join(joined.dir, 'committed.go'), 'package app\n');
    joined.git('add', '.');
    joined.git('commit', '-q', '-m', 'add');
    writeFileSync(join(joined.dir, 'loose.go'), 'package app\n');
    const reminder = await turns.end('s1', false);
    expect(reminder).toContain('committed.go');
    expect(reminder).toContain('loose.go');
    expect(reminder).not.toContain('restore.go');
  });

  describe('work of earlier turns', () => {
    /** A tracker whose session left `earlier` unexplained in its worktree `root` before this turn. */
    function withEarlier(
      root: string,
      earlier: () => string[],
      options: { covered?: string[]; earlierWorkMs?: number } = {},
    ) {
      return new TurnReports({
        roots: async () => [root],
        covered: () => new Set(options.covered ?? []),
        linkedTests: () => new Set(),
        earlierWork: async () => new Map([[root, earlier()]]),
        earlierWorkMs: options.earlierWorkMs,
      });
    }

    it('names the unexplained files of earlier turns at the end of a turn that changed nothing', async () => {
      const { dir } = repo();
      const turns = withEarlier(dir, () => ['retry.go', 'backoff.go']);
      await turns.start('s1', Date.now());
      const reminder = await turns.end('s1', false);
      expect(reminder).toContain('Earlier turns changed files that no explanation covers');
      expect(reminder).toContain('retry.go, backoff.go');
      expect(reminder).toContain('explain_changes');
      expect(reminder).toContain('report_status');
    });

    it('names each earlier file once, in later turns only the new ones', async () => {
      const { dir } = repo();
      const earlier = ['retry.go'];
      const turns = withEarlier(dir, () => earlier);
      await turns.start('s1', Date.now());
      expect(await turns.end('s1', false)).toContain('retry.go');
      await turns.start('s1', Date.now());
      expect(await endSaid(turns)).toBeNull();
      earlier.push('backoff.go');
      await turns.start('s1', Date.now());
      const reminder = await turns.end('s1', false);
      expect(reminder).toContain('backoff.go');
      expect(reminder).not.toContain('retry.go');
    });

    it('does not name an earlier file that an explanation covers', async () => {
      const { dir } = repo();
      const turns = withEarlier(dir, () => ['retry.go'], { covered: ['retry.go'] });
      await turns.start('s1', Date.now());
      expect(await endSaid(turns)).toBeNull();
    });

    it('names a file that this turn changed only as a file of this turn', async () => {
      const { dir } = repo();
      const turns = withEarlier(dir, () => ['restore.go']);
      await turns.start('s1', Date.now());
      writeFileSync(join(dir, 'restore.go'), 'package app\n\nfunc restore() {}\n');
      const reminder = await turns.end('s1', false);
      expect(reminder).toContain('no explanation covers: restore.go.');
      expect(reminder).not.toContain('Earlier turns');
    });

    it('names the files of this turn and of earlier turns, and asks for one explanation', async () => {
      const { dir } = repo();
      const turns = withEarlier(dir, () => ['retry.go']);
      await turns.start('s1', Date.now());
      writeFileSync(join(dir, 'backup.sh'), 'echo backup\n');
      const reminder = await turns.end('s1', false);
      expect(reminder).toContain('no explanation covers: backup.sh.');
      expect(reminder).toContain(
        'Earlier turns changed files that no explanation covers: retry.go.',
      );
      expect(reminder!.match(/explain_changes/g)).toHaveLength(1);
    });

    it('still names the files of this turn when the earlier work takes too long to read', async () => {
      const { dir } = repo();
      const turns = new TurnReports({
        roots: async () => [dir],
        covered: () => new Set(),
        linkedTests: () => new Set(),
        earlierWork: () => new Promise(() => {}),
        earlierWorkMs: 20,
      });
      await turns.start('s1', Date.now());
      writeFileSync(join(dir, 'backup.sh'), 'echo backup\n');
      const reminder = await turns.end('s1', false);
      expect(reminder).toContain('backup.sh');
    });

    it('stops the git calls of the earlier work when its time is up', async () => {
      const { dir } = repo();
      let later: Promise<string> | undefined;
      const turns = new TurnReports({
        roots: async () => [dir],
        covered: () => new Set(),
        linkedTests: () => new Set(),
        earlierWork: async () => {
          await new Promise((resolve) => setTimeout(resolve, 60));
          later = git(dir, ['rev-parse', 'HEAD']);
          later.catch(() => {});
          return new Map();
        },
        earlierWorkMs: 20,
      });
      await turns.start('s1', Date.now());
      await turns.end('s1', false);
      await vi.waitFor(() => expect(later).toBeDefined());
      await expect(later).rejects.toThrow('was stopped');
    });

    it('does not name earlier files when the agent stops again after a reminder', async () => {
      const { dir } = repo();
      const turns = withEarlier(dir, () => ['retry.go']);
      await turns.start('s1', Date.now());
      expect(await turns.end('s1', true)).toBeNull();
    });
  });

  it('is null for a session whose turn it did not see start', async () => {
    const { dir } = repo();
    expect(await setup(dir).end('s1', false)).toBeNull();
  });
});
