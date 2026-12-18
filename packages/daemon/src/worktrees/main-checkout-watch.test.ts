import { existsSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SessionRecord } from '../store/store.ts';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import {
  MainCheckoutWatch,
  readMainCheckout,
  type MainCheckoutState,
} from './main-checkout-watch.ts';
import { testRepo, withFilteredSubmodule } from './test-repo.ts';

/** A repository "widgets" with the linked worktree widgets-s, and a session "s" that works in it. */
function testRepoWithSession(patch: Partial<SessionRecord> = {}) {
  const { home, dir, git } = testRepo();
  const worktree = join(home, 'widgets-s');
  git(dir, 'worktree', 'add', '-q', worktree, '-b', 'session/s');
  const store = memoryStore();
  store.insertSession(sessionRecord({ id: 's', cwd: worktree, state: 'working', ...patch }));
  return { dir, git, worktree, store };
}

/** testRepoWithSession, with a watch whose reads the test can hold. */
function setup(patch: Partial<SessionRecord> = {}) {
  const { dir, git, worktree, store } = testRepoWithSession(patch);
  /** While gated, each read of the main checkout waits until the test releases it. */
  let gated = false;
  const waiting: Array<() => void> = [];
  let arrived = 0;
  let reads = 0;
  const arrivals: Array<{ count: number; done: () => void }> = [];
  const watch = new MainCheckoutWatch({
    store,
    notifier: quietNotifier(),
    readMainCheckout: async (main) => {
      reads++;
      const state = await readMainCheckout(main);
      if (gated) {
        const released = new Promise<void>((done) => waiting.push(done));
        arrived++;
        for (const arrival of arrivals.filter((item) => item.count <= arrived)) arrival.done();
        await released;
      }
      return state;
    },
  });
  const check = () => watch.check(store.getSession('s')!);
  const gate = () => (gated = true);
  /** Resolves once `count` reads in all have come to the gate. */
  const readsWaiting = (count: number) =>
    new Promise<void>((done) => {
      if (arrived >= count) done();
      else arrivals.push({ count, done });
    });
  const releaseRead = () => waiting.shift()!();
  const ungate = () => {
    gated = false;
    for (const release of waiting.splice(0)) release();
  };
  return {
    dir,
    git,
    worktree,
    store,
    watch,
    check,
    gate,
    readsWaiting,
    releaseRead,
    ungate,
    reads: () => reads,
    session: () => store.getSession('s')!,
  };
}

/** Lets every promise callback that waits for no input or output run. */
const settle = () => new Promise((done) => setImmediate(done));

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

  it('keeps no snapshot of an archived session that it forgot, also from a read during forget', async () => {
    const { dir, store, watch, check, gate, readsWaiting, ungate } = setup();
    await check();
    gate();
    const running = check();
    await readsWaiting(1);
    store.updateSession('s', { state: 'archived' });
    watch.forget('s');
    ungate();
    await running;
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    expect(await check()).toBeNull();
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
    const { dir, watch, store, check, gate, ungate } = setup();
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    gate();
    const started = Date.now();
    expect(await watch.check(store.getSession('s')!, 50)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
    ungate();
    expect(await check()).toContain('notes.txt');
    expect(await check()).toBeNull();
  });

  it('gives a cut-off warning within the limit when each read is slower than the limit', async () => {
    const { dir, watch, store, check, gate, readsWaiting, releaseRead, ungate } = setup();
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    gate();
    expect(await watch.check(store.getSession('s')!, 20)).toBeNull();
    await readsWaiting(1);
    releaseRead();
    await settle();
    const started = Date.now();
    expect(await watch.check(store.getSession('s')!, 20)).toContain('notes.txt');
    expect(Date.now() - started).toBeLessThan(1000);
    ungate();
  });

  it('gives a cut-off warning once, to a check that comes while a later check reads', async () => {
    const { dir, watch, store, check, gate, readsWaiting, releaseRead, ungate } = setup();
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    gate();
    expect(await watch.check(store.getSession('s')!, 20)).toBeNull();
    expect(await watch.check(store.getSession('s')!, 20)).toBeNull();
    // The read of the first check finishes; the read of the second check waits.
    await readsWaiting(1);
    releaseRead();
    await readsWaiting(2);
    const started = Date.now();
    expect(await watch.check(store.getSession('s')!, 20)).toContain('notes.txt');
    expect(Date.now() - started).toBeLessThan(1000);
    ungate();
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

  it('reads twice for five checks that come during one held read', async () => {
    const { dir, watch, store, check, gate, readsWaiting, ungate, reads } = setup();
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    const before = reads();
    gate();
    const warnings = await Promise.all(
      [1, 2, 3, 4, 5].map(() => watch.check(store.getSession('s')!, 20)),
    );
    expect(warnings).toEqual([null, null, null, null, null]);
    await readsWaiting(1);
    ungate();
    expect(await check()).toContain('notes.txt');
    // This check waits for every read before it, and adds one read of its own.
    expect(await check()).toBeNull();
    expect(reads() - before).toBe(3);
  });

  it('runs no clean filter that a submodule of the main checkout configures', async () => {
    const { home, dir, git } = testRepo();
    const marker = withFilteredSubmodule(home, dir, git, dir);
    await readMainCheckout(dir);
    expect(existsSync(marker)).toBe(false);
  });

  it('gives up a read that never ends, and keeps the last snapshot', async () => {
    const { dir, store } = testRepoWithSession();
    // Git runs before each check, outside the watch, so that only the held read meets the limit.
    let state: MainCheckoutState | null = await readMainCheckout(dir);
    const watch = new MainCheckoutWatch({
      store,
      notifier: quietNotifier(),
      readLimitMs: 50,
      readMainCheckout: async () => state ?? new Promise<never>(() => {}),
    });
    const check = () => watch.check(store.getSession('s')!);
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    const changed = await readMainCheckout(dir);
    state = null;
    expect(await check()).toBeNull();
    state = changed;
    expect(await check()).toContain('notes.txt');
  });

  it('gives a cut-off warning together with a new one', async () => {
    const { dir, watch, store, check, gate, readsWaiting, ungate } = setup();
    await check();
    writeFileSync(join(dir, 'notes.txt'), 'notes\n');
    gate();
    await watch.check(store.getSession('s')!, 50);
    await readsWaiting(1);
    writeFileSync(join(dir, 'later.txt'), 'later\n');
    ungate();
    const warning = await check();
    expect(warning).toContain('notes.txt');
    expect(warning).toContain('later.txt');
  });

  it('warns when a dangling symlink in the main checkout points somewhere else', async () => {
    const { dir, check } = setup();
    symlinkSync('missing-a', join(dir, 'link'));
    await check();
    rmSync(join(dir, 'link'));
    symlinkSync('missing-b', join(dir, 'link'));
    expect(await check()).toContain('link');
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

  it.each([
    { wait: 'outside work', state: 'waiting', attention: 'CI on #120', attentionKind: null },
    { wait: 'an answer', state: 'needs_you', attention: 'Merge now?', attentionKind: 'question' },
  ] as const)(
    'does not mark a later turn for a warning of a turn that ended with a wait for $wait',
    async ({ state, attention, attentionKind }) => {
      const { dir, watch, check, session, store } = setup();
      await check();
      writeFileSync(join(dir, 'notes.txt'), 'notes\n');
      expect(await check()).toContain('notes.txt');
      store.updateSession('s', { state, attention, attentionKind });
      watch.turnEnded('s');
      expect(session()).toMatchObject({ state, attention });
      // The next turn changes nothing in the main checkout and ends with no attention.
      store.updateSession('s', { state: 'working', attention: null });
      expect(await check()).toBeNull();
      store.updateSession('s', { state: 'idle', attention: null });
      watch.turnEnded('s');
      expect(session()).toMatchObject({ state: 'idle', attention: null });
    },
  );
});
