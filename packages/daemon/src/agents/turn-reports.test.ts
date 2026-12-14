import { execFileSync } from 'node:child_process';
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TurnReports } from './turn-reports.ts';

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

/** A turn tracker for one session in `dir`, whose explanations cover `covered`. */
function setup(dir: string, covered: string[] = []) {
  const turns = new TurnReports({
    roots: async () => [dir],
    covered: () => new Set(covered),
  });
  return turns;
}

/** Waits until the turn read the HEAD commits, as a turn does long before it stops. */
const started = () => new Promise((done) => setTimeout(done, 200));

describe('TurnReports', () => {
  it('names the changed files that no explanation covers, and asks for a status report', async () => {
    const { dir } = repo();
    const turns = setup(dir);
    turns.start('s1', Date.now());
    await started();
    writeFileSync(join(dir, 'restore.go'), 'package app\n\nfunc restore() {}\n');
    turns.noteTool('s1', 'Edit', { file_path: join(dir, 'restore.go') });
    const reminder = await turns.end('s1', false);
    expect(reminder).toContain('no explanation covers: restore.go.');
    expect(reminder).toContain('explain_changes');
    expect(reminder).toContain('report_status');
  });

  it('is null when the explanations cover the files and the agent reported', async () => {
    const { dir } = repo();
    const turns = setup(dir, ['restore.go']);
    turns.start('s1', Date.now());
    await started();
    writeFileSync(join(dir, 'restore.go'), 'package app\n\nfunc restore() {}\n');
    turns.noteCall('s1', 'report_status');
    expect(await turns.end('s1', false)).toBeNull();
  });

  it('finds files that a shell command changed, but not files changed before the turn', async () => {
    const { dir } = repo();
    writeFileSync(join(dir, 'old.txt'), 'from an earlier turn\n');
    const past = new Date(Date.now() - 60_000);
    utimesSync(join(dir, 'old.txt'), past, past);
    const turns = setup(dir);
    turns.start('s1', Date.now() - 1000);
    await started();
    writeFileSync(join(dir, 'backup.sh'), 'echo backup\n');
    const reminder = await turns.end('s1', false);
    expect(reminder).toContain('backup.sh');
    expect(reminder).not.toContain('old.txt');
  });

  it('finds files that the turn committed', async () => {
    const { dir, git } = repo();
    const turns = setup(dir);
    turns.start('s1', Date.now());
    await started();
    writeFileSync(join(dir, 'retry.go'), 'package app\n');
    git('add', '.');
    git('commit', '-q', '-m', 'retry');
    expect(await turns.end('s1', false)).toContain('retry.go');
  });

  it('asks about a pull request that the turn opened without an explanation', async () => {
    const { dir } = repo();
    const turns = setup(dir);
    turns.start('s1', Date.now());
    await started();
    turns.notePullRequest('s1', 'https://github.com/example/widgets-api/pull/7');
    const reminder = await turns.end('s1', false);
    expect(reminder).toContain('opened https://github.com/example/widgets-api/pull/7');
    expect(reminder).toContain('declare_workspace');
    expect(reminder).toContain('report_status');
  });

  it('is null for a turn that changed nothing', async () => {
    const { dir } = repo();
    const turns = setup(dir);
    turns.start('s1', Date.now());
    await started();
    expect(await turns.end('s1', false)).toBeNull();
  });

  it('reminds once a turn: not when the agent stops again, and not after the turn ended', async () => {
    const { dir } = repo();
    const turns = setup(dir);
    turns.start('s1', Date.now());
    await started();
    writeFileSync(join(dir, 'backup.sh'), 'echo backup\n');
    expect(await turns.end('s1', true)).toBeNull();
    expect(await turns.end('s1', false)).toBeNull();
  });

  it('is null for a session whose turn it did not see start', async () => {
    const { dir } = repo();
    expect(await setup(dir).end('s1', false)).toBeNull();
  });
});
