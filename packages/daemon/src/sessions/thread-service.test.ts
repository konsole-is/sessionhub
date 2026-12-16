import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { defaultConfig } from '@sessionhub/protocol';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { ChangesService } from '../changes/changes-service.ts';
import { GithubHost } from '../hosts/github/github-host.ts';
import { HostRegistry } from '../hosts/registry.ts';
import { ReviewService } from '../review/review-service.ts';
import type { TerminalHost } from '../pty/terminal-host.ts';
import { SessionService, SUBMIT_DELAY_MS } from './session-service.ts';
import { ThreadService } from './thread-service.ts';

const PR_URL = 'https://github.com/acme/widgets/pull/2';

/** A terminal host whose agents run only in the sessions of `alive`. */
class FakeHost extends EventEmitter {
  readonly alive = new Set<string>();
  readonly written: Array<[string, string]> = [];

  isAlive(id: string): boolean {
    return this.alive.has(id);
  }

  /** Terminals whose agent exited since the last read of the foreground jobs. */
  readonly exited = new Set<string>();
  private readonly bare = new Set<string>();

  /** True when the process groups cannot be read. */
  unreadable = false;

  /** A live terminal runs its agent until a read after its agent exited. */
  runsJob(id: string): boolean | null {
    if (this.unreadable) return null;
    return this.alive.has(id) ? !this.bare.has(id) : null;
  }

  screenTail(): string {
    return 'Do you want to proceed?\n❯ 1. Yes\n  2. No';
  }

  async refreshForeground(): Promise<void> {
    for (const id of this.exited) this.bare.add(id);
  }

  foreground(id: string): string | null {
    return this.alive.has(id) ? 'claude' : null;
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
  const queries: string[] = [];
  const gitHub = { refuse: false };
  const github = new ReviewService({
    store,
    notifier,
    config,
    hosts: new HostRegistry([
      new GithubHost(async (query, variables = {}) => {
        if (gitHub.refuse) throw new Error('GitHub refused');
        queries.push(query);
        mutations.push(variables);
        return {};
      }),
    ]),
  });
  const threads = new ThreadService({ store, sessions: sessionService, reviews: github, notifier });
  const changes = new ChangesService(store, (id) => sessionService.agentRunning(id));
  const copyOf = Object.fromEntries(
    copies.map((sessionId) => {
      const threadId = store.createThread({
        sessionId,
        root: '/r',
        path: 'a.go',
        fromLine: 3,
        toLine: 3,
        host: {
          host: 'github',
          hostName: 'GitHub',
          prUrl: PR_URL,
          threadId: 'T1',
          outdated: false,
        },
      });
      store.addMessage({
        threadId,
        author: 'host',
        authorName: 'octocat',
        body: 'Why?',
        at: 1,
        posted: true,
        hostId: 'C1',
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
    queries,
    github: gitHub,
  };
}

describe('SessionService with the foreground jobs of agent terminals', () => {
  it('reads the foreground jobs again before it answers a permission prompt', async () => {
    const { store, reopen, host, sessionService } = setup([{ id: 'A' }], []);
    reopen('A');
    store.updateSession('A', { attention: 'Wants to run ls', attentionKind: 'permission' });
    host.exited.add('term-A');
    expect(await sessionService.answerPermission('A', true)).toBe(false);
    expect(host.written).toEqual([]);
  });

  it('reads the foreground jobs again before it types a new comment', async () => {
    const { threads, reopen, host, store } = setup([{ id: 'A' }], []);
    reopen('A');
    host.exited.add('term-A');
    const comment = { sessionId: 'A', root: '/r', path: 'b.go', fromLine: 1, toLine: 1 };
    await expect(threads.create({ ...comment, body: 'Fix it' })).rejects.toThrow(/no running/);
    expect(host.written).toEqual([]);
    expect(store.threadsOf('A')).toEqual([]);
  });

  it('reads the foreground jobs again before a reopen decides to keep the agent terminal', async () => {
    const { reopen, host, sessionService } = setup([{ id: 'A' }], []);
    reopen('A');
    host.exited.add('term-A');
    await sessionService.reopen('A');
    expect(host.alive.has('term-A')).toBe(false);
  });

  it('counts the agent as not running for typed text when the groups cannot be read', () => {
    const { reopen, host, sessionService } = setup([{ id: 'A' }], []);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      reopen('A');
      host.unreadable = true;
      expect(sessionService.agentRunning('A')).toBe(false);
      expect(stderr).not.toHaveBeenCalled();
      expect(sessionService.sendToAgent('A', 'Fix it')).toBe(false);
      expect(sessionService.sendToAgent('A', 'Fix it')).toBe(false);
      expect(host.written).toEqual([]);
      expect(sessionService.agentProcessRunning('A')).toBe(true);
      expect(stderr).toHaveBeenCalledTimes(1);
    } finally {
      stderr.mockRestore();
    }
  });
});

describe('ThreadService.reply on a GitHub review thread', () => {
  it('reads the foreground jobs again before it types, so a shell whose agent exited gets nothing', async () => {
    const { threads, copyOf, reopen, host, sessionService } = setup([{ id: 'A' }], ['A']);
    reopen('A');
    host.exited.add('term-A');
    expect(sessionService.agentRunning('A')).toBe(true);
    await expect(threads.reply(copyOf['A']!, 'Fix it', 'A')).rejects.toThrow(/no running session/);
    expect(host.written).toEqual([]);
  });

  it('sends a reply from the view of a parent to the only reopened child after a restart', async () => {
    const { threads, copyOf, reopen, view, authorsIn, host } = setup(
      [{ id: 'A' }, { id: 'B', parentId: 'A' }],
      ['A', 'B'],
    );
    reopen('B');
    const [thread] = await view('A');
    await threads.reply(thread!.id, 'Fix it', 'A');
    expect(authorsIn('B')).toEqual(['host', 'you']);
    expect(authorsIn('A')).toEqual(['host']);
    expect(host.written.map(([terminal]) => terminal)).toEqual(['term-B']);
    expect(thread!.id).toBe(copyOf['A']);
  });

  it('types a reply and presses Enter in a later write, so an agent does not take the Enter as part of a paste', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const { threads, reopen, view, host } = setup([{ id: 'A' }], ['A']);
      reopen('A');
      const [thread] = await view('A');
      await threads.reply(thread!.id, 'Fix it', 'A');
      expect(host.written).toHaveLength(1);
      expect(host.written[0]![1]).toContain('Fix it');
      expect(host.written[0]![1].endsWith('Fix it')).toBe(true);
      await vi.advanceTimersByTimeAsync(SUBMIT_DELAY_MS);
      expect(host.written).toEqual([host.written[0], ['term-A', '\r']]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('types a second message only after the Enter of the first, so two messages stay apart', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const { reopen, host, sessionService } = setup([{ id: 'A' }], []);
      reopen('A');
      expect(sessionService.sendToAgent('A', 'one')).toBe(true);
      expect(sessionService.sendToAgent('A', 'two')).toBe(true);
      expect(host.written).toEqual([['term-A', 'one']]);
      await vi.advanceTimersByTimeAsync(SUBMIT_DELAY_MS * 4);
      expect(host.written).toEqual([
        ['term-A', 'one'],
        ['term-A', '\r'],
        ['term-A', 'two'],
        ['term-A', '\r'],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('presses no Enter when the agent exits before the delay ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const { threads, reopen, view, host } = setup([{ id: 'A' }], ['A']);
      reopen('A');
      const [thread] = await view('A');
      await threads.reply(thread!.id, 'Fix it', 'A');
      host.exit('term-A');
      await vi.advanceTimersByTimeAsync(SUBMIT_DELAY_MS);
      expect(host.written).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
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
    await threads.reply(thread!.id, 'Fix it', 'A');
    expect(authorsIn('C')).toEqual(['host', 'you']);
    expect(authorsIn('B')).toEqual(['host']);
  });

  it('does not send a reply to a running session outside the view', async () => {
    const { threads, copyOf, reopen, authorsIn } = setup(
      [{ id: 'A' }, { id: 'B', parentId: 'A' }, { id: 'X' }],
      ['A', 'B', 'X'],
    );
    reopen('X');
    await expect(threads.reply(copyOf['X']!, 'Fix it', 'A')).rejects.toThrow(
      `comment ${copyOf['X']} is not in this view`,
    );
    await expect(threads.reply(copyOf['A']!, 'Fix it', 'A')).rejects.toThrow(/no running session/);
    expect(authorsIn('X')).toEqual(['host']);
  });

  it('takes the session of the thread as the viewer when the request names none', async () => {
    const { threads, copyOf, reopen, authorsIn } = setup(
      [{ id: 'A' }, { id: 'B', parentId: 'A' }],
      ['A', 'B'],
    );
    reopen('A');
    reopen('B');
    await threads.reply(copyOf['B']!, 'Fix it');
    expect(authorsIn('B')).toEqual(['host', 'you']);
    expect(authorsIn('A')).toEqual(['host']);
  });

  it('refuses a viewer that is no session', async () => {
    const { threads, copyOf, reopen } = setup([{ id: 'A' }], ['A']);
    reopen('A');
    await expect(threads.reply(copyOf['A']!, 'Fix it', 'nope')).rejects.toThrow(
      expect.objectContaining({ code: 'not_found' }),
    );
    await expect(threads.reply(copyOf['A']!, 'Fix it', 7 as unknown as string)).rejects.toThrow(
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
    await threads.reply(copyOf['A']!, 'Look again', 'A');
    for (const id of ['A', 'B']) expect(store.getThread(copyOf[id]!)!.resolved).toBe(false);
    expect((await view('A')).map((thread) => thread.resolved)).toEqual([false]);
  });

  it('reopens a resolved thread on GitHub too, so the next poll keeps it open', async () => {
    const { store, threads, copyOf, reopen, queries, mutations } = setup([{ id: 'A' }], ['A']);
    store.updateThread(copyOf['A']!, { resolved: true });
    reopen('A');
    await threads.reply(copyOf['A']!, 'Look again', 'A');
    expect(queries.map((query) => query.match(/(\w+)\(input/)?.[1])).toEqual([
      'unresolveReviewThread',
    ]);
    expect(mutations).toEqual([{ thread: 'T1' }]);
  });

  it('sends nothing when GitHub refuses to reopen the thread', async () => {
    const { store, threads, copyOf, reopen, authorsIn, host, github } = setup([{ id: 'A' }], ['A']);
    store.updateThread(copyOf['A']!, { resolved: true });
    reopen('A');
    github.refuse = true;
    await expect(threads.reply(copyOf['A']!, 'Look again', 'A')).rejects.toThrow('GitHub refused');
    expect(authorsIn('A')).toEqual(['host']);
    expect(host.written).toEqual([]);
    expect(store.getThread(copyOf['A']!)!.resolved).toBe(true);
  });

  it('refuses an empty reply before it reopens the thread on GitHub', async () => {
    const { store, threads, copyOf, reopen, queries } = setup([{ id: 'A' }], ['A']);
    store.addMessage({ threadId: copyOf['A']!, author: 'you', authorName: 'You', body: 'Why?' });
    store.updateThread(copyOf['A']!, { resolved: true });
    reopen('A');
    await expect(threads.reply(copyOf['A']!, ' ', 'A')).rejects.toThrow('the message is empty');
    expect(queries).toEqual([]);
    expect(store.getThread(copyOf['A']!)!.resolved).toBe(true);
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
    await threads.reply(copyOf['A']!, 'Fix it', 'A');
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
