import { readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SessionRecord } from '../store/store.ts';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { MainCheckoutWatch, readMainCheckout } from './main-checkout-watch.ts';
import { testRepo } from './test-repo.ts';

/** A repository "widgets" with the linked worktree widgets-s, and a session "s" that works in it. */
function setup(patch: Partial<SessionRecord> = {}) {
  const { home, dir, git } = testRepo();
  const worktree = join(home, 'widgets-s');
  git(dir, 'worktree', 'add', '-q', worktree, '-b', 'session/s');
  const store = memoryStore();
  store.insertSession(sessionRecord({ id: 's', cwd: worktree, state: 'working', ...patch }));
  /** While set, each read of the main checkout waits for it. */
  let hold: Promise<void> | null = null;
  const watch = new MainCheckoutWatch({
    store,
    notifier: quietNotifier(),
    readMainCheckout: async (main) => {
      const state = await readMainCheckout(main);
      await hold;
      return state;
    },
  });
  const check = () => watch.check(store.getSession('s')!);
  /** Makes the next reads wait until the returned function runs. */
  const slow = () => {
    let release = () => {};
    hold = new Promise((done) => (release = done));
    return () => {
      hold = null;
      release();
    };
  };
  return { dir, git, worktree, store, watch, check, slow, session: () => store.getSession('s')! };
}

describe('MainCheckoutWatch', () => {
  it('gives no warning on first sight', async () => {
    const { dir, check } = setup();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    expect(await check()).toBeNull();
  });

  it('takes the first snapshot when it first sees the session, so the first check can warn', async () => {
    const { dir, watch, store, check } = setup();
    await watch.see(store.getSession('s')!);
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    expect(await check()).toContain('notes.txt');
  });

  it('keeps the snapshot when it sees a session again', async () => {
    const { dir, watch, store, check } = setup();
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    await watch.see(store.getSession('s')!);
    expect(await check()).toContain('notes.txt');
  });

  it('warns once about a new file in the main checkout and names it', async () => {
    const { dir, worktree, check } = setup();
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    const warning = await check();
    expect(warning).toContain('notes.txt');
    expect(warning).toContain(dir);
    expect(warning).toContain(worktree);
    expect(await check()).toBeNull();
  });

  it('warns about a file that had changes and changed again', async () => {
    const { dir, check } = setup();
    writeFileSync(join(dir, 'base.txt'), 'one\n');
    await check();
    writeFileSync(join(dir, 'base.txt'), 'two\n');
    utimesSync(join(dir, 'base.txt'), new Date(), new Date(Date.now() + 60_000));
    expect(await check()).toContain('base.txt');
  });

  it('warns when HEAD of the main checkout moves', async () => {
    const { dir, git, check } = setup();
    await check();
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'empty');
    expect(await check()).toContain('HEAD');
  });

  it('names at most 5 files and counts the rest', async () => {
    const { dir, check } = setup();
    await check();
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'g'])
      writeFileSync(join(dir, `${name}.txt`), '');
    const warning = await check();
    for (const name of ['a', 'b', 'c', 'd', 'e']) expect(warning).toContain(`${name}.txt`);
    expect(warning).not.toContain('f.txt');
    expect(warning).not.toContain('g.txt');
    expect(warning).toContain('2 more');
  });

  it('gives no warning when the main checkout is restored', async () => {
    const { dir, check } = setup();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    await check();
    rmSync(join(dir, 'notes.txt'));
    expect(await check()).toBeNull();
  });

  it('never warns about changes inside the worktree', async () => {
    const { worktree, git, check } = setup();
    await check();
    writeFileSync(join(worktree, 'notes.txt'), 'notes\n');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-q', '-m', 'notes');
    expect(await check()).toBeNull();
  });

  it('never warns a session whose folder is the main checkout', async () => {
    const { dir } = testRepo();
    const store = memoryStore();
    store.insertSession(sessionRecord({ id: 's', cwd: dir, state: 'working' }));
    const watch = new MainCheckoutWatch({ store, notifier: quietNotifier() });
    await watch.check(store.getSession('s')!);
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    expect(await watch.check(store.getSession('s')!)).toBeNull();
  });

  it('never warns a session marked outside', async () => {
    const { dir, check } = setup({ outside: true });
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    expect(await check()).toBeNull();
  });

  it('warns once when two checks of the session run at the same time', async () => {
    const { dir, check } = setup();
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    const warnings = await Promise.all([check(), check()]);
    expect(warnings.filter(Boolean)).toHaveLength(1);
  });

  it('answers null at the time limit, and gives the cut-off warning once on the next check', async () => {
    const { dir, watch, store, check, slow } = setup();
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    const release = slow();
    const started = Date.now();
    expect(await watch.check(store.getSession('s')!, 50)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
    release();
    expect(await check()).toContain('notes.txt');
    expect(await check()).toBeNull();
  });

  it('gives a cut-off warning within the limit when each read is slower than the limit', async () => {
    const { dir, watch, store, check, slow } = setup();
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    const release = slow();
    expect(await watch.check(store.getSession('s')!, 20)).toBeNull();
    // The cut-off read finishes, and later reads stay slow.
    release();
    await new Promise((done) => setTimeout(done, 100));
    const releaseLater = slow();
    const started = Date.now();
    expect(await watch.check(store.getSession('s')!, 20)).toContain('notes.txt');
    expect(Date.now() - started).toBeLessThan(1000);
    releaseLater();
  });

  it('gives a cut-off warning once, to a check that comes while a later check reads', async () => {
    const { dir, watch, store, check, slow } = setup();
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    const releaseFirst = slow();
    expect(await watch.check(store.getSession('s')!, 20)).toBeNull();
    expect(await watch.check(store.getSession('s')!, 20)).toBeNull();
    // The first read finishes; the read of the second check stays slow.
    releaseFirst();
    const releaseSecond = slow();
    await new Promise((done) => setTimeout(done, 100));
    const started = Date.now();
    expect(await watch.check(store.getSession('s')!, 20)).toContain('notes.txt');
    expect(Date.now() - started).toBeLessThan(1000);
    releaseSecond();
    expect(await check()).toBeNull();
  });

  it('gives no warning for a failed status read, and keeps the last snapshot', async () => {
    const { dir, check } = setup();
    writeFileSync(join(dir, 'base.txt'), 'changed\n');
    await check();
    const index = join(dir, '.git', 'index');
    const saved = readFileSync(index);
    writeFileSync(index, 'broken');
    expect(await check()).toBeNull();
    writeFileSync(index, saved);
    expect(await check()).toBeNull();
  });

  it('gives no warning for a failed HEAD read, and keeps the last snapshot', async () => {
    const { dir, check } = setup();
    await check();
    const ref = join(dir, '.git', 'refs', 'heads', 'main');
    const saved = readFileSync(ref);
    writeFileSync(ref, 'broken\n');
    expect(await check()).toBeNull();
    writeFileSync(ref, saved);
    expect(await check()).toBeNull();
  });

  it('gives a cut-off warning together with a new one', async () => {
    const { dir, watch, store, check, slow } = setup();
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    const release = slow();
    await watch.check(store.getSession('s')!, 50);
    release();
    writeFileSync(join(dir, 'later.txt'), 'later\n');
    const warning = await check();
    expect(warning).toContain('notes.txt');
    expect(warning).toContain('later.txt');
  });

  it('marks the session as needing the owner, with the attention kind checkout', async () => {
    const { dir, check, session, store } = setup();
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    await check();
    expect(session()).toMatchObject({
      state: 'needs_you',
      attention: 'Changed files in the main checkout of widgets',
      attentionKind: 'checkout',
    });
    expect(store.activityOf(['s']).map((entry) => entry.text)).toContain(
      'Changed files in the main checkout of widgets',
    );
  });

  it('marks the session again at the end of a turn that cleared the attention of its warning', async () => {
    const { dir, watch, check, session, store } = setup();
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    await check();
    // The next tool of the agent and the end of its turn clear the attention.
    store.updateSession('s', { state: 'idle', attention: null });
    watch.turnEnded('s');
    expect(session()).toMatchObject({ state: 'needs_you', attentionKind: 'checkout' });
    // The owner goes on: the same warning does not mark the session a third time.
    store.updateSession('s', { state: 'idle', attention: null });
    watch.turnEnded('s');
    expect(session().state).toBe('idle');
  });

  it('does not mark the session again at a check that finds it idle', async () => {
    const { dir, check, session, store } = setup();
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    await check();
    store.updateSession('s', { state: 'idle', attention: null });
    await check();
    expect(session()).toMatchObject({ state: 'idle', attention: null });
  });

  it('keeps a permission prompt, and marks the session when the turn ends after the answer', async () => {
    const { dir, watch, check, session, store } = setup();
    await check();
    store.updateSession('s', {
      state: 'needs_you',
      attention: 'Wants to run make',
      attentionKind: 'permission',
    });
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    expect(await check()).toContain('notes.txt');
    expect(session()).toMatchObject({
      attention: 'Wants to run make',
      attentionKind: 'permission',
    });
    // The owner answers, the agent goes on, and its turn ends.
    store.updateSession('s', { state: 'working', attention: null });
    store.updateSession('s', { state: 'idle', attention: null });
    watch.turnEnded('s');
    expect(session()).toMatchObject({
      state: 'needs_you',
      attention: 'Changed files in the main checkout of widgets',
      attentionKind: 'checkout',
    });
  });
});
