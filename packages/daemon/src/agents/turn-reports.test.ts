import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { memoryStore, sessionRecord } from '../../test/helpers.ts';
import { git } from '../git/git.ts';
import type { SharedDocument } from '../projects/shared-documents.ts';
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

describe('the project part of a reminder', () => {
  const question = 'change a rule, a dependency or a step';
  const url = 'https://github.com/acme/app/pull/7';

  /** A turn tracker for s1, whose explanations cover each file that the tests write. */
  function inProject(dir: string, documents: SharedDocument[] | null = []) {
    return new TurnReports({
      roots: async () => [dir],
      covered: () => new Set(['restore.go', 'design.md']),
      linkedTests: () => new Set(),
      sharedDocuments: () => documents,
    });
  }

  async function ask(turns: TurnReports) {
    await turns.start('s1', Date.now());
    turns.noteCall('s1', 'end_turn', { waiting_for: 'answer', question: 'Manual or Rolling?' });
    await turns.end('s1', false);
    await turns.start('s1', Date.now());
  }

  /** Ends a turn that reported everything else, and sends its reminder to the agent. */
  async function end(turns: TurnReports) {
    turns.noteCall('s1', 'report_status', {});
    turns.noteCall('s1', 'explain_changes', {});
    const reminder = await endSaid(turns);
    if (reminder) turns.reminderSent('s1');
    return reminder;
  }

  const change = (dir: string, text = 'package app\n\nfunc restore() {}\n') =>
    writeFileSync(join(dir, 'restore.go'), text);

  it('asks once after the owner answered and a turn changed files', async () => {
    const { dir } = repo();
    const turns = inProject(dir);
    await ask(turns);
    change(dir);
    const reminder = await end(turns);
    expect(reminder).toContain(`Does the answer of the owner ${question}`);
    expect(reminder).toContain('If nothing changed, say so');
    await turns.start('s1', Date.now());
    change(dir, 'package app\n\nfunc restore() error { return nil }\n');
    expect(await end(turns)).toBeNull();
  });

  it('asks again when the daemon dropped the reminder', async () => {
    const { dir } = repo();
    const turns = inProject(dir);
    await ask(turns);
    change(dir);
    expect(await turns.end('s1', false)).toContain(question);
    await turns.start('s1', Date.now());
    change(dir, 'package app\n\nfunc restore() error { return nil }\n');
    expect(await end(turns)).toContain(question);
  });

  it('keeps the answer until a turn changes files', async () => {
    const { dir } = repo();
    const turns = inProject(dir);
    await ask(turns);
    expect(await end(turns)).toBeNull();
    await turns.start('s1', Date.now());
    change(dir);
    expect(await end(turns)).toContain(question);
  });

  describe('while the turn before still ends', () => {
    /** Starts the turn with the answer, and gives the end of the turn that asked. */
    async function overlap(turns: TurnReports, dir: string) {
      await turns.start('s1', Date.now());
      change(dir);
      turns.noteCall('s1', 'end_turn', { waiting_for: 'answer', question: 'Manual or Rolling?' });
      const before = turns.end('s1', false);
      const started = turns.start('s1', Date.now());
      return { before, started };
    }

    it('keeps the answer for its own turn', async () => {
      const { dir } = repo();
      const turns = inProject(dir);
      const { before, started } = await overlap(turns, dir);
      await before;
      await started;
      change(dir, 'package app\n\nfunc restore() error { return nil }\n');
      expect(await end(turns)).toContain(`Does the answer of the owner ${question}`);
    });

    it('keeps the answer also when both turns end at the same time', async () => {
      const { dir } = repo();
      const turns = inProject(dir);
      const { before } = await overlap(turns, dir);
      const [first] = await Promise.all([before, turns.end('s1', false)]);
      expect(first ?? '').not.toContain(question);
    });

    it('keeps an earlier answer for the newer turn when the older turn is ready first', async () => {
      const { dir } = repo();
      const release: (() => void)[] = [];
      const turns = new TurnReports({
        roots: async () => [dir],
        covered: () => new Set(['restore.go']),
        linkedTests: () => new Set(),
        sharedDocuments: () => [],
        earlierWork: () => new Promise((resolve) => release.push(() => resolve(new Map()))),
        earlierWorkMs: 60_000,
      });
      const asked = ask(turns);
      await vi.waitFor(() => expect(release).toHaveLength(1));
      release.shift()!();
      await asked;
      change(dir);
      const older = turns.end('s1', false);
      await turns.start('s1', Date.now());
      change(dir, 'package app\n\nfunc restore() error { return nil }\n');
      const newer = turns.end('s1', false);
      const [releaseOlder, releaseNewer] = release;
      releaseOlder!();
      expect((await older) ?? '').not.toContain(question);
      releaseNewer!();
      expect(await newer).toContain(`Does the answer of the owner ${question}`);
    });

    it('keeps the answer when a prompt arrives during the comparison of the documents', async () => {
      const { dir } = repo();
      let prompt = () => {};
      const turns = new TurnReports({
        roots: async () => [dir],
        covered: () => new Set(['restore.go']),
        linkedTests: () => new Set(),
        sharedDocuments: () => {
          prompt();
          return [];
        },
      });
      await ask(turns);
      change(dir);
      let started: Promise<void> | undefined;
      prompt = () => {
        started = turns.start('s1', Date.now());
      };
      await end(turns);
      prompt = () => {};
      await started;
      change(dir, 'package app\n\nfunc restore() error { return nil }\n');
      expect(await end(turns)).toContain(`Does the answer of the owner ${question}`);
    });
  });

  it('asks after the agent settled a question that the owner answered in the terminal', async () => {
    const { dir } = repo();
    const turns = inProject(dir);
    await turns.start('s1', Date.now());
    turns.noteCall('s1', 'resolve_owner_question', { comment_id: 7, asked_at: 1 });
    change(dir);
    expect(await end(turns)).toContain(`Does the answer of the owner ${question}`);
  });

  it('stays silent when the agent recorded the change before it settled the question', async () => {
    const { dir } = repo();
    const turns = inProject(dir);
    await turns.start('s1', Date.now());
    turns.noteCall('s1', 'propose_decision', {});
    turns.noteCall('s1', 'resolve_owner_question', { comment_id: 7, asked_at: 1 });
    change(dir);
    expect(await end(turns)).toBeNull();
  });

  describe('an answer of the owner in the app', () => {
    const reply = (turns: TurnReports, id: number) =>
      turns.noteCall('s1', 'reply_to_comment', { comment_id: id, text: 'Done.', resolved: true });

    it('counts for the turn that answers its comment', async () => {
      const { dir } = repo();
      const turns = inProject(dir);
      await turns.start('s1', Date.now());
      turns.ownerAnswered('s1', 7);
      reply(turns, 7);
      change(dir);
      expect(await end(turns)).toContain(`Does the answer of the owner ${question}`);
    });

    it('counts for the turn that asks a new question on its comment', async () => {
      const { dir } = repo();
      const turns = inProject(dir);
      await turns.start('s1', Date.now());
      turns.ownerAnswered('s1', 7);
      turns.noteCall('s1', 'ask_owner', { comment_id: 7, question: 'Which name?' });
      change(dir);
      expect(await end(turns)).toContain(`Does the answer of the owner ${question}`);
    });

    it('counts for the next turn when the agent did not read it in this one', async () => {
      const { dir } = repo();
      const turns = inProject(dir);
      await turns.start('s1', Date.now());
      turns.ownerAnswered('s1', 7);
      reply(turns, 8);
      change(dir);
      expect((await end(turns)) ?? '').not.toContain(question);
      await turns.start('s1', Date.now());
      change(dir, 'package app\n\nfunc restore() error { return nil }\n');
      expect(await end(turns)).toContain(`Does the answer of the owner ${question}`);
    });

    it('counts one time', async () => {
      const { dir } = repo();
      const turns = inProject(dir);
      await turns.start('s1', Date.now());
      turns.ownerAnswered('s1', 7);
      reply(turns, 7);
      change(dir);
      await end(turns);
      await turns.start('s1', Date.now());
      change(dir, 'package app\n\nfunc restore() error { return nil }\n');
      expect((await end(turns)) ?? '').not.toContain(question);
    });

    it('stays silent when the agent recorded the change in the same turn', async () => {
      const { dir } = repo();
      const turns = inProject(dir);
      await turns.start('s1', Date.now());
      turns.ownerAnswered('s1', 7);
      turns.noteCall('s1', 'propose_decision', {});
      reply(turns, 7);
      change(dir);
      expect(await end(turns)).toBeNull();
    });

    it.each([
      ['asks later without a record', [], true],
      ['stays silent with a record after the reply', ['reply', 'propose_decision'], false],
      ['stays silent with a record before the reply', ['propose_decision', 'reply'], false],
    ])('in the work after a reminder: %s', async (_name, calls, asks) => {
      const { dir } = repo();
      const turns = inProject(dir);
      await turns.start('s1', Date.now());
      change(dir);
      await end(turns);
      turns.ownerAnswered('s1', 7);
      for (const tool of calls.length > 0 ? calls : ['reply'])
        if (tool === 'reply') reply(turns, 7);
        else turns.noteCall('s1', tool, {});
      expect(await turns.end('s1', true)).toBeNull();
      await turns.start('s1', Date.now());
      change(dir, 'package app\n\nfunc restore() error { return nil }\n');
      const reminder = (await end(turns)) ?? '';
      if (asks) expect(reminder).toContain(`Does the answer of the owner ${question}`);
      else expect(reminder).not.toContain(question);
    });
  });

  it('asks after the turn opened a pull request', async () => {
    const { dir } = repo();
    const turns = inProject(dir);
    await turns.start('s1', Date.now());
    turns.notePullRequest('s1', url);
    expect(await end(turns)).toContain(`Does the pull request of this turn ${question}`);
  });

  it('asks one question when both happened in a turn', async () => {
    const { dir } = repo();
    const turns = inProject(dir);
    await ask(turns);
    change(dir);
    turns.notePullRequest('s1', url);
    const reminder = (await end(turns))!;
    expect(reminder).toContain('the answer of the owner or the pull request of this turn');
    expect(reminder.split(question)).toHaveLength(2);
  });

  it.each(['propose_decision', 'propose_plan_change', 'share_project_file'])(
    'stays silent when the agent called %s',
    async (tool) => {
      const { dir } = repo();
      const turns = inProject(dir);
      await ask(turns);
      change(dir);
      turns.notePullRequest('s1', url);
      turns.noteCall('s1', tool, {});
      expect(await end(turns)).toBeNull();
    },
  );

  it('stays silent for a session without a published design', async () => {
    const { dir } = repo();
    const turns = inProject(dir, null);
    await ask(turns);
    change(dir);
    turns.notePullRequest('s1', url);
    expect(await end(turns)).toBeNull();
  });

  describe('for a shared document', () => {
    const digest = (text: string) => createHash('sha256').update(text).digest('hex');
    const shared = {
      id: 'f1',
      name: 'design.md',
      version: 2,
      size: 10,
      digest: digest('# Rolling\n'),
    };

    it.each([
      ['another version', '# Manual\n', 'file_id "f1" and expected_version 2'],
      ['the shared version', '# Rolling\n', null],
    ])('compares the changed file with it: %s', async (_case, text, expected) => {
      const { dir } = repo();
      const turns = inProject(dir, [shared]);
      await turns.start('s1', Date.now());
      writeFileSync(join(dir, 'design.md'), text);
      const reminder = await end(turns);
      if (expected) expect(reminder).toContain(expected);
      else expect(reminder).toBeNull();
    });

    it.each([
      ['that Git ignores', repo().dir],
      ['in a folder without Git', null],
    ])('compares an edited file %s', async (_case, dir) => {
      const folder = dir ?? mkdtempSync(join(tmpdir(), 'sessionhub-turn-'));
      const turns = new TurnReports({
        roots: async () => (dir ? [dir] : []),
        covered: () => new Set(),
        linkedTests: () => new Set(),
        sharedDocuments: () => [shared],
      });
      if (dir) writeFileSync(join(dir, '.git/info/exclude'), 'design.md\n');
      await turns.start('s1', Date.now());
      writeFileSync(join(folder, 'design.md'), '# Manual\n');
      turns.noteTool('s1', 'Write', { file_path: join(folder, 'design.md') });
      expect(await end(turns)).toContain('file_id "f1" and expected_version 2');
    });

    it('names a file once when Git and an edit both show it', async () => {
      const { dir } = repo();
      const turns = inProject(dir, [shared]);
      await turns.start('s1', Date.now());
      writeFileSync(join(dir, 'design.md'), '# Manual\n');
      turns.noteTool('s1', 'Write', { file_path: join(dir, 'design.md') });
      expect((await end(turns))!.split('This turn changed')).toHaveLength(2);
    });

    it('names no document to update when two have the name of the file', async () => {
      const { dir } = repo();
      const turns = inProject(dir, [shared, { ...shared, id: 'f2', digest: digest('# Auto\n') }]);
      await turns.start('s1', Date.now());
      writeFileSync(join(dir, 'design.md'), '# Manual\n');
      const reminder = await end(turns);
      expect(reminder).toContain('2 documents with that name');
      expect(reminder).toContain('shared_files in read_project');
      expect(reminder).not.toContain('expected_version 2');
    });

    it('ignores a deleted file and a file that no document is named after', async () => {
      const { dir } = repo();
      const turns = inProject(dir, [{ ...shared, name: 'restore.go' }]);
      await turns.start('s1', Date.now());
      rmSync(join(dir, 'restore.go'));
      writeFileSync(join(dir, 'design.md'), '# Manual\n');
      expect(await end(turns)).toBeNull();
    });
  });
});
