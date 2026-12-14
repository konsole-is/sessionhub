import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { defaultConfig } from '@sessionhub/protocol';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { ChangesService } from '../changes/changes-service.ts';
import { GithubService } from '../github/github-service.ts';
import type { TerminalHost } from '../pty/terminal-host.ts';
import { SessionService } from './session-service.ts';
import { ThreadService } from './thread-service.ts';

const PR_URL = 'https://github.com/acme/widgets/pull/2';

/** A terminal host whose agents run only in the sessions of `alive`. */
class FakeHost extends EventEmitter {
  readonly alive = new Set<string>();
  readonly written: Array<[string, string]> = [];

  isAlive(id: string): boolean {
    return this.alive.has(id);
  }

  /** The shell until the service types the agent command. */
  foreground(id: string): string | null {
    if (!this.alive.has(id)) return null;
    return this.written.some(([terminal]) => terminal === id) ? 'claude' : 'sh';
  }

  kill(id: string): void {
    if (this.alive.has(id)) this.exit(id);
  }

  async waitForExit(): Promise<void> {}

  write(id: string, data: string): void {
    this.written.push([id, data]);
  }

  spawn({ id }: { id: string }): void {
    this.alive.add(id);
  }

  async waitForOutput(): Promise<void> {}

  /** Ends a terminal as its process would. */
  exit(id: string): void {
    this.alive.delete(id);
    this.emit('exit', id, 0);
  }
}

/**
 * Sessions as after a restart of the daemon: each is idle and needs a reopen, and none has
 * a running agent until the test reopens it. Each session in `copies` holds a copy of the
 * review thread T1.
 */
function setup(sessions: Array<{ id: string; parentId?: string }>, copies: string[]) {
  const store = memoryStore();
  for (const { id, parentId = null } of sessions) {
    store.insertSession(sessionRecord({ id, parentId, state: 'idle', needsReopen: true }));
    store.insertTerminal({ id: `term-${id}`, sessionId: id, kind: 'agent', title: '', cwd: '/r' });
  }
  const host = new FakeHost();
  const notifier = quietNotifier();
  const config = () => defaultConfig();
  const sessionService = new SessionService({
    store,
    host: host as unknown as TerminalHost,
    notifier,
    config,
  });
  const mutations: Array<Record<string, string>> = [];
  const github = new GithubService({
    store,
    notifier,
    config,
    graphql: async (_query, variables = {}) => {
      mutations.push(variables);
      return {};
    },
  });
  const threads = new ThreadService({ store, sessions: sessionService, github, notifier });
  const changes = new ChangesService(store, (id) => sessionService.agentRunning(id));
  const copyOf = Object.fromEntries(
    copies.map((sessionId) => {
      const threadId = store.createThread({
        sessionId,
        root: '/r',
        path: 'a.go',
        fromLine: 3,
        toLine: 3,
        github: { prUrl: PR_URL, threadId: 'T1', outdated: false },
      });
      store.addMessage({
        threadId,
        author: 'github',
        authorName: 'octocat',
        body: 'Why?',
        at: 1,
        posted: true,
        githubId: 'C1',
      });
      return [sessionId, threadId];
    }),
  );
  const reopen = (id: string) => host.alive.add(`term-${id}`);
  const stop = (id: string) => host.alive.delete(`term-${id}`);
  const view = async (id: string) => (await changes.view(store.getSession(id)!)).threads;
  const authorsIn = (sessionId: string) =>
    store.getThread(copyOf[sessionId]!)!.messages.map((message) => message.author);
  return {
    store,
    host,
    notifier,
    sessionService,
    threads,
    copyOf,
    reopen,
    stop,
    view,
    authorsIn,
    mutations,
  };
}

describe('ThreadService.reply on a GitHub review thread', () => {
  it('sends a reply from the view of a parent to the only reopened child after a restart', async () => {
    const { threads, copyOf, reopen, view, authorsIn, host } = setup(
      [{ id: 'A' }, { id: 'B', parentId: 'A' }],
      ['A', 'B'],
    );
    reopen('B');
    const [thread] = await view('A');
    threads.reply(thread!.id, 'Fix it', 'A');
    expect(authorsIn('B')).toEqual(['github', 'you']);
    expect(authorsIn('A')).toEqual(['github']);
    expect(host.written.map(([terminal]) => terminal)).toEqual(['term-B']);
    expect(thread!.id).toBe(copyOf['A']);
  });

  it('picks the copy when the reply arrives, not when the view was read', async () => {
    const { threads, reopen, stop, view, authorsIn } = setup(
      [{ id: 'A' }, { id: 'B', parentId: 'A' }, { id: 'C', parentId: 'A' }],
      ['A', 'B', 'C'],
    );
    reopen('B');
    const [thread] = await view('A');
    stop('B');
    reopen('C');
    threads.reply(thread!.id, 'Fix it', 'A');
    expect(authorsIn('C')).toEqual(['github', 'you']);
    expect(authorsIn('B')).toEqual(['github']);
  });

  it('does not send a reply to a running session outside the view', () => {
    const { threads, copyOf, reopen, authorsIn } = setup(
      [{ id: 'A' }, { id: 'B', parentId: 'A' }, { id: 'X' }],
      ['A', 'B', 'X'],
    );
    reopen('X');
    expect(() => threads.reply(copyOf['X']!, 'Fix it', 'A')).toThrow(
      `comment ${copyOf['X']} is not in this view`,
    );
    expect(() => threads.reply(copyOf['A']!, 'Fix it', 'A')).toThrow(/no running session/);
    expect(authorsIn('X')).toEqual(['github']);
  });

  it('takes the session of the thread as the viewer when the request names none', () => {
    const { threads, copyOf, reopen, authorsIn } = setup(
      [{ id: 'A' }, { id: 'B', parentId: 'A' }],
      ['A', 'B'],
    );
    reopen('A');
    reopen('B');
    threads.reply(copyOf['B']!, 'Fix it');
    expect(authorsIn('B')).toEqual(['github', 'you']);
    expect(authorsIn('A')).toEqual(['github']);
  });

  it('refuses a viewer that is no session', () => {
    const { threads, copyOf, reopen } = setup([{ id: 'A' }], ['A']);
    reopen('A');
    expect(() => threads.reply(copyOf['A']!, 'Fix it', 'nope')).toThrow(
      expect.objectContaining({ code: 'not_found' }),
    );
    expect(() => threads.reply(copyOf['A']!, 'Fix it', 7 as unknown as string)).toThrow(
      expect.objectContaining({ code: 'not_found' }),
    );
  });

  it('opens every copy of a resolved thread again, so the view shows it open', async () => {
    const { store, threads, copyOf, reopen, view } = setup(
      [{ id: 'A' }, { id: 'B', parentId: 'A' }],
      ['A', 'B'],
    );
    for (const id of ['A', 'B']) store.updateThread(copyOf[id]!, { resolved: true });
    reopen('B');
    threads.reply(copyOf['A']!, 'Look again', 'A');
    for (const id of ['A', 'B']) expect(store.getThread(copyOf[id]!)!.resolved).toBe(false);
    expect((await view('A')).map((thread) => thread.resolved)).toEqual([false]);
  });
});

describe('ThreadService.resolve on a GitHub review thread', () => {
  it('resolves the thread on GitHub once and marks every copy', async () => {
    const { store, threads, copyOf, mutations } = setup(
      [{ id: 'A' }, { id: 'B', parentId: 'A' }, { id: 'X' }],
      ['A', 'B', 'X'],
    );
    await threads.resolve(copyOf['A']!, true);
    expect(mutations).toEqual([{ thread: 'T1' }]);
    for (const id of ['A', 'B', 'X']) expect(store.getThread(copyOf[id]!)!.resolved).toBe(true);
  });
});

describe('ChangesService.view of a GitHub review thread', () => {
  it('keeps the id of the oldest copy and tells whether a reply now is the first', async () => {
    const { threads, copyOf, reopen, stop, view } = setup(
      [{ id: 'A' }, { id: 'B', parentId: 'A' }],
      ['A', 'B'],
    );
    reopen('A');
    threads.reply(copyOf['A']!, 'Fix it', 'A');
    expect((await view('A')).map((thread) => [thread.id, thread.firstReply])).toEqual([
      [copyOf['A'], false],
    ]);
    stop('A');
    reopen('B');
    expect((await view('A')).map((thread) => [thread.id, thread.firstReply])).toEqual([
      [copyOf['A'], true],
    ]);
  });
});

describe('SessionService and the Changes views', () => {
  it('tells the views of a session and of the sessions above it when its agent starts or exits', async () => {
    const { store, host, notifier, sessionService } = setup(
      [{ id: 'A' }, { id: 'B', parentId: 'A' }],
      ['A', 'B'],
    );
    const changed = vi.spyOn(notifier, 'changed');
    await sessionService.reopen('B');
    expect(changed).toHaveBeenCalledWith('changes', 'B');
    expect(changed).toHaveBeenCalledWith('changes', 'A');
    changed.mockClear();
    host.exit(sessionService.agentTerminal('B')!.id);
    expect(changed).toHaveBeenCalledWith('changes', 'B');
    expect(changed).toHaveBeenCalledWith('changes', 'A');
    expect(store.getSession('B')!.state).toBe('ended');
  });
});
