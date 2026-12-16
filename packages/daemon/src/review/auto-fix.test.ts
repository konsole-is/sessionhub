import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { defaultConfig, type Config, type HostComment } from '@sessionhub/protocol';
import { FakeCodeHost, prRead } from '../../test/fake-code-host.ts';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { HostRegistry } from '../hosts/registry.ts';
import { SessionService } from '../sessions/session-service.ts';
import { ThreadService } from '../sessions/thread-service.ts';
import type { TerminalHost } from '../pty/terminal-host.ts';
import { AutoFix } from './auto-fix.ts';
import { ReviewService } from './review-service.ts';

const PR = 'https://github.com/acme/widgets/pull/5';
const KEY = 'github:acme/widgets#5';

/** A terminal host whose agent runs in each terminal of `alive`, and that records what is typed. */
class FakeTerminals extends EventEmitter {
  readonly alive = new Set<string>(['term-A']);
  readonly written: string[] = [];
  isAlive(id: string): boolean {
    return this.alive.has(id);
  }
  runsJob(id: string): boolean | null {
    return this.alive.has(id) ? true : null;
  }
  async refreshForeground(): Promise<void> {}
  foreground(id: string): string | null {
    return this.alive.has(id) ? 'claude' : null;
  }
  write(_id: string, data: string): void {
    this.written.push(data);
  }
}

const comment = (id: string, login: string, body: string): HostComment => ({
  id,
  author: { login, bot: false },
  body,
  createdAt: Date.now() + 1000,
  editedAt: null,
});

/**
 * The session A, whose agent runs, with the pull request PR read once unless `read` is false,
 * and auto-fix off. The
 * read has a merge conflict, the comments IC_1 and IC_2, and the review thread T1.
 */
async function setup({ read = true } = {}) {
  const store = memoryStore();
  store.insertSession(sessionRecord({ id: 'A', cwd: '/nowhere', state: 'idle' }));
  store.insertTerminal({ id: 'term-A', sessionId: 'A', kind: 'agent', title: '', cwd: '/r' });
  store.addArtifact('A', { kind: 'pr', title: '#5', url: PR });
  const terminals = new FakeTerminals();
  const code = new FakeCodeHost();
  const notifier = quietNotifier();
  const settings: Config = defaultConfig();
  const config = () => settings;
  const sessions = new SessionService({
    store,
    host: terminals as unknown as TerminalHost,
    notifier,
    config,
  });
  const reviews = new ReviewService({ store, notifier, config, hosts: new HostRegistry([code]) });
  const threads = new ThreadService({ store, sessions, reviews, notifier });
  const autoFix = new AutoFix({ store, reviews, threads, sessions, notifier, config });
  if (read) await reviews.poll(false);
  /** Lets the host answer with the read of PR plus `comments`, and reads it again. */
  const add = async (...comments: HostComment[]) => {
    const read = prRead();
    code.answer = () => ({
      ...read,
      detail: { ...read.detail, comments: [...read.detail.comments, ...comments] },
    });
    await reviews.poll(true);
  };
  const typed = () => terminals.written.join('');
  const waiting = () => reviews.gitView('A').items[0]!.waiting;
  return { store, terminals, code, settings, reviews, threads, autoFix, add, typed, waiting };
}

describe('AutoFix', () => {
  it('sends nothing while auto-fix is off', async () => {
    const { autoFix, add, typed, waiting } = await setup();
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(typed()).toBe('');
    expect(waiting().map((entry) => entry.id)).toContain('IC_new');
  });

  it('never sends what waited when it was turned on, and sends each later entry once, together', async () => {
    const { autoFix, settings, add, typed, waiting, store } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    expect(typed()).toBe('');
    expect(waiting().map((entry) => entry.kind)).toEqual(['conflict']);
    await add(comment('IC_new', 'erin', 'Rename it.'), comment('IC_more', 'erin', 'And this.'));
    await autoFix.run();
    expect(typed()).toContain('Auto-fix: 2 new entries of review feedback on acme/widgets #5.');
    expect(typed()).toContain('GitHub comment by erin:');
    expect(typed()).toContain("The owner's instructions:");
    expect(typed().match(/\[sessionhub comment/g)).toHaveLength(2);
    expect(waiting().map((entry) => entry.kind)).toEqual(['conflict']);
    const thread = store.getThread(store.findHostThread('A', 'IC_new')!)!;
    expect(thread).toMatchObject({ fix: true, host: { entry: 'comment' } });
    const sent = typed();
    await autoFix.run();
    expect(typed()).toBe(sent);
  });

  it('ends its message with the instructions of the owner', async () => {
    const { autoFix, settings, add, typed } = await setup();
    settings.reviews.autoFix = true;
    settings.reviews.instructions = 'Only fix typos.';
    await autoFix.run();
    await add(comment('IC_new', 'erin', 'Typo here.'));
    await autoFix.run();
    expect(typed()).toMatch(/The owner's instructions:\W+Only fix typos\.\W*$/);
  });

  it('waits until the agent waits for input, unless the owner chose to send at once', async () => {
    const { autoFix, settings, add, typed, store } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    store.updateSession('A', { state: 'working' });
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(typed()).toBe('');
    settings.reviews.sendWhen = 'now';
    await autoFix.run();
    expect(typed()).toContain('Rename it.');
  });

  it('never types into a prompt for a permission, also when it sends at once', async () => {
    const { autoFix, settings, add, typed, store } = await setup();
    settings.reviews.autoFix = true;
    settings.reviews.sendWhen = 'now';
    await autoFix.run();
    store.updateSession('A', { state: 'needs_you', attentionKind: 'permission' });
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(typed()).toBe('');
    store.updateSession('A', { state: 'idle', attentionKind: null });
    await autoFix.run();
    expect(typed()).toContain('Rename it.');
  });

  it('turns on only after a first read, so that it never sends what waited before', async () => {
    const { autoFix, settings, reviews, store, typed, add } = await setup({ read: false });
    settings.reviews.autoFix = true;
    await autoFix.run();
    expect(store.value('autoFix')).toBeNull();
    await reviews.poll(false);
    await autoFix.run();
    expect(store.value('autoFix')).toBe('on');
    expect(typed()).toBe('');
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(typed()).toContain('Rename it.');
  });

  it('keeps an entry waiting for the owner while the agent does not run, and sends it once it runs', async () => {
    const { autoFix, settings, add, typed, terminals, waiting } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    terminals.alive.clear();
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(typed()).toBe('');
    expect(waiting().map((entry) => entry.id)).toContain('IC_new');
    terminals.alive.add('term-A');
    await autoFix.run();
    expect(typed()).toContain('Rename it.');
    expect(waiting().map((entry) => entry.id)).not.toContain('IC_new');
  });

  it('sends only the kinds that wait, and nothing of a kind that the owner switched off', async () => {
    const { autoFix, settings, add, typed, waiting } = await setup();
    settings.reviews.autoFix = true;
    settings.reviews.waits.comments = false;
    await autoFix.run();
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(typed()).toBe('');
    expect(waiting().map((entry) => entry.id)).not.toContain('IC_new');
  });

  it('sends a merge conflict that comes back after the pull request was clean', async () => {
    const { autoFix, settings, code, reviews, typed } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    code.answer = () => prRead({ mergeable: 'MERGEABLE' as 'CONFLICTING' });
    await reviews.poll(true);
    code.answer = () => prRead();
    await reviews.poll(true);
    await autoFix.run();
    expect(typed()).toContain('merge conflicts');
  });

  it('lets the session hand an entry back with a question, which waits until the owner reads it', async () => {
    const { autoFix, settings, add, threads, store, reviews, waiting } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    await add(comment('IC_new', 'erin', 'Rename it everywhere?'));
    await autoFix.run();
    const threadId = store.findHostThread('A', 'IC_new')!;
    threads.askOwner('A', threadId, 'This touches the public API. Go ahead?');
    expect(waiting()).toMatchObject([
      { kind: 'conflict' },
      { kind: 'comment', id: 'IC_new', question: 'This touches the public API. Go ahead?' },
    ]);
    expect(store.getThread(threadId)).toMatchObject({ fix: false });
    expect(store.getThread(threadId)!.messages).toContainEqual(
      expect.objectContaining({
        author: 'agent',
        body: 'This touches the public API. Go ahead?',
      }),
    );
    expect(store.getSession('A')).toMatchObject({ state: 'needs_you', attentionKind: 'review' });
    reviews.markRead(KEY, ['IC_new']);
    expect(waiting().map((entry) => entry.id)).not.toContain('IC_new');
  });

  it('refuses a question about a comment that is no review feedback', async () => {
    const { threads, store } = await setup();
    const threadId = store.createThread({
      sessionId: 'A',
      root: '/r',
      path: 'a.go',
      fromLine: 1,
      toLine: 1,
    });
    expect(() => threads.askOwner('A', threadId, 'Why?')).toThrow('reply_to_comment');
  });
});
