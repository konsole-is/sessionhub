import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  defaultConfig,
  type Config,
  type HostComment,
  type HostReview,
  type HostReviewThread,
  type PullRequestDetail,
} from '@sessionhub/protocol';
import { FakeCodeHost, prRead } from '../../test/fake-code-host.ts';
import { memoryStore, quietNotifier, reviewRecord, sessionRecord } from '../../test/helpers.ts';
import { GeminiQueue } from '../agents/gemini-queue.ts';
import { ClaudeAdapter } from '../agents/claude-adapter.ts';
import { TurnReports } from '../agents/turn-reports.ts';
import { HostRegistry } from '../hosts/registry.ts';
import { Autopilot } from '../projects/autopilot.ts';
import { ProjectService } from '../projects/project-service.ts';
import { SessionService } from '../sessions/session-service.ts';
import { ThreadService } from '../sessions/thread-service.ts';
import type { TerminalHost } from '../pty/terminal-host.ts';
import { AutoFix, takesAutoFix } from './auto-fix.ts';
import { ReviewService } from './review-service.ts';

const PR = 'https://github.com/acme/widgets/pull/5';
const KEY = 'github:acme/widgets#5';

/** A terminal host whose agent runs in each terminal of `alive`, and that records what is typed. */
class FakeTerminals extends EventEmitter {
  readonly alive = new Set<string>(['term-A']);
  readonly written: string[] = [];
  child = 'claude';
  processName(): string {
    return this.child;
  }
  isAlive(id: string): boolean {
    return this.alive.has(id);
  }
  runsJob(id: string): boolean | null {
    return this.alive.has(id) ? true : null;
  }
  pid(): number {
    return 10;
  }
  foregroundGroup(): number {
    return 20;
  }
  async refreshForeground(): Promise<void> {}
  foreground(id: string): string | null {
    return this.alive.has(id) ? 'claude' : null;
  }
  write(_id: string, data: string): void {
    this.written.push(data);
  }
}

function expectCleared(written: string[]) {
  const lines = written.at(-2)!.split('\x1b\r');
  expect(lines.length).toBeGreaterThan(1);
  expect(written.at(-1)).toBe(lines.map(() => '\x15').join('\x7f'));
}

const review = (id: string, login: string, body: string): HostReview => ({
  id,
  author: { login, bot: true },
  state: 'commented',
  body,
  submittedAt: Date.now() + 2000,
});

const reviewThread = (
  id: string,
  reviewId: string | null,
  login: string,
  body: string,
): HostReviewThread => ({
  id,
  path: 'src/export.ts',
  startLine: null,
  line: 3,
  resolved: false,
  outdated: false,
  reviewId,
  comments: [{ ...comment(`${id}_C`, login, body), author: { login, bot: true } }],
});

const comment = (id: string, login: string, body: string): HostComment => ({
  id,
  author: { login, bot: false },
  body,
  createdAt: Date.now() + 1000,
  editedAt: null,
});

/**
 * The session A, whose agent runs, with the pull request PR of the user `author` read once
 * unless `read` is false, and auto-fix off. The
 * read has a merge conflict, the comments IC_1 and IC_2, and the review thread T1.
 */
async function setup({ read = true, author = 'alice' } = {}) {
  const prOf = () => prRead({ author: { login: author, __typename: 'User' } });
  const store = memoryStore();
  store.insertSession(sessionRecord({ id: 'A', cwd: '/nowhere', state: 'idle', hooksSeen: true }));
  store.insertTerminal({ id: 'term-A', sessionId: 'A', kind: 'agent', title: '', cwd: '/r' });
  store.addArtifact('A', { kind: 'pr', title: '#5', url: PR });
  const terminals = new FakeTerminals();
  const code = new FakeCodeHost();
  code.answer = () => prOf();
  const notifier = quietNotifier();
  const settings: Config = defaultConfig();
  const config = () => settings;
  const open = (): SessionService =>
    new SessionService({
      store,
      projectWakes: () => autopilot,
      confirmComment: (id, request) => threads.confirmComment(id, request),
      canRetryFeedback: (id, requests) => reviews.canRetryFeedback(id, requests),
      host: terminals as unknown as TerminalHost,
      readProcesses: async () => [
        { pid: 10, ppid: 1, pgid: 10, tpgid: 20, name: 'sh' },
        { pid: 20, ppid: 10, pgid: 20, tpgid: 20, name: 'custom' },
        { pid: 21, ppid: 20, pgid: 20, tpgid: 20, name: terminals.processName() },
      ],
      notifier,
      config,
    });
  const sessions = open();
  const projects = new ProjectService({
    store,
    sessions,
    identity: { memberId: 'owner', deviceSeed: Buffer.alloc(32), devicePublicKey: '00' },
    notify: (topic) => notifier.changed(topic),
  });
  const pendingStops = new Set<string>();
  const reopen = () => {
    const turns = new TurnReports({
      store,
      roots: async () => [],
      covered: () => new Set(),
      linkedTests: () => new Set(),
    });
    const autopilot = new Autopilot({
      store,
      sessions,
      projects,
      notifier,
      turns,
      config,
      pendingStop: (id) => pendingStops.has(id),
    });
    return { autopilot, turns };
  };
  const { autopilot, turns } = reopen();
  const reviews = new ReviewService({
    store,
    notifier,
    config,
    hosts: new HostRegistry([code]),
    getsAutoFix: (id) => takesAutoFix(store, sessions, id),
  });
  const ownerAnswered = vi.fn();
  const threads = new ThreadService({ store, sessions, reviews, notifier, ownerAnswered });
  const autoFix = new AutoFix({ store, reviews, threads, sessions, notifier, config });
  if (read) await reviews.poll(false);
  /** Lets the host answer with the read of PR plus `comments`, and reads it again. */
  const add = async (...comments: HostComment[]) => {
    const read = prOf();
    code.answer = () => ({
      ...read,
      detail: { ...read.detail, comments: [...read.detail.comments, ...comments] },
    });
    await reviews.poll(true);
  };
  /**
   * Lets the host answer with the read of PR plus `reviews` and `threads`, and reads it again.
   * The session has no folder of the repository, so the threads are stored here, as a read
   * stores them in a session that has one.
   */
  const addReviews = async ({
    reviews: added = [],
    threads = [],
  }: Partial<Pick<PullRequestDetail, 'reviews' | 'threads'>>) => {
    for (const thread of threads) {
      if (store.findHostThread('A', thread.id) !== null) continue;
      store.createThread({
        sessionId: 'A',
        root: '/r',
        path: thread.path,
        fromLine: thread.line,
        toLine: thread.line,
        host: {
          host: 'github',
          hostName: 'GitHub',
          prUrl: PR,
          threadId: thread.id,
          outdated: false,
        },
      });
    }
    const read = prOf();
    code.answer = () => ({
      ...read,
      detail: {
        ...read.detail,
        reviews: [...read.detail.reviews, ...added],
        threads: [...read.detail.threads, ...threads],
      },
    });
    await reviews.poll(true);
  };
  const typed = () => terminals.written.join('');
  const waiting = () => reviews.gitView('A').items[0]!.waiting;
  return {
    projects,
    autopilot,
    turns,
    open,
    reopen,
    pendingStops,
    store,
    sessions,
    terminals,
    code,
    settings,
    reviews,
    threads,
    ownerAnswered,
    autoFix,
    add,
    addReviews,
    typed,
    waiting,
    notifier,
  };
}

describe('AutoFix', () => {
  async function projectFeedback() {
    const ctx = await setup();
    const { projects, store, settings, autoFix } = ctx;
    const { id: projectId } = projects.create({ name: 'Parser', fromSessionId: 'A' });
    const set = (enabled: boolean, limit = 1) =>
      projects.setAutopilot({ projectId, enabled, prompt: null, limit });
    set(true);
    store.insertSession(sessionRecord({ id: 'B', state: 'idle' }));
    projects.request(
      projectId,
      { kind: 'joinSession', sessionId: 'B' },
      { sessionId: null, confirmed: [] },
    );
    settings.reviews.autoFix = true;
    await autoFix.run();
    return { ...ctx, set };
  }

  it('keeps auto-fix due while the project is full and checks again before Enter', async () => {
    const { autoFix, store, add, typed, terminals, reviews, set } = await projectFeedback();
    await add(comment('IC_new', 'erin', 'Rename it.'));
    store.updateSession('B', { state: 'working' });
    await autoFix.run();
    expect(typed()).toBe('');
    store.updateSession('B', { state: 'idle' });
    vi.spyOn(terminals, 'refreshForeground').mockImplementation(async () => {
      if (typed().includes('Rename it.')) store.updateSession('B', { state: 'starting' });
    });
    await autoFix.run();
    expectCleared(terminals.written);
    expect(reviews.autoFixDue().has('A')).toBe(true);
    autoFix.start();
    await autoFix.run();
    set(false);
    await vi.waitFor(
      () => expect(terminals.written.filter((text) => text === '\r')).toHaveLength(1),
      3000,
    );
    expect(reviews.autoFixDue().has('A')).toBe(false);
  });

  it.each(['accepted', 'uncertain', 'refused'])(
    'counts an auto-fix wake across restart when the queue is %s',
    async (result) => {
      const { autoFix, store, add, sessions, reviews, reopen, typed } = await projectFeedback();
      store.updateSession('A', { agent: 'codex', hooksSeen: false, usesCodex: true });
      const send = vi.fn(async () => {
        if (result === 'uncertain') throw new Error('Inbox acknowledgement lost');
        return result === 'accepted';
      });
      sessions.setInbox('A', { open: async () => ({ send, close: () => {} }) });
      await add(comment('IC_new', 'erin', 'Rename it.'));
      await autoFix.run();
      expect(send).toHaveBeenCalledOnce();
      expect(typed()).toBe('');
      expect(reviews.autoFixDue().has('A')).toBe(result === 'refused');
      const next = reopen();
      const canStart = () => next.autopilot.canWake(store.getSession('B')!);
      expect(canStart()).toBe(result === 'refused');
      await next.turns.start('A', 20);
      expect(canStart()).toBe(true);
    },
  );

  async function feedbackDuringTurn(result: string) {
    const ctx = await projectFeedback();
    const { settings, store, sessions, add, autoFix, turns } = ctx;
    settings.reviews.sendWhen = 'now';
    store.updateSession('A', {
      state: 'working',
      agentSessionId: 'original',
      usesCodex: result !== 'Claude',
      hooksSeen: result !== 'refused',
    });
    await turns.start('A', 10);
    const send = vi.fn(async () => {
      if (result === 'uncertain') throw new Error('Inbox acknowledgement lost');
      return result !== 'refused' && result !== 'fallback';
    });
    sessions.setInbox('A', { open: async () => ({ send, close: () => {} }) });
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(send).toHaveBeenCalledOnce();
    expect(ctx.typed().includes('Rename it.')).toBe(result === 'fallback');
    return ctx;
  }

  it.each(['accepted', 'uncertain'])(
    'counts feedback queued during a Codex turn once across Stop and restart (%s)',
    async (result) => {
      const { autopilot, store, turns, set, reopen } = await feedbackDuringTurn(result);
      const other = store.getSession('B')!;
      expect(autopilot.canWake(other)).toBe(false);
      set(true, 2);
      expect(autopilot.canWake(other)).toBe(true);
      set(true);
      turns.noteCall('A', 'end_turn', { waiting_for: 'external', waiting_on: 'CI' });
      store.updateSession('A', { state: 'waiting', waitingSince: 20 });
      const next = reopen();
      expect(next.autopilot.canWake(other)).toBe(false);
      await next.turns.start('A', 30);
      store.updateSession('A', { state: 'idle' });
      expect(next.autopilot.canWake(other)).toBe(true);
    },
  );

  it.each(['interrupt', 'new conversation'])(
    'releases feedback queued during a Codex turn on %s',
    async (change) => {
      const { store, reopen } = await feedbackDuringTurn('accepted');
      store.updateSession('A', { state: 'idle' });
      const { autopilot, turns } = reopen();
      const other = store.getSession('B')!;
      expect(autopilot.canWake(other)).toBe(false);
      if (change === 'interrupt') turns.forget('A');
      else store.updateSession('A', { agentSessionId: 'replacement' });
      expect(autopilot.canWake(other)).toBe(true);
    },
  );

  it.each(['Claude', 'refused', 'fallback'])(
    'releases the slot at Stop when no next turn was queued (%s)',
    async (result) => {
      const { store, autopilot } = await feedbackDuringTurn(result);
      store.updateSession('A', { state: 'idle' });
      expect(autopilot.canWake(store.getSession('B')!)).toBe(true);
    },
  );

  it('counts feedback accepted during a pause when autopilot resumes', async () => {
    const { autoFix, set, sessions, add, store, autopilot, turns } = await projectFeedback();
    set(false);
    const send = vi.fn(async () => true);
    sessions.setInbox('A', { open: async () => ({ send, close: () => {} }) });
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(send).toHaveBeenCalledOnce();
    const canStart = () => autopilot.canWake(store.getSession('B')!);
    expect(canStart()).toBe(true);
    set(true);
    expect(canStart()).toBe(false);
    await turns.start('A', 20);
    expect(canStart()).toBe(true);
  });

  it('sends waiting feedback after the last Stop check releases the project slot', async () => {
    const { autoFix, pendingStops, sessions, add, store } = await projectFeedback();
    const send = vi.fn(async () => true);
    sessions.setInbox('A', { open: async () => ({ send, close: () => {} }) });
    pendingStops.add('B');
    await add(comment('IC_new', 'erin', 'Rename it.'));
    autoFix.start();
    const run = vi.spyOn(autoFix, 'run');
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    await run.mock.results[0]!.value;
    expect(send).not.toHaveBeenCalled();
    pendingStops.delete('B');
    autoFix.wake();
    await vi.waitFor(() => expect(store.hostSends().get(KEY)).toContain('IC_new'));
    expect(send).toHaveBeenCalledOnce();
  });

  it('shares one slot between auto-fix parts and keeps it if the second part is refused', async () => {
    const { autoFix, store, addReviews, sessions, autopilot } = await projectFeedback();
    store.updateSession('A', { agent: 'codex', hooksSeen: false, usesCodex: true });
    const send = vi.fn(async () => false).mockResolvedValueOnce(true);
    sessions.setInbox('A', { open: async () => ({ send, close: () => {} }) });
    await addReviews({
      reviews: [review('R', 'copilot', 'Two findings.')],
      threads: ['first', 'second'].map((id) =>
        reviewThread(id, 'R', 'copilot', id + 'x'.repeat(5000)),
      ),
    });
    await autoFix.run();
    expect(send).toHaveBeenCalledTimes(2);
    expect(store.hostSends().get(KEY)).toContain('first_C');
    expect(store.hostSends().get(KEY)).not.toContain('second_C');
    expect(autopilot.canWake(store.getSession('B')!)).toBe(false);
  });

  it.each([false, true])(
    'checks the project slot on explicit Gemini auto-fix Retry (restart %s)',
    async (restart) => {
      const { autoFix, store, add, sessions, autopilot, open } = await projectFeedback();
      const transcriptPath = join(mkdtempSync(join(tmpdir(), 'feedback-')), 'transcript.jsonl');
      writeFileSync(transcriptPath, '');
      store.updateSession('A', { agent: 'gemini', agentSessionId: 'original' });
      const send = vi.fn(async () => true).mockResolvedValueOnce(false);
      const connect = (service: SessionService) => {
        vi.spyOn(service.gemini, 'has').mockReturnValue(true);
        vi.spyOn(service.gemini, 'ownsSession').mockReturnValue(true);
        vi.spyOn(service, 'geminiDeliveryStatus').mockReturnValue({
          conversationId: 'original',
          transcriptPath,
          searchPath: '',
          agentState: 'idle',
          taskCount: 0,
          toolConfirmationPending: false,
        });
        vi.spyOn(service.gemini, 'deliver').mockImplementation(send);
        return service.geminiMessages;
      };
      let queue = connect(sessions);
      await add(comment('IC_new', 'erin', 'Rename it.'));
      const delivery = autoFix.run();
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      await queue.settle();
      const { id } = queue.pending('A')!;
      if (restart) {
        await queue.stop();
        queue = connect(open());
      }
      store.updateSession('B', { state: 'working' });
      queue.retry('A', id);
      await queue.settle();
      expect(send).toHaveBeenCalledOnce();
      expect(queue.pending('A')?.id).toBe(id);
      store.updateSession('B', { state: 'idle' });
      queue.retry('A', id);
      await queue.settle();
      await delivery;
      expect(send).toHaveBeenCalledTimes(2);
      expect(store.hostSends().get(KEY)).toContain('IC_new');
      expect(autopilot.canWake(store.getSession('B')!)).toBe(false);
    },
  );

  it('sends feedback to a hookless agent once it reopens', async () => {
    const { autoFix, settings, add, typed, store } = await setup();
    settings.reviews.autoFix = true;
    settings.reviews.sendWhen = 'now';
    await autoFix.run();
    store.updateSession('A', { agent: 'gemini', hooksSeen: false, needsReopen: true });
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(typed()).toBe('');
    store.updateSession('A', { needsReopen: false });
    await autoFix.run();
    await autoFix.run();
    expect(typed().match(/Rename it\./g)).toHaveLength(1);
  });

  it('holds feedback through authentication until Claude resumes the conversation', async () => {
    const { autoFix, settings, add, typed, store, notifier } = await setup();
    settings.reviews.autoFix = true;
    settings.reviews.sendWhen = 'now';
    await autoFix.run();
    store.updateSession('A', { hooksSeen: false, agentSessionId: 'original' });
    const adapter = new ClaudeAdapter({
      store,
      notifier,
      savedCopiesDir: '/nowhere',
      agentProcessRunning: () => true,
      agentShellPid: () => 123,
    });
    const hook = {
      agent: 'claude',
      sessionEnv: 'A',
      configDir: null,
      ancestors: [456, 123],
      ancestorNames: ['claude', 'bash'],
      at: Date.now(),
    };
    await add(comment('IC_new', 'erin', 'Rename it.'));
    adapter.handle({
      ...hook,
      event: 'Notification',
      payload: { session_id: 'original', notification_type: 'auth_success' },
    });
    await autoFix.run();
    expect(typed()).toBe('');
    adapter.handle({
      ...hook,
      event: 'SessionStart',
      payload: { session_id: 'resumed', source: 'resume' },
    });
    await autoFix.run();
    await autoFix.run();
    expect(typed().match(/Rename it\./g)).toHaveLength(1);
  });

  it('delivers feedback once when a restarting agent checks in', async () => {
    const { autoFix, settings, add, typed, store } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    store.updateSession('A', { state: 'starting', agent: 'codex', agentSessionId: 'original' });
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(typed()).toBe('');
    store.updateSession('A', { state: 'idle', hooksSeen: false });
    await autoFix.run();
    expect(typed()).toBe('');
    store.updateSession('A', { hooksSeen: true });
    await autoFix.run();
    await autoFix.run();
    expect(typed().match(/Rename it\./g)).toHaveLength(1);
  });

  it('sends feedback to the queue of a resumed Codex that ran no hook yet', async () => {
    const { autoFix, settings, add, typed, store, sessions } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    store.updateSession('A', { state: 'waiting', agent: 'codex', hooksSeen: false });
    const send = vi.fn(async () => true);
    sessions.setInbox('A', { open: async () => ({ send, close: () => {} }) });
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledWith(expect.stringContaining('Rename it.'));
    expect(typed()).toBe('');
  });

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

  it('sends nothing to a review session, whose pull request is not its own work', async () => {
    const { autoFix, settings, add, typed, store } = await setup();
    store.insertReview(reviewRecord({ sessionId: 'A' }));
    settings.reviews.autoFix = true;
    await autoFix.run();
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(typed()).toBe('');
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

  it('sends to a session that waits on outside work, whose prompt waits for input', async () => {
    const { autoFix, settings, add, typed, store } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    store.updateSession('A', { state: 'waiting', attention: 'Review on #5', waitingSince: 1 });
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(typed()).toContain('Rename it.');
  });

  it('sends to a session that asked the owner a question, and reminds it of the question', async () => {
    const { autoFix, settings, add, typed, store } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    store.updateSession('A', {
      state: 'needs_you',
      attention: 'Merge it?',
      attentionKind: 'question',
    });
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(typed()).toContain('Rename it.');
    expect(typed()).toContain('still waits for an answer: "Merge it?"');
  });

  it('keeps an entry while a dialog of the agent takes the keys, also when it sends at once', async () => {
    const { autoFix, settings, add, typed, store } = await setup();
    settings.reviews.autoFix = true;
    settings.reviews.sendWhen = 'now';
    await autoFix.run();
    store.updateSession('A', {
      state: 'needs_you',
      attention: 'Which color?',
      attentionKind: null,
    });
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(typed()).toBe('');
  });

  it('does not show an entry as waiting for the owner while the agent still works', async () => {
    const { autoFix, settings, add, typed, store, waiting } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    store.updateSession('A', { state: 'working' });
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(typed()).toBe('');
    expect(waiting().map((entry) => entry.id)).not.toContain('IC_new');
  });

  it('does not ask the owner to look at an entry that it is about to send', async () => {
    const { autoFix, settings, addReviews, store, reviews } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    reviews.markRead(KEY, []);
    store.updateSession('A', { state: 'idle', attention: null });
    // The conflict waited at the turn-on, so only a kind that waits for the owner can ask.
    settings.reviews.waits.conflicts = false;
    await addReviews({ reviews: [review('R_bot', 'copilot', 'No open issues.')] });
    expect(store.getSession('A')).toMatchObject({ state: 'idle', attention: null });
    expect(store.activityOf(['A']).filter((entry) => entry.tone === 'attention')).toEqual([]);
  });

  it('keeps the wait reason when a review arrives before the session reopens', async () => {
    const { code, store, reviews } = await setup();
    code.answer = () => prRead({ reviewDecision: 'APPROVED' } as never);
    await reviews.poll(true);
    const wait = { state: 'waiting', attention: 'CI on #5', waitingSince: 1 } as const;
    store.updateSession('A', { ...wait, needsReopen: true });
    code.answer = () => prRead({ reviewDecision: 'CHANGES_REQUESTED' } as never);
    await reviews.poll(true);
    expect(store.getSession('A')).toMatchObject(wait);
  });

  it('asks the owner about requested changes only when auto-fix does not send the review', async () => {
    for (const comments of [true, false]) {
      const { autoFix, settings, code, store, reviews } = await setup();
      settings.reviews.autoFix = true;
      await autoFix.run();
      settings.reviews.waits = { threads: false, comments, conflicts: false };
      store.updateSession('A', { state: 'idle', attention: null });
      code.answer = () => prRead({ reviewDecision: 'APPROVED' } as never);
      await reviews.poll(true);
      code.answer = () => prRead({ reviewDecision: 'CHANGES_REQUESTED' } as never);
      await reviews.poll(true);
      expect(store.getSession('A')?.state).toBe(comments ? 'idle' : 'needs_you');
    }
  });

  it('leaves a thread that the session has no copy of waiting for the owner', async () => {
    const { autoFix, settings, code, reviews, waiting } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const read = prRead();
    code.answer = () => ({
      ...read,
      detail: {
        ...read.detail,
        threads: [...read.detail.threads, reviewThread('T_far', null, 'copilot', 'Check it.')],
      },
    });
    await reviews.poll(true);
    await autoFix.run();
    expect(waiting().map((entry) => entry.threadId)).toContain('T_far');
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

  it('drops a queued review thread resolved on the same head', async () => {
    const { autoFix, settings, addReviews, sessions, store } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const thread = reviewThread('T_new', null, 'erin', 'Rename it.');
    await addReviews({ threads: [thread] });
    const opening = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const send = vi.fn(async () => true);
    sessions.setInbox('A', {
      open: async () => {
        opening.resolve();
        await resume.promise;
        return { send, close: vi.fn() };
      },
    });
    const batch = autoFix.run();
    await opening.promise;
    await addReviews({ threads: [{ ...thread, resolved: true }] });
    resume.resolve();
    await batch;
    expect(send).not.toHaveBeenCalled();
    expect(store.hostSends(true).get(KEY) ?? new Set()).not.toContain('T_new_C');
  });

  it('drops a queued conflict after a clean poll and sends the next conflict once', async () => {
    const { autoFix, settings, code, reviews, sessions, store } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const refresh = async (clean: boolean) => {
      code.answer = () => (clean ? prRead({ mergeable: 'MERGEABLE' as 'CONFLICTING' }) : prRead());
      await reviews.poll(true);
    };
    await refresh(true);
    await refresh(false);
    const opening = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const send = vi.fn(async () => true);
    sessions.setInbox('A', {
      open: async () => {
        opening.resolve();
        await resume.promise;
        return { send, close: vi.fn() };
      },
    });
    const batch = autoFix.run();
    await opening.promise;
    await refresh(true);
    resume.resolve();
    await batch;
    expect(send).not.toHaveBeenCalled();
    expect(store.hostSends(true).get(KEY) ?? new Set()).not.toContain('conflict');
    await refresh(false);
    await autoFix.run();
    await autoFix.run();
    expect(send).toHaveBeenCalledOnce();
    expect(store.hostSends().get(KEY)).toContain('conflict');
  });

  it.each([false, true])(
    'excludes pending manual requests from auto-fix with fix=%s',
    async (fix) => {
      const { autoFix, settings, add, reviews, sessions, store, threads } = await setup();
      settings.reviews.autoFix = true;
      await autoFix.run();
      await add(
        comment('IC_manual', 'erin', 'Rename it.'),
        comment('IC_other', 'erin', 'Keep it.'),
      );
      const started = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const send = vi.fn(async (_text: string) => {
        started.resolve();
        await resume.promise;
        return true;
      });
      sessions.setInbox('A', { open: async () => ({ send, close: vi.fn() }) });
      const request = threads.ask({
        key: KEY,
        sessionId: 'A',
        entry: { kind: 'comment', id: 'IC_manual' },
        body: 'Why?',
        fix,
      });
      await started.promise;
      const due = reviews
        .autoFixDue()
        .get('A')?.[0]
        ?.entries.map((entry) => entry.id);
      const batch = autoFix.run();
      resume.resolve();
      await Promise.all([request, batch]);
      expect(due).toEqual(['IC_other']);
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[1]![0]).toContain('Keep it.');
      expect(send.mock.calls[1]![0]).not.toContain('Rename it.');
      expect(store.hostSends(true).get(KEY)).not.toContain('IC_manual');
    },
  );

  it('withholds Enter if a review thread becomes a private discussion', async () => {
    const { autoFix, settings, addReviews, terminals, store, typed } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    await addReviews({ threads: [reviewThread('T_new', null, 'erin', 'Rename it.')] });
    vi.spyOn(terminals, 'refreshForeground').mockImplementation(async () => {
      if (typed().includes('Rename it.')) store.openDiscussion(KEY, 'T_new', Date.now());
    });
    await autoFix.run();
    expectCleared(terminals.written);
    expect(store.hostSends(true).get(KEY) ?? new Set()).not.toContain('T_new_C');
    expect(store.getThread(store.findHostThread('A', 'T_new')!)?.fix).toBe(false);
  });

  it('sends a merge conflict that comes back while the agent has not answered the last one', async () => {
    const { autoFix, settings, code, reviews, store } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const clean = () => prRead({ mergeable: 'MERGEABLE' as 'CONFLICTING' });
    const sends = () =>
      store
        .getThread(store.findHostThread('A', `conflict:${KEY}`)!)!
        .messages.filter((m) => m.authorName === 'Auto-fix');
    for (let round = 1; round <= 2; round += 1) {
      code.answer = clean;
      await reviews.poll(true);
      code.answer = () => prRead();
      await reviews.poll(true);
      await autoFix.run();
      expect(sends()).toHaveLength(round);
    }
  });

  it('drops the Auto-fixed mark of a comment that its author edits after the fix', async () => {
    const { autoFix, settings, add, store, threads, reviews } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const ask = { ...comment('IC_ask', 'erin', 'Rename it.'), createdAt: Date.now() - 10_000 };
    await add(ask);
    await autoFix.run();
    await threads.agentReply('A', store.findHostThread('A', 'IC_ask')!, 'Renamed.', true);
    const autoFixed = () => reviews.gitView('A').items[0]!.autoFixed.map((fix) => fix.id);
    expect(autoFixed()).toContain('IC_ask');
    await add({ ...ask, body: 'Rename it to fetchWidgets.', editedAt: Date.now() - 5_000 });
    expect(autoFixed()).not.toContain('IC_ask');
  });

  it('keeps an edit unmarked when the agent answers the text before it', async () => {
    const { autoFix, settings, add, store, threads, reviews } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const ask = { ...comment('IC_ask', 'erin', 'Rename it.'), createdAt: Date.now() - 10_000 };
    await add(ask);
    await autoFix.run();
    await add({ ...ask, body: 'Rename it to fetchWidgets.', editedAt: Date.now() - 5_000 });
    await threads.agentReply('A', store.findHostThread('A', 'IC_ask')!, 'Renamed.', true);
    const item = reviews.gitView('A').items[0]!;
    expect(item.autoFixed.map((fix) => fix.id)).not.toContain('IC_ask');
    // The edit is new to the agent, so auto-fix still has it to send.
    expect(
      reviews
        .autoFixDue()
        .get('A')!
        .flatMap((item) => item.entries.map((entry) => entry.id)),
    ).toContain('IC_ask');
  });

  describe('a fix request about an entry that the session asked the owner about', () => {
    const asking = async () => {
      const context = await setup();
      context.settings.reviews.autoFix = true;
      await context.autoFix.run();
      await context.add({ ...comment('IC_ask', 'erin', 'Rename it.'), createdAt: Date.now() });
      await context.autoFix.run();
      const thread = context.store.findHostThread('A', 'IC_ask')!;
      context.threads.askOwner('A', thread, 'Rename it in the public API too?');
      const key = context.reviews.gitView('A').items[0]!.key;
      const fix = (body: string) =>
        context.threads.ask({
          key,
          sessionId: 'A',
          entry: { kind: 'comment', id: 'IC_ask' },
          body,
          fix: true,
        });
      return { ...context, key, fix };
    };

    it('clears the question on Go ahead and keeps the remaining conflict count current', async () => {
      const { fix, store, waiting } = await asking();
      await fix('Go ahead.');
      expect(waiting().map((entry) => entry.id)).toEqual(['conflict']);
      expect(store.getSession('A')?.attention).toBe('1 thing waits for you in the Git tab');
    });

    it('keeps a replacement question safe from stale cards and repeated agent calls', async () => {
      const { threads, store, reviews, waiting, key } = await asking();
      const { commentId, askedAt, question } = store.pendingQuestions('A')[0]!;
      threads.askOwner('A', commentId, question);
      expect(waiting().find((e) => e.question)?.askedAt).toBe(askedAt);
      threads.askOwner('A', commentId, 'Keep the old name?');
      expect(() => reviews.resolveDiscussion(key, 'IC_ask', askedAt)).toThrow('changed');
      expect(waiting().find((e) => e.question)?.question).toBe('Keep the old name?');
    });

    it.each(['Git', 'terminal'])(
      'protects a question re-asked in the same millisecond after resolution in %s',
      async (from) => {
        const { threads, store, reviews, key } = await asking();
        const { commentId, askedAt, question } = store.pendingQuestions('A')[0]!;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(askedAt);
        try {
          if (from === 'Git') reviews.resolveDiscussion(key, 'IC_ask', askedAt);
          else threads.resolveOwnerQuestion('A', commentId, askedAt);
          threads.askOwner('A', commentId, question);
          expect(() => reviews.resolveDiscussion(key, 'IC_ask', askedAt)).toThrow('changed');
          expect(() => threads.resolveOwnerQuestion('A', commentId, askedAt)).toThrow(
            'No matching',
          );
          expect(store.pendingQuestions('A')[0]!.askedAt).toBeGreaterThan(askedAt);
        } finally {
          clock.mockRestore();
        }
      },
    );

    it.each([true, false])(
      'rejects an answer to a question replaced before the daemon reads it (fix %s)',
      async (fix) => {
        const { threads, store, waiting, key } = await asking();
        const { commentId, askedAt } = store.pendingQuestions('A')[0]!;
        threads.askOwner('A', commentId, 'Delete the old API?');
        await expect(
          threads.ask({
            key,
            sessionId: 'A',
            entry: { kind: 'comment', id: 'IC_ask' },
            body: 'Go ahead.',
            fix,
            askedAt,
          }),
        ).rejects.toMatchObject({ code: 'outdated' });
        expect(waiting().find((e) => e.question)?.question).toBe('Delete the old API?');
        expect(store.getThread(commentId)?.fix).toBe(false);
      },
    );

    it('tells the session that it answers its question while the question waits', async () => {
      const { fix, typed } = await asking();
      await fix('Yes, go ahead as you propose.');
      await vi.waitFor(() => expect(typed()).toContain('This answers your question. Act on it'));
    });

    it('is a plain fix request once the owner closed the question without answering', async () => {
      const { fix, typed, reviews, key, waiting } = await asking();
      reviews.resolveDiscussion(key, 'IC_ask');
      expect(waiting().map((entry) => entry.id)).not.toContain('IC_ask');
      await fix('Rename it everywhere.');
      await vi.waitFor(() => expect(typed()).toContain('Rename it everywhere.'));
      expect(typed()).not.toContain('This answers your question');
    });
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

  it('sends a bot review with its threads as one block, each with its own reference', async () => {
    const { autoFix, settings, addReviews, typed, waiting } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    await addReviews({
      reviews: [review('R_bot', 'copilot', 'Two findings, one suppressed.')],
      threads: [
        reviewThread('T_a', 'R_bot', 'copilot', 'Check for null.'),
        reviewThread('T_b', 'R_bot', 'copilot', 'Name the constant.'),
      ],
    });
    await autoFix.run();
    const text = typed();
    const order = [
      'reply_to_comment',
      'Two findings, one suppressed.',
      'Its threads:',
      'Check for null.',
      'Name the constant.',
    ].map((part) => text.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(text).toContain('ask_owner');
    expect(text.match(/\[sessionhub comment/g)).toHaveLength(3);
    expect(waiting().map((entry) => entry.kind)).toEqual(['conflict']);
  });

  it('waits for the copies of the threads of a review, and then sends them in one message', async () => {
    const { autoFix, settings, addReviews, typed, store } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const runs: Array<Promise<void>> = [];
    const save = store.saveHostItem.bind(store);
    vi.spyOn(store, 'saveHostItem').mockImplementation((...args) => {
      save(...args);
      if (args[0] === KEY) runs.push(autoFix.run());
    });
    await addReviews({
      reviews: [review('R_bot', 'copilot', 'One finding.')],
      threads: [reviewThread('T_a', 'R_bot', 'copilot', 'Check for null.')],
    });
    await Promise.all(runs);
    expect(runs).toHaveLength(1);
    expect(typed()).toBe('');
    await autoFix.run();
    expect(typed()).toContain('One finding.');
    expect(typed()).toContain('Check for null.');
  });

  it('waits for every copy of the threads when two reads of one pull request overlap', async () => {
    const { autoFix, settings, addReviews, reviews, typed } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const copies: Array<() => void> = [];
    vi.spyOn(reviews as unknown as { mirror: () => Promise<void> }, 'mirror').mockImplementation(
      () => new Promise((resolve) => copies.push(resolve)),
    );
    const poll = addReviews({ reviews: [review('R_bot', 'copilot', 'One finding.')] });
    await vi.waitFor(() => expect(copies).toHaveLength(1));
    const reply = reviews.reply(KEY, { kind: 'item' }, 'Thanks.');
    await vi.waitFor(() => expect(copies).toHaveLength(2));
    copies[0]!();
    await poll;
    await autoFix.run();
    expect(typed()).toBe('');
    copies[1]!();
    await reply;
    await autoFix.run();
    expect(typed()).toContain('One finding.');
  });

  describe('feedback that waited while the agent worked', () => {
    const finding = reviewThread('T_a', null, 'copilot', 'Check for null.');

    /** The session A at the end of a turn, in which a read found `threads`. */
    async function afterTurn(threads = [finding]) {
      const all = await setup();
      all.settings.reviews.autoFix = true;
      await all.autoFix.run();
      all.store.updateSession('A', { state: 'working' });
      await all.addReviews({ threads });
      await all.autoFix.run();
      expect(all.typed()).toBe('');
      all.store.updateSession('A', { state: 'idle' });
      return all;
    }

    it('is not sent when it was resolved during the turn', async () => {
      const { autoFix, code, typed } = await afterTurn();
      const read = prRead();
      code.answer = () => ({
        ...read,
        detail: { ...read.detail, threads: [{ ...finding, resolved: true }] },
      });
      await autoFix.run();
      expect(typed()).not.toContain('Check for null.');
    });

    it('is not sent when the turn ended before the read of it was complete', async () => {
      const { autoFix, addReviews, code, settings, store, typed } = await setup();
      settings.reviews.autoFix = true;
      store.updateSession('A', { state: 'working' });
      await autoFix.run();
      const runs: Array<Promise<void>> = [];
      const save = store.saveHostItem.bind(store);
      vi.spyOn(store, 'saveHostItem').mockImplementationOnce((...args) => {
        save(...args);
        store.updateSession('A', { state: 'idle' });
        const read = prRead();
        const threads = [{ ...finding, resolved: true }];
        code.answer = () => ({ ...read, detail: { ...read.detail, threads } });
        runs.push(autoFix.run());
      });
      await addReviews({ threads: [finding] });
      await Promise.all(runs);
      expect(runs).toHaveLength(1);
      await autoFix.run();
      expect(typed()).not.toContain('Check for null.');
    });

    it('is not sent when the turn ended while auto-fix looked at the terminals', async () => {
      const { autoFix, addReviews, code, sessions, settings, store, typed } = await setup();
      settings.reviews.autoFix = true;
      await autoFix.run();
      store.updateSession('A', { state: 'working' });
      await addReviews({ threads: [finding] });
      vi.spyOn(sessions, 'refreshAgents').mockImplementationOnce(async () => {
        store.updateSession('A', { state: 'idle' });
        const read = prRead();
        const threads = [{ ...finding, resolved: true }];
        code.answer = () => ({ ...read, detail: { ...read.detail, threads } });
      });
      await autoFix.run();
      expect(typed()).not.toContain('Check for null.');
    });

    it('is not sent when an older read ends after the read that found it resolved', async () => {
      const { autoFix, code, reviews, typed } = await afterTurn();
      // Both reads start in the same millisecond.
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
      onTestFinished(() => clock.mockRestore());
      const before = prRead();
      const older = { ...before, detail: { ...before.detail, threads: [finding] } };
      const release = Promise.withResolvers<void>();
      vi.spyOn(code, 'fetchItems').mockImplementationOnce(async () => {
        await release.promise;
        return new Map([[KEY, older]]);
      });
      const reply = reviews.reply(KEY, { kind: 'item' }, 'Thanks.');
      await vi.waitFor(() => expect(code.fetchItems).toHaveBeenCalled());
      const read = prRead();
      const threads = [{ ...finding, resolved: true }];
      code.answer = () => ({ ...read, detail: { ...read.detail, threads } });
      await autoFix.run();
      release.resolve();
      await reply;
      await autoFix.run();
      expect(typed()).not.toContain('Check for null.');
    });

    it('is sent when it still waits', async () => {
      const { autoFix, typed } = await afterTurn();
      await autoFix.run();
      expect(typed()).toContain('Check for null.');
    });

    it('is sent from the last read when the code host does not answer', async () => {
      const { autoFix, code, typed } = await afterTurn();
      code.fail = new Error('gh: HTTP 502');
      await autoFix.run();
      expect(typed()).toContain('Check for null.');
    });

    it('causes one read, also when it can never be sent', async () => {
      const { autoFix, code, store, typed } = await afterTurn();
      store.db.exec("DELETE FROM threads WHERE json_extract(host_ref, '$.threadId') = 'T_a'");
      const before = code.reads.length;
      for (let run = 0; run < 3; run++) await autoFix.run();
      expect(typed()).not.toContain('Check for null.');
      expect(code.reads).toHaveLength(before + 1);
    });
  });

  it('never sends a bot review from before this release, which waited for no one then', async () => {
    const { autoFix, settings, addReviews, typed } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    await addReviews({
      reviews: [
        { ...review('R_old', 'copilot', 'An old finding.'), submittedAt: Date.now() - 60_000 },
      ],
    });
    await autoFix.run();
    expect(typed()).toBe('');
  });

  it('sends a comment again when its author edits it after auto-fix sent it', async () => {
    const { autoFix, settings, add, typed, threads, store } = await setup();
    settings.reviews.autoFix = true;
    settings.reviews.waitingBots = ['coverage-bot'];
    await autoFix.run();
    const report = {
      ...comment('IC_cov', 'coverage-bot', 'Coverage 80%.'),
      author: { login: 'coverage-bot', bot: true },
    };
    await add(report);
    await autoFix.run();
    expect(typed()).toContain('Coverage 80%.');
    await threads.agentReply('A', store.findHostThread('A', 'IC_cov')!, 'Noted.', true);
    await add({ ...report, body: 'Coverage 70%.', editedAt: Date.now() + 5000 });
    await autoFix.run();
    // A second message waits until the first one is typed.
    await vi.waitFor(() => expect(typed()).toContain('Coverage 70%.'));
  });

  it('sends a comment again when its author edited it after the read that auto-fix sent', async () => {
    const { autoFix, settings, add, typed, threads, store } = await setup();
    settings.reviews.autoFix = true;
    settings.reviews.waitingBots = ['coverage-bot'];
    await autoFix.run();
    const report = {
      ...comment('IC_cov', 'coverage-bot', 'Coverage 80%.'),
      author: { login: 'coverage-bot', bot: true },
      createdAt: Date.now() - 10_000,
    };
    await add(report);
    const editedAt = Date.now();
    await autoFix.run();
    await threads.agentReply('A', store.findHostThread('A', 'IC_cov')!, 'Noted.', true);
    await add({ ...report, body: 'Coverage 70%.', editedAt });
    await autoFix.run();
    await vi.waitFor(() => expect(typed()).toContain('Coverage 70%.'));
  });

  it('answers an edited comment with a quote of the text that the agent got', async () => {
    const { autoFix, settings, add, store, threads, code } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const ask = comment('IC_ask', 'erin', 'Rename it.');
    await add(ask);
    await autoFix.run();
    const threadId = store.findHostThread('A', 'IC_ask')!;
    await threads.agentReply('A', threadId, 'Which name?', true);
    await add({ ...ask, body: 'Rename it to fetchWidgets.', editedAt: Date.now() + 5000 });
    await autoFix.run();
    await threads.agentReply('A', threadId, 'Renamed.', true);
    expect(code.writes.at(-1)).toContain('> @erin: Rename it to fetchWidgets.');
  });

  it('keeps an edit waiting that came before the agent answered the earlier text', async () => {
    const { autoFix, settings, add, store, threads, reviews } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const ask = { ...comment('IC_ask', 'erin', 'Rename it.'), createdAt: Date.now() - 10_000 };
    await add(ask);
    await autoFix.run();
    await add({ ...ask, body: 'Rename it to fetchWidgets.', editedAt: Date.now() - 5_000 });
    const threadId = store.findHostThread('A', 'IC_ask')!;
    await threads.agentReply('A', threadId, 'Renamed.', true);
    expect(
      reviews
        .autoFixDue()
        .get('A')!
        .flatMap((item) => item.entries.map((entry) => entry.id)),
    ).toContain('IC_ask');
  });

  it('quotes the text that an answer replied to when the owner posts it again later', async () => {
    const { autoFix, settings, add, store, threads, code } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const ask = comment('IC_ask', 'erin', 'Rename it.');
    await add(ask);
    await autoFix.run();
    const threadId = store.findHostThread('A', 'IC_ask')!;
    const addComment = code.addComment.bind(code);
    code.addComment = async () => {
      throw new Error('offline');
    };
    await threads.agentReply('A', threadId, 'Renamed.', true);
    code.addComment = addComment;
    await add({ ...ask, body: 'Rename it to fetchWidgets.', editedAt: Date.now() + 5000 });
    await autoFix.run();
    const answer = store.getThread(threadId)!.messages.find((m) => m.body === 'Renamed.')!;
    await threads.postToHost(answer.id);
    expect(code.writes.at(-1)).toContain('> @erin: Rename it.\n');
  });

  it('sends a comment that waited at the turn-on once its author edits it', async () => {
    const { autoFix, settings, add, typed } = await setup();
    const old = comment('IC_old', 'erin', 'Rename it.');
    await add(old);
    settings.reviews.autoFix = true;
    await autoFix.run();
    expect(typed()).toBe('');
    await add({ ...old, body: 'Rename it to fetchWidgets.', editedAt: Date.now() + 5000 });
    await autoFix.run();
    expect(typed()).toContain('Rename it to fetchWidgets.');
  });

  it('splits a long review between its threads, so that no message grows past the limit', async () => {
    const { autoFix, settings, addReviews, typed } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const long = (n: number) => `Finding ${n}. ${'x'.repeat(3000)}`;
    await addReviews({
      reviews: [review('R_bot', 'copilot', 'Four findings.')],
      threads: [1, 2, 3, 4].map((n) => reviewThread(`T_${n}`, 'R_bot', 'copilot', long(n))),
    });
    await autoFix.run();
    await vi.waitFor(() => expect(typed()).toContain('Finding 4.'));
    const messages = typed().split('Auto-fix: ').slice(1);
    expect(messages.length).toBeGreaterThan(1);
    for (const message of messages) expect(message.length).toBeLessThan(8000 + 1000);
  });

  it('groups the threads of a review without text under the author of its first comment', async () => {
    const { autoFix, settings, addReviews, typed } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    await addReviews({
      threads: [
        reviewThread('T_a', 'R_empty', 'octocat', 'Check for null.'),
        reviewThread('T_b', 'R_empty', 'octocat', 'Name the constant.'),
      ],
    });
    await autoFix.run();
    expect(typed()).toContain('Review by octocat with 2 threads:');
    expect(typed().match(/\[sessionhub comment/g)).toHaveLength(2);
  });

  it('sends a thread alone when the owner already read its review', async () => {
    const { autoFix, settings, reviews, addReviews, typed } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    await addReviews({ reviews: [review('R_bot', 'copilot', 'One finding.')] });
    reviews.markRead(KEY, ['R_bot']);
    await addReviews({
      reviews: [review('R_bot', 'copilot', 'One finding.')],
      threads: [reviewThread('T_a', 'R_bot', 'copilot', 'Check for null.')],
    });
    await autoFix.run();
    expect(typed()).toContain('Check for null.');
    expect(typed()).not.toContain('One finding.');
    expect(typed()).not.toContain('Its threads:');
  });

  it('sends a review alone when the owner already read its threads', async () => {
    const { autoFix, settings, reviews, addReviews, typed } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    await addReviews({ threads: [reviewThread('T_a', 'R_bot', 'copilot', 'Check for null.')] });
    reviews.markRead(KEY, ['T_a_C']);
    await addReviews({
      reviews: [review('R_bot', 'copilot', 'One finding.')],
      threads: [reviewThread('T_a', 'R_bot', 'copilot', 'Check for null.')],
    });
    await autoFix.run();
    expect(typed()).toContain('One finding.');
    expect(typed()).not.toContain('Check for null.');
    expect(typed()).not.toContain('Its threads:');
  });

  it('does not send an entry to auto-fix while the owner discusses it', async () => {
    const { autoFix, settings, add, store, reviews, waiting } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    await add(comment('IC_chat', 'erin', 'Change the API?'));
    store.openDiscussion(KEY, 'IC_chat', Date.now());
    expect(reviews.autoFixDue().size).toBe(0);
    expect(waiting()).toContainEqual(expect.objectContaining({ id: 'IC_chat', discussion: true }));
  });

  it('keeps a closed conflict discussion read until another conflict appears', async () => {
    const { store, reviews, waiting, code } = await setup();
    store.openDiscussion(KEY, 'conflict', Date.now());
    reviews.resolveDiscussion(KEY, 'conflict');
    expect(waiting().map((entry) => entry.kind)).not.toContain('conflict');
    code.answer = () => prRead({ mergeable: 'MERGEABLE' as 'CONFLICTING' });
    await reviews.poll(true);
    code.answer = () => prRead();
    await reviews.poll(true);
    expect(waiting().map((entry) => entry.kind)).toContain('conflict');
  });

  it('lets the session hand an entry back with a question, which waits until the owner resolves it', async () => {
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
    expect(waiting()).toContainEqual(
      expect.objectContaining({
        id: 'IC_new',
        discussion: true,
        question: 'This touches the public API. Go ahead?',
      }),
    );
    reviews.resolveDiscussion(KEY, 'IC_new');
    expect(waiting().map((entry) => entry.id)).not.toContain('IC_new');
  });

  it('shows a session with an open question as needing the owner, and keeps its wait', async () => {
    const { autoFix, settings, add, threads, store, reviews } = await setup();
    settings.reviews.autoFix = true;
    reviews.markRead(KEY, ['IC_1', 'IC_2', 'T1']);
    await autoFix.run();
    await add(comment('IC_new', 'erin', 'Rename it everywhere?'));
    await autoFix.run();
    store.updateSession('A', { state: 'working' });
    threads.askOwner('A', store.findHostThread('A', 'IC_new')!, 'Go ahead?');
    const shown = () => reviews.asShown([store.getSession('A')!])[0]!;
    const asks = {
      state: 'needs_you',
      attention: 'The session asks you about review feedback in the Git tab',
      attentionKind: 'review',
      waitingSince: null,
    };
    expect(shown()).toMatchObject(asks);

    const wait = { state: 'waiting', attention: 'CI on #5', waitingSince: 1 } as const;
    store.updateSession('A', wait);
    await reviews.poll(true);
    expect(shown()).toMatchObject(asks);
    expect(store.getSession('A')).toMatchObject(wait);
  });

  it('shows a waiting session with unread feedback as needing the owner, but not a working one', async () => {
    const { store, reviews } = await setup({ read: false });
    store.updateSession('A', { state: 'waiting', attention: 'CI on #5', waitingSince: 1 });
    await reviews.poll(true);
    const shown = () => reviews.asShown([store.getSession('A')!])[0]!;
    const { length } = reviews.gitView('A').items[0]!.waiting;
    expect(shown()).toMatchObject({
      state: 'needs_you',
      attention: `${length} ${length === 1 ? 'thing waits' : 'things wait'} for you in the Git tab`,
    });
    store.updateSession('A', { state: 'working', attention: null });
    expect(shown().state).toBe('working');
  });

  it.each([
    { state: 'needs_you', attention: 'Wants to run rm', attentionKind: 'permission' },
    { state: 'needs_you', attention: 'Merge now?', attentionKind: 'question' },
    { state: 'ended' },
    { state: 'idle', needsReopen: true },
  ] as const)('shows a session as it is when its own state comes first: %o', async (patch) => {
    const { store, reviews } = await setup();
    store.updateSession('A', { attention: null, ...patch });
    const session = store.getSession('A')!;
    expect(reviews.asShown([session])).toEqual([session]);
  });

  it('tells the apps that the sessions changed when a question opens and when the owner reads it', async () => {
    const { autoFix, settings, add, threads, store, reviews, notifier } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    await add(comment('IC_new', 'erin', 'Rename it everywhere?'));
    await autoFix.run();
    store.updateSession('A', { state: 'working' });
    await new Promise((done) => setImmediate(done));
    const changed = vi.fn();
    notifier.on('changed', ({ topic }) => topic === 'sessions' && changed());
    threads.askOwner('A', store.findHostThread('A', 'IC_new')!, 'Go ahead?');
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    reviews.markRead(KEY, ['IC_new']);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
  });

  it('keeps the discussion open after the session reports a resolution', async () => {
    const { autoFix, settings, threads, store, reviews, code, waiting } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    // A pull request without a conflict, so that the question is all that waits.
    const clean = prRead({ mergeable: 'MERGEABLE' as 'CONFLICTING' });
    const ask = {
      ...comment('IC_new', 'erin', 'Rename it everywhere?'),
      createdAt: Date.now() - 10_000,
    };
    code.answer = () => ({
      ...clean,
      detail: { ...clean.detail, comments: [...clean.detail.comments, ask] },
    });
    await reviews.poll(true);
    await autoFix.run();
    const threadId = store.findHostThread('A', 'IC_new')!;
    threads.askOwner('A', threadId, 'This touches the public API. Go ahead?');
    expect(store.getSession('A')).toMatchObject({ attentionKind: 'review' });
    await threads.agentReply('A', threadId, 'The owner said yes in the terminal. Renamed.', true);
    expect(waiting()).toMatchObject([{ id: 'IC_new', discussion: true }]);
    reviews.resolveDiscussion(KEY, 'IC_new');
    expect(waiting()).toEqual([]);
    expect(store.getSession('A')!.attentionKind).not.toBe('review');
  });

  it('a reply alone cannot close a discussion on a review thread', async () => {
    const { autoFix, settings, addReviews, threads, store, reviews, waiting } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    await addReviews({ threads: [reviewThread('T_a', 'R_bot', 'copilot', 'Check for null.')] });
    await autoFix.run();
    reviews.markRead(KEY, ['IC_1', 'IC_2', 'T1']);
    const threadId = store.findHostThread('A', 'T_a')!;
    threads.askOwner('A', threadId, 'Is a follow-up fine?');
    expect(waiting()).toContainEqual(
      expect.objectContaining({ threadId: 'T_a', question: 'Is a follow-up fine?' }),
    );
    await threads.agentReply('A', threadId, 'Still looking.', false);
    expect(waiting().map((entry) => entry.threadId)).toContain('T_a');
    await threads.agentReply('A', threadId, 'The follow-up solved this.', true);
    expect(waiting()).toContainEqual(
      expect.objectContaining({ threadId: 'T_a', discussion: true }),
    );
    reviews.resolveDiscussion(KEY, 'T_a');
    expect(waiting().map((entry) => entry.threadId)).not.toContain('T_a');
  });

  describe('a review of the owner on their own pull request', () => {
    const own = (id: string, body: string): HostComment => comment(id, 'Owner', body);
    const ownReview = (id: string, body: string): HostReview => ({
      ...review(id, 'Owner', body),
      author: { login: 'Owner', bot: false },
    });
    const ownThread = (
      id: string,
      reviewId: string,
      comments: HostComment[],
    ): HostReviewThread => ({
      ...reviewThread(id, reviewId, 'Owner', ''),
      comments,
    });
    /** `texts` as lines of a message that is typed to the agent. */
    const lines = (...texts: string[]) => texts.join('\x1b\r');
    /** Auto-fix is on, and nothing waits on the pull request of the user `author`. */
    const reviewed = async (author = 'owner') => {
      const context = await setup({ author });
      context.settings.reviews.autoFix = true;
      await context.autoFix.run();
      const submit = async (added: Parameters<typeof context.addReviews>[0]) => {
        await context.addReviews(added);
        await context.autoFix.run();
      };
      return { ...context, submit };
    };

    it('reaches the session with its threads as one block that names the owner', async () => {
      const { submit, typed } = await reviewed();
      await submit({
        reviews: [ownReview('R_own', 'Two remarks.')],
        threads: [ownThread('T_own', 'R_own', [own('C_1', 'Rename this.')])],
      });
      expect(typed()).toContain(lines('GitHub review by Owner, the owner:', '> Two remarks.'));
      expect(typed()).toContain('Its threads:');
      expect(typed()).toContain(
        lines('GitHub review comment by Owner, the owner:', '> Rename this.'),
      );
    });

    it('reaches the session once', async () => {
      const { submit, typed } = await reviewed();
      const added = {
        reviews: [ownReview('R_own', 'One remark.')],
        threads: [ownThread('T_own', 'R_own', [own('C_1', 'Rename this.')])],
      };
      await submit(added);
      await submit(added);
      expect(typed().match(/One remark\./g)).toHaveLength(1);
      expect(typed().match(/Rename this\./g)).toHaveLength(1);
    });

    it('does not wait for the owner, also while auto-fix is off', async () => {
      const { submit, settings, waiting, typed } = await reviewed();
      settings.reviews.autoFix = false;
      await submit({
        reviews: [ownReview('R_own', 'One remark.')],
        threads: [ownThread('T_own', 'R_own', [own('C_1', 'Rename this.')])],
      });
      expect(waiting().map(({ id }) => id)).not.toEqual(
        expect.arrayContaining([expect.stringMatching(/^(R_own|C_1)$/)]),
      );
      expect(typed()).toBe('');
    });

    it('is not a draft, and reaches the session after the owner submits it', async () => {
      const { submit, typed } = await reviewed();
      const draft = own('C_1', 'Rename this.');
      await submit({ threads: [ownThread('T_own', 'R_own', [{ ...draft, pending: true }])] });
      expect(typed()).toBe('');
      await submit({ threads: [ownThread('T_own', 'R_own', [draft])] });
      expect(typed()).toContain('Rename this.');
    });

    it('reaches the session after the owner submits a draft from before the first read', async () => {
      const { reviews, autoFix, settings, addReviews, typed } = await setup({
        author: 'owner',
        read: false,
      });
      const draft = { ...own('C_1', 'Rename this.'), pending: true };
      await addReviews({ threads: [ownThread('T_own', 'R_own', [draft])] });
      settings.reviews.autoFix = true;
      await autoFix.run();
      expect(reviews.autoFixDue().size).toBe(0);
      await addReviews({ threads: [ownThread('T_own', 'R_own', [{ ...draft, pending: false }])] });
      await autoFix.run();
      expect(typed()).toContain('Rename this.');
    });

    it('sends the text of a draft review only after the owner submits it', async () => {
      const { reviews, autoFix, settings, addReviews, typed } = await setup({
        author: 'owner',
        read: false,
      });
      const submitted = ownReview('R_own', 'One remark.');
      const draft: HostReview = { ...submitted, state: 'pending', submittedAt: Date.now() };
      settings.reviews.autoFix = true;
      await addReviews({ reviews: [draft] });
      await autoFix.run();
      await addReviews({ reviews: [draft] });
      expect(reviews.autoFixDue().size).toBe(0);
      await addReviews({ reviews: [submitted] });
      await autoFix.run();
      expect(typed()).toContain('One remark.');
    });

    it('does not send back the answer of the session, and sends what the owner replies to it', async () => {
      const { submit, typed, threads, reviews, store, terminals, code } = await reviewed();
      const first = own('C_1', 'Rename this.');
      await submit({ threads: [ownThread('T_own', 'R_own', [first])] });
      const threadId = store.findHostThread('A', 'T_own')!;
      await threads.agentReply('A', threadId, 'Renamed it.', false);
      const body = code.writes.at(-1)!.replace('reply T_own: ', '');
      const answer = own('C_posted', body);
      terminals.written.length = 0;
      await submit({ threads: [ownThread('T_own', 'R_own', [first, answer])] });
      expect(reviews.autoFixDue().size).toBe(0);
      await submit({
        threads: [ownThread('T_own', 'R_own', [first, answer, own('C_2', 'Not that name.')])],
      });
      await vi.waitFor(() => expect(typed()).toContain('Not that name.'));
      expect(typed()).not.toContain('Renamed it.');
    });

    it.each(['[Claude Autofix]', '[Claude]', '[Retired Autofix]'])(
      'does not send back an answer with the label %s that no session here has a record of',
      async (label) => {
        const { submit, settings, typed } = await reviewed();
        settings.agents = {};
        const comments = [own('C_1', 'Rename this.'), own('C_2', `${label}\n\nRenamed it.`)];
        await submit({ threads: [ownThread('T_own', 'R_own', comments)] });
        expect(typed()).toBe('');
      },
    );

    it('sends a reply that the owner drafted before the session answered and submitted after', async () => {
      const { submit, typed } = await reviewed();
      const first = own('C_1', 'Rename this.');
      const at = first.createdAt;
      const reply = { ...own('C_2', 'Use the old name.'), createdAt: at + 1000 };
      const answer = {
        ...own('C_3', '[Claude Autofix]\n\nRenamed it.'),
        createdAt: at + 2000,
      };
      await submit({
        threads: [ownThread('T_own', 'R_own', [first, { ...reply, pending: true }, answer])],
      });
      expect(typed()).toBe('');
      await submit({
        threads: [
          ownThread('T_own', 'R_own', [first, { ...reply, publishedAt: at + 3000 }, answer]),
        ],
      });
      expect(typed()).toContain('Use the old name.');
      expect(typed()).not.toContain('Rename');
    });

    it('leaves out a reply from before the first read that the owner submitted after the answer', async () => {
      const { reviews, addReviews } = await setup({ author: 'owner', read: false });
      const first = own('C_1', 'Rename this.');
      const at = first.createdAt;
      const comments = [
        first,
        { ...own('C_2', 'Use the old name.'), createdAt: at + 1000, publishedAt: at + 3000 },
        { ...own('C_3', '[Claude Autofix]\n\nRenamed it.'), createdAt: at + 2000 },
      ];
      // The marks of a first read count from now, so the comments are older than that.
      vi.spyOn(Date, 'now').mockReturnValue(at + 60_000);
      onTestFinished(() => void vi.restoreAllMocks());
      await addReviews({ threads: [ownThread('T_own', 'R_own', comments)] });
      const due = reviews
        .autoFixDue()
        .get('A')!
        .flatMap(({ entries }) => entries);
      expect(due.map(({ id }) => id)).toEqual(['conflict']);
    });

    it('gives the session each comment of the owner since its last answer', async () => {
      const { submit, typed } = await reviewed();
      const comments = [own('C_1', 'Rename this.'), own('C_2', 'And add a test.')];
      await submit({ threads: [ownThread('T_own', 'R_own', comments)] });
      expect(typed()).toContain(lines('> Rename this.', '> ', '> And add a test.'));
    });

    it('leaves out a resolved thread and a kind that the owner switched off', async () => {
      const { submit, settings, typed } = await reviewed();
      settings.reviews.waits.comments = false;
      await submit({
        reviews: [ownReview('R_own', 'One remark.')],
        threads: [{ ...ownThread('T_own', 'R_own', [own('C_1', 'Rename this.')]), resolved: true }],
      });
      expect(typed()).toBe('');
    });

    it('leaves out a plain comment and a reply in the thread of another reviewer', async () => {
      const { submit, add, autoFix, typed } = await reviewed();
      const thread = reviewThread('T_bot', 'R_bot', 'erin', 'Add a metric?');
      await submit({
        threads: [{ ...thread, comments: [...thread.comments, own('C_1', 'No.')] }],
      });
      await add(own('IC_own', 'Looks good.'));
      await autoFix.run();
      expect(typed()).toBe('');
    });

    it('leaves out a review on the pull request of someone else', async () => {
      const { submit, typed } = await reviewed('alice');
      await submit({
        reviews: [ownReview('R_own', 'One remark.')],
        threads: [ownThread('T_own', 'R_own', [own('C_1', 'Rename this.')])],
      });
      expect(typed()).toBe('');
    });

    it('leaves out a review from before the update that sends the reviews of the owner', async () => {
      const { submit, store, typed } = await reviewed();
      store.setValue('ownReviewsFrom', String(Date.now() + 60_000));
      await submit({
        reviews: [ownReview('R_own', 'One remark.')],
        threads: [ownThread('T_own', 'R_own', [own('C_1', 'Rename this.')])],
      });
      expect(typed()).toBe('');
    });

    it('leaves out a comment from before the update in a thread that the owner wrote in again', async () => {
      const { submit, store, typed } = await reviewed();
      store.setValue('ownReviewsFrom', String(Date.now()));
      const old = { ...own('C_1', 'Rename this.'), createdAt: Date.now() - 60_000 };
      await submit({ threads: [ownThread('T_own', 'R_own', [old, own('C_2', 'Add a test.')])] });
      expect(typed()).toContain('Add a test.');
      expect(typed()).not.toContain('Rename this.');
    });

    it('sends what the owner submitted while they write a draft in the same thread', async () => {
      const { submit, sessions, store, reviews } = await reviewed();
      const send = vi.fn(async () => {
        throw new Error('lost acknowledgment');
      });
      sessions.setInbox('A', { open: async () => ({ send, close: vi.fn() }) });
      const draft = { ...own('C_2', 'Maybe drop it?'), pending: true };
      await submit({
        threads: [ownThread('T_own', 'R_own', [own('C_1', 'Rename this.'), draft])],
      });
      const sent = JSON.stringify(send.mock.calls);
      expect(sent).toContain('Rename this.');
      expect(sent).not.toContain('Maybe drop it?');
      const pending = store.pendingComment(store.findHostThread('A', 'T_own')!)!;
      expect(reviews.canRetryFeedback('A', [pending])).toBe(true);
    });

    it('leaves a draft out of the text when a submitted comment follows it', async () => {
      const { submit, typed } = await reviewed();
      const draft = { ...own('C_2', 'Maybe drop it?'), pending: true };
      const comments = [own('C_1', 'Rename this.'), draft, own('C_3', 'Add a test.')];
      await submit({ threads: [ownThread('T_own', 'R_own', comments)] });
      expect(typed()).toContain(lines('> Rename this.', '> ', '> Add a test.'));
      expect(typed()).not.toContain('Maybe drop it?');
    });

    it('sends the thread again after the owner edits an earlier comment of it', async () => {
      const { submit, typed, terminals } = await reviewed();
      const [first, last] = [own('C_1', 'Rename this.'), own('C_2', 'Add a test.')];
      await submit({ threads: [ownThread('T_own', 'R_own', [first, last])] });
      await vi.waitFor(() => expect(typed()).toMatch(/\r$/));
      terminals.written.length = 0;
      const edited = { ...first, body: 'Keep the name.', editedAt: first.createdAt + 100 };
      await submit({ threads: [ownThread('T_own', 'R_own', [edited, last])] });
      await vi.waitFor(() => expect(typed()).toContain('Keep the name.'));
    });

    it.each(['queued', 'uncertain'])(
      'does not deliver a thread with an earlier comment that the owner edited while it was %s',
      async (stage) => {
        const { submit, sessions, store, reviews } = await reviewed();
        const [first, last] = [own('C_1', 'Rename this.'), own('C_2', 'Add a test.')];
        const opened = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        const send = vi.fn(async () => {
          throw new Error('lost acknowledgment');
        });
        sessions.setInbox('A', {
          open: async () => {
            opened.resolve();
            await resume.promise;
            return { send, close: vi.fn() };
          },
        });
        const sending = submit({ threads: [ownThread('T_own', 'R_own', [first, last])] });
        await opened.promise;
        const id = store.findHostThread('A', 'T_own')!;
        if (stage === 'uncertain') {
          resume.resolve();
          await sending;
          expect(reviews.canRetryFeedback('A', [store.pendingComment(id)!])).toBe(true);
        }
        const old = store.pendingComment(id);
        const edited = { ...first, body: 'Keep the name.', editedAt: first.createdAt + 100 };
        const again = submit({ threads: [ownThread('T_own', 'R_own', [edited, last])] });
        if (stage === 'queued') {
          await vi.waitFor(() =>
            expect(reviews.autoFixDue().get('A')![0]!.entries[0]!.own!.text).toContain('Keep'),
          );
          resume.resolve();
          await Promise.all([sending, again]);
          expect(JSON.stringify(send.mock.calls)).not.toContain('Rename this.');
        } else {
          await again;
          expect(reviews.canRetryFeedback('A', [old!])).toBe(false);
        }
      },
    );

    it('sends the answer to a question of the session as that answer only', async () => {
      const { submit, typed, threads, store, terminals } = await reviewed();
      const first = own('C_1', 'Add a metric?');
      await submit({ threads: [ownThread('T_own', 'R_own', [first])] });
      threads.askOwner('A', store.findHostThread('A', 'T_own')!, 'A metric, or log only?');
      await vi.waitFor(() => expect(typed()).toMatch(/\r$/));
      terminals.written.length = 0;
      const answer = { ...own('C_2', 'Log only.'), createdAt: Date.now() + 2000 };
      await submit({ threads: [ownThread('T_own', 'R_own', [first, answer])] });
      await vi.waitFor(() => expect(typed()).toContain('Log only.'));
      expect(typed().match(/Log only\./g)).toHaveLength(1);
      expect(typed()).toContain('Your pending question: A metric, or log only?');
    });
  });

  describe('a reply of the owner on the code host to a question of the session', () => {
    /** A comment of the owner at the time `at`, by default in the second after now. */
    const own = (id: string, body: string, at = Date.now() + 1000): HostComment => ({
      ...comment(id, 'Owner', body),
      // The host gives times in whole seconds.
      createdAt: Math.floor(at / 1000) * 1000,
    });
    /** Session A asked about the thread T_a. `reply` reads that thread with `comments` added. */
    const asked = async () => {
      const context = await setup();
      context.settings.reviews.autoFix = true;
      context.reviews.markRead(KEY, ['IC_1', 'IC_2', 'T1', 'conflict']);
      await context.autoFix.run();
      const thread = reviewThread('T_a', 'R_bot', 'erin', 'Add a metric?');
      await context.addReviews({ threads: [thread] });
      await context.autoFix.run();
      const threadId = context.store.findHostThread('A', 'T_a')!;
      context.threads.askOwner('A', threadId, 'A metric, or log only?');
      // Messages are typed one after the other, so an answer waits for the Enter of this one.
      await vi.waitFor(() => expect(context.typed()).toMatch(/\r$/));
      context.terminals.written.length = 0;
      const reply = async (comments: HostComment[], resolved = false) => {
        await context.addReviews({
          threads: [{ ...thread, resolved, comments: [...thread.comments, ...comments] }],
        });
        await context.autoFix.run();
      };
      /** Resolves once the session got a message with `text`. */
      const got = (text: string) => vi.waitFor(() => expect(context.typed()).toContain(text));
      const waits = () => context.waiting().some((entry) => entry.threadId === 'T_a');
      return { ...context, threadId, reply, got, waits };
    };

    it.each(['queued', 'uncertain', 'private'])(
      'rejects an edited owner answer while %s',
      async (stage) => {
        const { reply, sessions, store, threadId, threads, reviews } = await asked();
        let id = threadId;
        if (stage === 'private') {
          const { messages } = await threads.reply(threadId, 'Explain the cost.');
          id = -messages.findLast((m) => m.privateReplyPending)!.id;
          threads.askOwner('A', id, 'Proceed?');
        }
        const first = own('C_old', 'Push it.');
        const last = own('C_new', 'Thanks.');
        const opened = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        const send = vi.fn(async () => {
          throw new Error('lost acknowledgment');
        });
        sessions.setInbox('A', {
          open: async () => {
            opened.resolve();
            await resume.promise;
            return { send, close: vi.fn() };
          },
        });
        const sending = reply([first, last]);
        await opened.promise;
        if (stage !== 'queued') {
          resume.resolve();
          await sending;
          expect(reviews.canRetryFeedback('A', [store.pendingComment(id)!])).toBe(true);
        }
        const old = store.pendingComment(id);
        await reply([{ ...first, body: 'Do not push.', editedAt: first.createdAt + 100 }, last]);
        resume.resolve();
        await sending;
        if (stage === 'queued') expect(send).not.toHaveBeenCalled();
        else expect(reviews.canRetryFeedback('A', [old!])).toBe(false);
        expect(store.openHostQuestion(KEY, 'T_a')).not.toBeNull();
      },
    );

    it.each(['before submission', 'during submission', 'during private submission'])(
      'preserves a replacement question when an answer waits %s',
      async (stage) => {
        const { reply, store, sessions, threadId, threads, reviews } = await asked();
        if (stage === 'during private submission') {
          const { messages } = await threads.reply(threadId, 'What would the metric cost?');
          threads.askOwner(
            'A',
            -messages.findLast((m) => m.privateReplyPending)!.id,
            'Is 1 ms fine?',
          );
        }
        const pause = Promise.withResolvers<void>();
        const waiting = Promise.withResolvers<void>();
        const block = async () => {
          waiting.resolve();
          await pause.promise;
        };
        const before = stage === 'before submission';
        const send = vi.fn(async () => {
          if (!before) await block();
          return true;
        });
        sessions.setInbox('A', {
          open: async () => {
            if (before) await block();
            return { send, close: vi.fn() };
          },
        });
        const now = Date.now();
        const delivery = reply([own('C_old', 'Log only.', now + 1000)]);
        await waiting.promise;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 5000);
        try {
          reviews.resolveDiscussion(KEY, 'T_a');
          threads.askOwner('A', threadId, 'What about sampling?');
        } finally {
          clock.mockRestore();
          pause.resolve();
        }
        await delivery;
        expect(send).toHaveBeenCalledTimes(before ? 0 : 1);
        expect(store.hostSends(true).get(KEY)?.has('C_old')).toBe(!before);
        expect(store.openHostQuestion(KEY, 'T_a')?.question).toBe('What about sampling?');
        expect(store.getThread(threadId)?.fix).toBe(false);
      },
    );

    it('withholds Enter if the question closes before the host reply cutoff', async () => {
      const { reply, store, terminals, reviews, typed } = await asked();
      const pause = Promise.withResolvers<void>();
      const waiting = Promise.withResolvers<void>();
      vi.spyOn(terminals, 'refreshForeground').mockImplementation(async () => {
        if (typed().includes('Log only.')) {
          waiting.resolve();
          await pause.promise;
        }
      });
      const delivery = reply([own('C_old', 'Log only.', Date.now() + 60_000)]);
      await waiting.promise;
      reviews.resolveDiscussion(KEY, 'T_a');
      pause.resolve();
      await delivery;
      expectCleared(terminals.written);
      expect(store.hostSends(true).get(KEY) ?? new Set()).not.toContain('C_old');
    });

    it('keeps a reviewer reply that arrived after the question shown on a card', async () => {
      const { reply, store, settings, reviews, waiting } = await asked();
      settings.reviews.autoFix = false;
      const { askedAt } = store.pendingQuestions('A')[0]!;
      await reply([{ ...comment('C_2', 'erin', 'Also check errors.'), createdAt: askedAt + 1 }]);
      reviews.resolveDiscussion(KEY, 'T_a', askedAt);
      expect(waiting()).toContainEqual(expect.objectContaining({ id: 'C_2' }));
    });

    it.each(['Git', 'terminal'])(
      'preserves a later reply in the same second when answering in %s',
      async (from) => {
        const { addReviews, threads, store, reviews, waiting } = await setup();
        const thread = reviewThread('T_a', null, 'erin', 'Add a metric?');
        const second = Math.floor(Date.now() / 1000) * 1000;
        const original = { ...thread.comments[0]!, createdAt: second };
        await addReviews({ threads: [{ ...thread, comments: [original] }] });
        const id = store.findHostThread('A', thread.id)!;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(second + 500);
        try {
          threads.askOwner('A', id, 'A metric, or log only?');
        } finally {
          clock.mockRestore();
        }
        const { askedAt } = store.pendingQuestions('A')[0]!;
        const later = { ...comment('C_2', 'erin', 'Also check errors.'), createdAt: second };
        await addReviews({ threads: [{ ...thread, comments: [original, later] }] });
        if (from === 'Git') reviews.resolveDiscussion(KEY, thread.id, askedAt);
        else threads.resolveOwnerQuestion('A', id, askedAt);
        expect(waiting().filter((entry) => entry.threadId === thread.id)).toEqual([
          expect.objectContaining({ id: later.id, at: second }),
        ]);
        const marks = store.hostItemMarks().get(KEY)!;
        expect(marks.has(later.id)).toBe(false);
        expect(marks.get(original.id)).toBe(askedAt);
      },
    );

    it('leaves a same-second reply unread if the original reply id is unknown', async () => {
      const { addReviews, store, reviews, waiting } = await setup();
      const thread = reviewThread('T_a', null, 'erin', 'Add a metric?');
      const second = Math.floor(Date.now() / 1000) * 1000;
      const at = second + 500;
      store.openDiscussion(KEY, thread.id, at);
      store.setHostQuestion(KEY, thread.id, 'Log only?', at);
      const later = { ...comment('C_2', 'erin', 'Also check errors.'), createdAt: second };
      await addReviews({ threads: [{ ...thread, comments: [later] }] });
      reviews.resolveDiscussion(KEY, thread.id, at);
      expect(waiting()).toContainEqual(expect.objectContaining({ id: later.id }));
    });

    it('reaches the session once as the answer, and the thread stops waiting', async () => {
      const { reply, got, waits, reviews, store, threadId } = await asked();
      expect(waits()).toBe(true);
      await reply([own('C_1', 'Log only.'), own('C_2', 'No metric for now.')]);
      await got('Log only.');
      await got('No metric for now.');
      await got('Your pending question: A metric, or log only?');
      await got('If the reply settles it, act on it');
      expect(waits()).toBe(false);
      expect(store.getThread(threadId)).toMatchObject({ fix: true });
      expect(store.getSession('A')?.state).toBe('idle');
      expect(reviews.autoFixDue().size).toBe(0);
    });

    it.each(['public', 'private'])('is reported once for a %s question', async (kind) => {
      const { reply, got, threads, threadId, ownerAnswered } = await asked();
      let id = threadId;
      if (kind === 'private') {
        const { messages } = await threads.reply(threadId, 'Explain the cost.');
        id = -messages.findLast((m) => m.privateReplyPending)!.id;
        threads.askOwner('A', id, 'Proceed?');
        // The first question was open when the owner wrote the private message.
        expect(ownerAnswered.mock.calls).toEqual([['A', id]]);
        ownerAnswered.mockClear();
      }
      expect(ownerAnswered).not.toHaveBeenCalled();
      await reply([own('C_1', 'Log only.')]);
      await got('Log only.');
      await vi.waitFor(() => expect(ownerAnswered.mock.calls).toEqual([['A', id]]));
      await threads.agentReply('A', id, 'Done.', true);
      expect(ownerAnswered).toHaveBeenCalledTimes(1);
    });

    it.each(['its pull request merged', 'the owner dropped it'])(
      'is not reported without an answer: %s',
      async (way) => {
        const { code, reviews, waits, ownerAnswered } = await asked();
        if (way === 'its pull request merged') {
          const read = prRead();
          code.answer = () => ({ ...read, detail: { ...read.detail, state: 'merged' } });
          await reviews.poll(true);
        } else reviews.resolveDiscussion(KEY, 'T_a');
        expect(waits()).toBe(false);
        expect(ownerAnswered).not.toHaveBeenCalled();
      },
    );

    it('reaches the session also when the owner resolved the thread', async () => {
      const { reply, got } = await asked();
      await reply([own('C_1', 'Log only.')], true);
      await got('Log only.');
    });

    it('reaches the session also when someone else wrote after it', async () => {
      const { reply, got, autoFix } = await asked();
      await reply([own('C_1', 'Log only.'), comment('C_2', 'erin', 'Fine by me.')]);
      await got('Log only.');
      await autoFix.run();
      await got('Fine by me.');
    });

    it('may settle the question that the session asked at the end of its turn', async () => {
      const { reply, got, typed, store } = await asked();
      store.updateSession('A', {
        state: 'needs_you',
        attention: 'Log only?',
        attentionKind: 'question',
      });
      await reply([own('C_1', 'Yes.')]);
      await got('can settle it');
      expect(typed()).not.toContain('This message is not the answer');
    });

    it('reaches the session also when the owner closed the question before the next read', async () => {
      const { reply, got, waits, reviews } = await asked();
      const answer = own('C_1', 'Log only.');
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
      reviews.resolveDiscussion(KEY, 'T_a');
      vi.restoreAllMocks();
      expect(waits()).toBe(false);
      await reply([answer]);
      await got('Log only.');
      expect(waits()).toBe(false);
    });

    function geminiFeedback({
      store,
      sessions,
      reviews,
      threads,
    }: Awaited<ReturnType<typeof setup>>) {
      const transcriptPath = join(mkdtempSync(join(tmpdir(), 'feedback-')), 'transcript.jsonl');
      writeFileSync(transcriptPath, '');
      const status = {
        conversationId: 'original',
        transcriptPath,
        searchPath: '/bin',
        agentState: 'idle',
        taskCount: 0,
        toolConfirmationPending: false,
      };
      vi.spyOn(sessions, 'geminiDeliveryStatus').mockReturnValue(status);
      store.updateSession('A', { agentSessionId: status.conversationId });
      const send = vi.fn(async (_item: { text: string }) => true);
      const open = () =>
        new GeminiQueue(
          store,
          () => status,
          vi.fn(),
          process.env,
          send,
          (id, request) => threads.confirmComment(id, request),
          (sessionId, requests) => reviews.canRetryFeedback(sessionId, requests),
        );
      const queue = open();
      vi.spyOn(sessions.gemini, 'ownsSession').mockReturnValue(true);
      vi.spyOn(sessions, 'sendBatchToAgent').mockImplementation((id, texts, options) =>
        queue.enqueue(id, texts, options),
      );
      const accept = (text: string) => {
        writeFileSync(
          transcriptPath,
          JSON.stringify({
            type: 'USER_INPUT',
            source: 'USER_EXPLICIT',
            status: 'DONE',
            content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
          }) + '\n',
        );
      };
      return { transcriptPath, send, open, queue, accept };
    }

    it('keeps a manual Gemini fix available for retry after a reply to earlier work', async () => {
      const context = await asked();
      const { threads, store, threadId, code } = context;
      const { transcriptPath, send, queue } = geminiFeedback(context);
      send.mockResolvedValueOnce(false);
      const sending = threads.ask({
        key: KEY,
        sessionId: 'A',
        entry: { kind: 'thread', id: 'T_a' },
        body: 'Log only.',
        fix: true,
      });
      await vi.waitFor(() => expect(queue.pending('A')?.state).toBe('uncertain'));
      await threads.agentReply('A', threadId, 'Still checking.', false);
      expect(code.writes).toEqual([]);
      expect(store.openHostQuestion(KEY, 'T_a')).not.toBeNull();
      writeFileSync(transcriptPath, '{}\n');
      queue.retry('A', queue.pending('A')!.id);
      const delivered = await sending;
      expect(send).toHaveBeenCalledTimes(2);
      const conversation = delivered.messages.filter((m) => m.author !== 'host');
      expect(conversation.slice(-2).map((m) => m.body)).toEqual(['Still checking.', 'Log only.']);
      expect(store.openHostQuestion(KEY, 'T_a')).toBeNull();
    });

    it.each([
      { accepted: false, restarted: false },
      { accepted: false, restarted: true },
      { accepted: true, restarted: false },
      { accepted: true, restarted: true },
    ])(
      'confirms an owner answer on reply only when Gemini recorded it (accepted $accepted, restarted $restarted)',
      async ({ accepted, restarted }) => {
        const context = await asked();
        const { reply, store, threadId, threads, sessions, reviews, notifier, code } = context;
        const { send, queue, open, accept } = geminiFeedback(context);
        const sender = Promise.withResolvers<boolean>();
        send.mockReturnValueOnce(sender.promise);
        const answer = own('C_answer', 'Log only.');
        const sending = reply([answer]);
        await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
        const id = queue.pending('A')!.id;
        const text = send.mock.calls[0]![0].text;
        accept(accepted ? text : text.replace(id, 'previous-delivery'));
        if (restarted) {
          sender.resolve(false);
          await queue.stop();
          await sending;
        }
        const active = restarted ? open() : queue;
        const service = restarted
          ? new ThreadService({ store, sessions, reviews, notifier })
          : threads;
        await service.agentReply('A', threadId, 'Following up.', false);
        if (accepted) {
          expect(code.writes.at(-1)).toContain('Following up.');
          expect(store.hostSends().get(KEY)).toContain(answer.id);
        } else {
          expect(code.writes).toEqual([]);
          expect(store.hostSends().get(KEY) ?? new Set()).not.toContain(answer.id);
          expect(store.hostSends(true).get(KEY)).toContain(answer.id);
          expect(store.openHostQuestion(KEY, 'T_a')).not.toBeNull();
        }
        if (!restarted) {
          sender.resolve(accepted);
          await active.settle();
        }
        if (accepted) active.wake('A');
        else active.retry('A', id);
        await active.settle();
        await sending;
        expect(send).toHaveBeenCalledTimes(accepted ? 1 : 2);
        expect(active.pending('A')).toBeUndefined();
        expect(store.hostSends().get(KEY)).toContain(answer.id);
        expect(store.openHostQuestion(KEY, 'T_a')).toBeNull();
        expect(
          store.getThread(threadId)?.messages.filter((m) => m.authorName === 'Auto-fix'),
        ).toHaveLength(2);
      },
    );

    it.each(['confirmed', 'retried', 'withdrawn', 'withdrawn live'] as const)(
      'reconciles an owner answer and newer feedback on one Gemini thread (%s)',
      async (outcome) => {
        const context = await asked();
        const { reply, store, reviews, threadId } = context;
        const answer = own('C_answer', 'Log only.');
        const later = {
          ...comment('C_later', 'erin', 'Add a test.'),
          createdAt: Date.now() + 6000,
        };
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
        reviews.resolveDiscussion(KEY, 'T_a');
        vi.restoreAllMocks();
        const { transcriptPath, send, open, queue, accept } = geminiFeedback(context);
        send.mockResolvedValueOnce(false);
        const sending = reply([answer, later]);
        await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
        const text = send.mock.calls[0]![0].text;
        expect(text).toContain(answer.body);
        expect(text).toContain(later.body);
        const live = outcome === 'withdrawn live';
        if (!live) await queue.stop();
        for (const { id } of [answer, later]) {
          expect(store.hostSends(true).get(KEY)).toContain(id);
          expect(store.hostSends().get(KEY)).not.toContain(id);
        }
        const active = live ? queue : open();
        const withdrawn = outcome === 'withdrawn' || live;
        if (outcome === 'confirmed') {
          accept(text);
          active.wake('A');
        } else {
          if (withdrawn) store.markHostItemRead(KEY, [later.id], later.createdAt + 1);
          writeFileSync(transcriptPath, '{}\n');
          active.retry('A', active.pending('A')!.id);
        }
        await active.settle();
        await sending;
        expect(send).toHaveBeenCalledTimes(outcome === 'retried' ? 2 : 1);
        expect(active.pending('A')).toBeUndefined();
        expect(store.pendingComment(threadId)).toBeNull();
        for (const { id } of [answer, later]) {
          if (!withdrawn) expect(store.hostSends().get(KEY)).toContain(id);
          else expect(store.hostSends(true).get(KEY)).not.toContain(id);
        }
      },
    );

    it('is not a comment from after the owner closed the question', async () => {
      const { reply, waits, reviews, store } = await asked();
      reviews.resolveDiscussion(KEY, 'T_a');
      await reply([own('C_1', 'Thanks.', Date.now() + 5000)]);
      expect(store.getThread(store.findHostThread('A', 'T_a')!)).toMatchObject({ fix: false });
      expect(reviews.autoFixDue().size).toBe(0);
      expect(waits()).toBe(false);
    });

    it('reaches the session also when it asked again before the reply was sent', async () => {
      const { reply, got, threads, threadId } = await asked();
      const answer = own('C_1', 'Log only.');
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
      threads.askOwner('A', threadId, 'Or both?');
      vi.restoreAllMocks();
      await reply([answer]);
      await got('Log only.');
      await got('Your pending question: Or both?');
    });

    it('goes to the session that asked, not to the one that owns the pull request', async () => {
      const { store, code, reviews } = await asked();
      store.insertSession(sessionRecord({ id: 'B', cwd: '/nowhere', state: 'idle' }));
      store.addArtifact('B', { kind: 'pr', title: '#5', url: PR });
      expect(reviews.gitView('A').items[0]!.ownerSessionId).toBe('B');
      const read = prRead();
      const thread = reviewThread('T_a', null, 'erin', 'Add a metric?');
      thread.comments.push(own('C_1', 'Log only.'));
      code.answer = () => ({ ...read, detail: { ...read.detail, threads: [thread] } });
      await reviews.poll(true);
      const due = reviews.autoFixDue();
      expect(due.get('A')).toMatchObject([{ entries: [{ id: 'C_1' }] }]);
      expect([...due.keys()]).toEqual(['A']);
    });

    it('is not a draft of a review that the owner did not submit', async () => {
      const { reply, waits, reviews, got } = await asked();
      const draft = own('C_1', 'Maybe drop it?');
      await reply([{ ...draft, pending: true }]);
      expect(reviews.autoFixDue().size).toBe(0);
      expect(waits()).toBe(true);
      await reply([draft]);
      await got('Maybe drop it?');
    });

    it('is not a message whose post reached the code host but failed here', async () => {
      const { reply, waits, reviews, code, store, threadId } = await asked();
      const question = store.getThread(threadId)!.messages.find((m) => m.author === 'agent')!;
      let body = '';
      code.reply = async (_thread, text) => {
        body = text;
        throw new Error('timeout');
      };
      await expect(reviews.postReply(question.id)).rejects.toThrow('timeout');
      await reply([own('C_1', body)]);
      expect(reviews.autoFixDue().size).toBe(0);
      expect(waits()).toBe(true);
    });

    it('is not a question whose post reached the code host before the daemon restarted', async () => {
      const { reply, waits, reviews, store, threadId } = await asked();
      const question = store.getThread(threadId)!.messages.find((m) => m.author === 'agent')!;
      await reply([own('C_1', `[Claude Autofix]\n\n${question.body}`)]);
      expect(reviews.autoFixDue().size).toBe(0);
      expect(waits()).toBe(true);
    });

    it.each(['before', 'after'])(
      'settles a private host question when the agent replies %s a lost acknowledgment',
      async (when) => {
        const { reply, threads, store, threadId, waiting, sessions, autoFix, notifier } =
          await asked();
        const { messages } = await threads.reply(threadId, 'What would the metric cost?');
        const id = -messages.findLast((m) => m.privateReplyPending)!.id;
        threads.askOwner('A', id, 'Is 1 ms fine?');
        const started = Promise.withResolvers<string>();
        const ack = Promise.withResolvers<boolean>();
        const send = vi.fn((text: string) => {
          started.resolve(text);
          return ack.promise;
        });
        sessions.setInbox('A', { open: async () => ({ send, close: vi.fn() }) });
        const delivery = reply([own('C_private', 'Yes, fine.')]);
        const text = await started.promise;
        await new Promise((done) => setImmediate(done));
        const changed = vi.fn();
        notifier.on('changed', ({ topic }) => topic === 'sessions' && changed());
        const answer = () => threads.agentReply('A', id, 'That works.', true);
        if (when === 'before') await answer();
        ack.reject(new Error('lost acknowledgment'));
        await delivery;
        expect(text).toContain(`[sessionhub comment ${id} `);
        if (when === 'after') {
          expect(store.openHostQuestion(KEY, 'T_a')?.question).toBe('Is 1 ms fine?');
          await answer();
        }
        expect(store.openHostQuestion(KEY, 'T_a')).toBeNull();
        expect(store.hasDiscussion(KEY, 'T_a')).toBe(false);
        expect(waiting().some((entry) => entry.threadId === 'T_a')).toBe(false);
        await new Promise((done) => setImmediate(done));
        expect(changed).toHaveBeenCalled();
        expect(store.getThread(threadId)?.fix).toBe(false);
        await autoFix.run();
        expect(send).toHaveBeenCalledOnce();
      },
    );

    it('stays private when the session asked in a private discussion', async () => {
      const { reply, got, typed, waits, threads, store, threadId } = await asked();
      const { messages } = await threads.reply(threadId, 'What would the metric cost?');
      const id = -messages.findLast((m) => m.privateReplyPending)!.id;
      threads.askOwner('A', id, 'Is 1 ms per call fine?');
      await reply([own('C_1', 'Yes, fine.')]);
      await got('Yes, fine.');
      const message = typed().slice(typed().indexOf('Auto-fix: '));
      expect(message).toContain(`[sessionhub comment ${id} `);
      expect(message).toContain('only the owner sees your answer');
      expect(message).toContain('as if the owner typed it in the terminal');
      expect(message).not.toContain('make the change');
      expect(store.getThread(threadId)).toMatchObject({ fix: false });
      expect(waits()).toBe(false);
      expect(store.discussionWaits().get(KEY)?.get('T_a')?.sessionId).toBe('A');
      await threads.agentReply('A', id, 'I will add the metric.', true);
      expect(store.hasDiscussion(KEY, 'T_a')).toBe(false);
    });

    it('is not a comment from between two closures of the same question', async () => {
      const { reply, reviews, threads, store, threadId } = await asked();
      reviews.resolveDiscussion(KEY, 'T_a');
      const now = Date.now();
      await threads.reply(threadId, 'One more thing?');
      vi.spyOn(Date, 'now').mockReturnValue(now + 60_000);
      reviews.resolveDiscussion(KEY, 'T_a');
      vi.restoreAllMocks();
      await reply([own('C_1', 'Thanks.', now + 30_000)]);
      expect(store.getThread(threadId)).toMatchObject({ fix: false });
    });

    it('keeps the discussion open while a private message in another session waits', async () => {
      const { reply, got, waits, store, threadId } = await asked();
      store.insertSession(sessionRecord({ id: 'B', cwd: '/nowhere', state: 'idle' }));
      const { host } = store.getThread(threadId)!;
      const copy = { root: '/r', path: 'src/export.ts', fromLine: 3, toLine: 3, host: host! };
      store.addMessage({
        threadId: store.createThread({ ...copy, sessionId: 'B' }),
        author: 'you',
        authorName: 'You',
        body: 'Does this block you?',
        privateReplyPending: true,
      });
      await reply([own('C_1', 'Log only.')]);
      await got('Log only.');
      expect(waits()).toBe(true);
    });

    it('is not a comment from earlier in the second of the question', async () => {
      const { reply, waits, reviews, store } = await asked();
      const { from } = store.answerableQuestions().get(KEY)!.get('T_a')!;
      await reply([own('C_1', 'Good catch.', from - 1)]);
      expect(reviews.autoFixDue().size).toBe(0);
      expect(waits()).toBe(true);
    });

    it('waits for the session that asked when that session is archived', async () => {
      const { reply, reviews, store, threadId } = await asked();
      store.insertSession(sessionRecord({ id: 'B', cwd: '/nowhere', state: 'idle' }));
      store.addArtifact('B', { kind: 'pr', title: '#5', url: PR });
      const { host } = store.getThread(threadId)!;
      const copy = { root: '/r', path: 'src/export.ts', fromLine: 3, toLine: 3, host: host! };
      store.createThread({ ...copy, sessionId: 'B' });
      store.updateSession('A', { state: 'archived' });
      await reply([own('C_1', 'Log only.')]);
      expect(reviews.autoFixDue().has('B')).toBe(false);
      const { waiting } = reviews.gitView('B').items[0]!;
      expect(waiting.find((entry) => entry.threadId === 'T_a')?.question).toBeDefined();
    });

    it('is not sent for a question from before sessionhub recorded who asked', async () => {
      const { reply, waits, reviews, store } = await asked();
      store.setHostQuestion(KEY, 'T_a', 'A metric, or log only?', Date.now());
      await reply([own('C_1', 'Log only.')]);
      expect(reviews.autoFixDue().size).toBe(0);
      expect(waits()).toBe(true);
    });

    it('is not a comment from before the question', async () => {
      const { reply, waits, reviews } = await asked();
      await reply([own('C_1', 'Good catch.', Date.now() - 60_000)]);
      expect(reviews.autoFixDue().size).toBe(0);
      expect(waits()).toBe(true);
    });

    it('is not a message that sessionhub posted for the session', async () => {
      const { reply, waits, reviews, store, threadId } = await asked();
      const question = store.getThread(threadId)!.messages.find((m) => m.author === 'agent')!;
      await reviews.postReply(question.id);
      await reply([own('C_posted', 'A metric, or log only?')]);
      expect(reviews.autoFixDue().size).toBe(0);
      expect(waits()).toBe(true);
    });

    it('keeps the discussion open while a private message waits for a reply', async () => {
      const { reply, got, waits, threads, threadId, store } = await asked();
      await threads.reply(threadId, 'What would the metric cost?');
      await reply([own('C_1', 'Log only.')]);
      await got('Log only.');
      expect(waits()).toBe(false);
      expect(store.hasDiscussion(KEY, 'T_a')).toBe(true);
    });

    it('is not sent when it was there before auto-fix was turned on', async () => {
      const { reply, waits, reviews, settings, autoFix } = await asked();
      settings.reviews.autoFix = false;
      await autoFix.run();
      await reply([own('C_1', 'Log only.')]);
      settings.reviews.autoFix = true;
      await autoFix.run();
      expect(reviews.autoFixDue().size).toBe(0);
      expect(waits()).toBe(true);
    });
  });

  it('keeps the discussion visible after the merge conflict disappears', async () => {
    const { threads, code, reviews, waiting } = await setup();
    const thread = await threads.ask({
      key: KEY,
      sessionId: 'A',
      entry: { kind: 'conflict', id: 'conflict' },
      body: '',
      fix: true,
    });
    threads.askOwner('A', thread.id, 'Keep both changes?');
    expect(waiting()).toContainEqual(expect.objectContaining({ question: 'Keep both changes?' }));
    await threads.agentReply('A', thread.id, 'Kept both.', true);
    code.answer = () => prRead({ mergeable: 'MERGEABLE' as 'CONFLICTING' });
    await reviews.poll(true);
    expect(waiting()).toContainEqual(
      expect.objectContaining({ kind: 'conflict', discussion: true }),
    );
    reviews.resolveDiscussion(KEY, 'conflict');
    expect(waiting().map((entry) => entry.kind)).not.toContain('conflict');
  });

  it('shows an edited comment as fixed after the owner sends it to fix again', async () => {
    const { add, threads, typed, waiting, reviews } = await setup();
    const ask = { ...comment('IC_ask', 'erin', 'Rename it.'), createdAt: Date.now() - 10_000 };
    await add(ask);
    const send = () =>
      threads.ask({
        key: KEY,
        sessionId: 'A',
        entry: { kind: 'comment', id: 'IC_ask' },
        body: '',
        fix: true,
      });
    const thread = await send();
    await threads.agentReply('A', thread.id, 'Renamed.', true);
    await add({ ...ask, body: 'Rename it to fetchWidgets.', editedAt: Date.now() - 5_000 });
    await send();
    await vi.waitFor(() => expect(typed()).toContain('Rename it to fetchWidgets.'));
    await threads.agentReply('A', thread.id, 'Renamed to fetchWidgets.', true);
    expect(reviews.gitView('A').items[0]!.autoFixed).toMatchObject([{ id: 'IC_ask' }]);
    expect(waiting().map((entry) => entry.id)).not.toContain('IC_ask');
  });

  it('clears a comment that its author edited back to the text that the agent answered', async () => {
    const { add, threads, waiting, reviews } = await setup();
    const ask = { ...comment('IC_ask', 'erin', 'Rename it.'), createdAt: Date.now() - 10_000 };
    await add(ask);
    const send = () =>
      threads.ask({
        key: KEY,
        sessionId: 'A',
        entry: { kind: 'comment', id: 'IC_ask' },
        body: 'Look again.',
        fix: true,
      });
    const thread = await send();
    await threads.agentReply('A', thread.id, 'Renamed.', true);
    await add({ ...ask, editedAt: Date.now() - 5_000 });
    await send();
    await threads.agentReply('A', thread.id, 'Still renamed.', true);
    expect(reviews.gitView('A').items[0]!.autoFixed).toMatchObject([{ id: 'IC_ask' }]);
    expect(waiting().map((entry) => entry.id)).not.toContain('IC_ask');
  });

  it('quotes the original fix request after a private question about a later edit', async () => {
    const { add, threads, code, store, typed } = await setup();
    const original = { ...comment('IC_ask', 'erin', 'Rename it.'), createdAt: Date.now() - 10_000 };
    await add(original);
    const entry = {
      key: KEY,
      sessionId: 'A',
      entry: { kind: 'comment' as const, id: original.id },
    };
    const thread = await threads.ask({ ...entry, body: '', fix: true });
    const editedAt = Date.now() - 5_000;
    await add({ ...original, body: 'Delete it.', editedAt });
    await threads.ask({ ...entry, body: 'Why delete it?', fix: false });
    await vi.waitFor(() => expect(typed()).toContain('Delete it.'));
    await threads.agentReply('A', thread.id, 'Renamed.', true);
    expect(code.writes.at(-1)).toContain('> @erin: Rename it.');
    expect(store.hostItemMarks().get(KEY)?.get(original.id) ?? 0).toBeLessThan(editedAt);
    const ref = Number([...typed().matchAll(/sessionhub comment (-?\d+)/g)].at(-1)![1]);
    await threads.agentReply('A', ref, 'The edit proposes removal.', true);
    expect(code.writes).toHaveLength(1);
    const explanation = store
      .getThread(thread.id)!
      .messages.find((m) => m.body === 'The edit proposes removal.')!;
    const post = vi.spyOn(code, 'addComment').mockResolvedValue('IC_explanation');
    await threads.postToHost(explanation.id);
    expect(post.mock.calls[0]![1]).toContain('> @erin: Delete it.');
  });

  it('sends an edit only after the agent answered the text that it got before', async () => {
    const { autoFix, settings, add, store, threads, typed } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const ask = { ...comment('IC_ask', 'erin', 'Rename it.'), createdAt: Date.now() - 10_000 };
    await add(ask);
    await autoFix.run();
    await add({ ...ask, body: 'Rename it to fetchWidgets.', editedAt: Date.now() - 5_000 });
    await autoFix.run();
    const threadId = store.findHostThread('A', 'IC_ask')!;
    const sends = () =>
      store.getThread(threadId)!.messages.filter((m) => m.authorName === 'Auto-fix');
    expect(sends()).toMatchObject([{ author: 'you', body: 'Auto-fix sent this to Claude.' }]);
    await threads.agentReply('A', threadId, 'Renamed.', true);
    await autoFix.run();
    expect(sends()).toHaveLength(2);
    await vi.waitFor(() => expect(typed()).toContain('Rename it to fetchWidgets.'));
  });

  it('delivers parent messages and feedback to Codex after a preliminary agy check', async () => {
    const { autoFix, settings, add, sessions, terminals, store, typed } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    store.updateSession('A', { agent: 'codex' });
    terminals.child = 'codex';
    vi.spyOn(terminals, 'foreground').mockReturnValue('codex');
    sessions['launches'].set('term-A', {
      command: 'agy login --status >/dev/null && exec codex',
      hasMessageRule: false,
    });
    await sessions.refreshAgents();
    const label = { from: 'session', purpose: 'parent message' } as const;
    expect(await sessions.deliverToAgent('A', 'Continue work.', { label })).toBe(true);
    expect(typed()).toContain('Continue work.');
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    await vi.waitFor(() => expect(typed()).toContain('Rename it.'));
    expect(store.hostSends().get(KEY)).toContain('IC_new');
  });

  it.each(['profile', 'foreground', 'wrapper'])(
    'keeps feedback pending when Antigravity is detected by the %s',
    async (source) => {
      const { autoFix, settings, add, sessions, terminals, store, typed, waiting } = await setup();
      if (source === 'wrapper') terminals.child = 'agy';
      settings.reviews.autoFix = true;
      await autoFix.run();
      store.updateSession('A', { agent: 'gemini' });
      const command = source === 'profile' ? 'agy --server' : 'custom';
      sessions['launches'].set('term-A', { command, hasMessageRule: false });
      const foreground = vi.spyOn(terminals, 'foreground');
      if (source === 'foreground') foreground.mockReturnValue('/opt/bin/agy');
      await add(comment('IC_new', 'erin', 'Rename it.'));
      await autoFix.run();
      expect(typed()).toBe('');
      expect(store.findHostThread('A', 'IC_new')).toBeNull();
      expect(store.hostSends().get(KEY) ?? new Set()).not.toContain('IC_new');
      expect(waiting().map((entry) => entry.id)).toContain('IC_new');
      if (source === 'profile')
        sessions['launches'].set('term-A', { command: 'custom', hasMessageRule: false });
      terminals.child = 'claude';
      foreground.mockRestore();
      await autoFix.run();
      await autoFix.run();
      await vi.waitFor(() => expect(typed().match(/Rename it\./g)).toHaveLength(1));
      expect(store.hostSends().get(KEY)).toContain('IC_new');
    },
  );

  it.each(['inbox', 'Enter'])('rechecks edited feedback before %s submission', async (route) => {
    const { autoFix, settings, add, sessions, terminals, reviews, store, typed } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const original = comment('IC_new', 'erin', 'Old request.');
    const other = comment('IC_other', 'erin', 'Unchanged request.');
    await add(original, other);
    const edited = { ...original, body: 'New request.', editedAt: original.createdAt + 5000 };
    const pause = Promise.withResolvers<void>();
    const waiting = Promise.withResolvers<void>();
    const send = vi.fn(async (_text: string) => true);
    const close = vi.fn();
    if (route === 'inbox') {
      sessions.setInbox('A', {
        open: async () => {
          waiting.resolve();
          await pause.promise;
          return { send, close };
        },
      });
    } else {
      vi.spyOn(terminals, 'refreshForeground').mockImplementation(async () => {
        if (typed().includes('Old request.')) {
          waiting.resolve();
          await pause.promise;
        }
      });
    }
    const first = autoFix.run();
    await waiting.promise;
    await add(edited, other);
    pause.resolve();
    await first;
    expect(send).not.toHaveBeenCalled();
    if (route === 'inbox') expect(close).toHaveBeenCalledOnce();
    else expectCleared(terminals.written);
    expect(terminals.written).not.toContain('\r');
    expect(store.hostSends(true).get(KEY) ?? new Set()).not.toContain(original.id);
    expect(reviews.autoFixDue().get('A')?.[0]?.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: original.id, at: edited.editedAt }),
        expect.objectContaining({ id: other.id }),
      ]),
    );
    await autoFix.run();
    await autoFix.run();
    const delivered =
      route === 'inbox'
        ? send.mock.calls.map(([text]) => text).join('')
        : typed().split('\x15').at(-1)!;
    expect(delivered).not.toContain(original.body);
    expect(delivered.match(/New request\./g)).toHaveLength(1);
    expect(delivered.match(/Unchanged request\./g)).toHaveLength(1);
    expect(store.hostSends().get(KEY)).toContain(original.id);
  });

  it('records feedback once when an inbox accepts it after another scan', async () => {
    const { autoFix, settings, add, sessions, store, typed } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const accepted = Promise.withResolvers<boolean>();
    const send = vi.fn(() => accepted.promise);
    sessions.setInbox('A', { open: async () => ({ send, close: () => {} }) });
    await add(comment('IC_new', 'erin', 'Rename it.'));
    const first = autoFix.run();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await autoFix.run();
    expect(store.hostSends().get(KEY) ?? new Set()).not.toContain('IC_new');
    accepted.resolve(true);
    await first;
    await autoFix.run();
    expect(send).toHaveBeenCalledOnce();
    expect(typed()).toBe('');
    expect(store.hostSends().get(KEY)).toContain('IC_new');
  });

  it.each(['inbox', 'Enter'])('does not retry after an uncertain %s submission', async (route) => {
    const { autoFix, settings, add, sessions, terminals, store, waiting, reviews } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    await add(comment('IC_new', 'erin', 'Rename it.'));
    const submit = vi.fn(() => {
      throw new Error('lost acknowledgment');
    });
    if (route === 'inbox') {
      sessions.setInbox('A', {
        open: async () => ({ send: async () => submit(), close: () => {} }),
      });
    } else {
      vi.spyOn(terminals, 'write').mockImplementation((_id, text) => {
        if (text === '\r') submit();
      });
    }
    await autoFix.run();
    await autoFix.run();
    expect(submit).toHaveBeenCalledOnce();
    expect(reviews.autoFixDue().has('A')).toBe(false);
    expect(waiting().map(({ id }) => id)).toContain('IC_new');
    expect(store.hostSends().get(KEY) ?? new Set()).not.toContain('IC_new');
    const thread = store.getThread(store.findHostThread('A', 'IC_new')!);
    expect(thread?.messages.some((m) => m.authorName === 'Auto-fix')).toBeFalsy();
  });

  it('releases a refused inbox attempt when the process check blocks typing', async () => {
    const { autoFix, settings, add, sessions, terminals, reviews, store, typed } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    sessions['launches'].set('term-A', { command: 'custom', hasMessageRule: false });
    terminals.child = 'agy';
    const send = vi.fn(async () => false);
    sessions.setInbox('A', { open: async () => ({ send, close: () => {} }) });
    await add(comment('IC_new', 'erin', 'Rename it.'));
    await autoFix.run();
    expect(send).toHaveBeenCalledOnce();
    expect(typed()).toBe('');
    expect(reviews.autoFixDue().get('A')?.[0]?.entries[0]?.id).toBe('IC_new');
    terminals.child = 'claude';
    await autoFix.run();
    expect(typed().match(/Rename it\./g)).toHaveLength(1);
    expect(store.hostSends().get(KEY)).toContain('IC_new');
  });

  it.each(['text', 'Enter'])(
    'keeps auto-fix pending if the live check refuses %s',
    async (step) => {
      const { autoFix, settings, add, sessions, terminals, store, typed, reviews } = await setup();
      settings.reviews.autoFix = true;
      await autoFix.run();
      sessions['launches'].set('term-A', { command: 'custom', hasMessageRule: false });
      await add(comment('IC_new', 'erin', 'Rename it.'));
      let reads = 0;
      vi.spyOn(terminals, 'processName').mockImplementation(() => {
        if (++reads === (step === 'text' ? 2 : 3)) terminals.child = 'agy';
        return terminals.child;
      });
      await autoFix.run();
      await vi.waitFor(() => expect(terminals.child).toBe('agy'));
      if (step === 'text') expect(typed()).toBe('');
      expect(terminals.written).not.toContain('\r');
      expect(store.hostSends().get(KEY) ?? new Set()).not.toContain('IC_new');
      const thread = () => store.getThread(store.findHostThread('A', 'IC_new')!);
      expect(thread()?.fix).toBeFalsy();
      expect(thread()?.messages.some((m) => m.authorName === 'Auto-fix')).toBeFalsy();
      expect(reviews.autoFixDue().get('A')?.[0]?.entries[0]?.id).toBe('IC_new');
      terminals.child = 'claude';
      if (step === 'Enter') {
        await autoFix.run();
        expect(typed().match(/Rename it\./g)).toHaveLength(1);
        sessions.ownerTypes('term-A', '\x03');
      }
      await autoFix.run();
      await autoFix.run();
      expect(terminals.written.filter((text) => text === '\r')).toHaveLength(1);
      expect(thread()?.messages.filter((m) => m.authorName === 'Auto-fix')).toHaveLength(1);
      expect(store.hostSends().get(KEY)).toContain('IC_new');
    },
  );

  it('retries only the undelivered part of a split review', async () => {
    const { autoFix, settings, addReviews, sessions, terminals, store, typed } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    sessions['launches'].set('term-A', { command: 'custom', hasMessageRule: false });
    await addReviews({
      reviews: [review('R', 'copilot', 'Two findings.')],
      threads: ['first', 'second'].map((id) =>
        reviewThread(id, 'R', 'copilot', id + 'x'.repeat(5000)),
      ),
    });
    const write = terminals.write.bind(terminals);
    vi.spyOn(terminals, 'write').mockImplementation((id, text) => {
      write(id, text);
      if (text === '\r') terminals.child = 'agy';
    });
    await autoFix.run();
    await vi.waitFor(() => expect(terminals.child).toBe('agy'));
    expect(store.hostSends().get(KEY)).toContain('R');
    expect(store.hostSends().get(KEY)).toContain('first_C');
    expect(store.hostSends().get(KEY)).not.toContain('second_C');
    expect(typed()).not.toContain('secondxxx');
    terminals.child = 'claude';
    await autoFix.run();
    expect(typed().match(/firstxxx/g)).toHaveLength(1);
    expect(typed().match(/secondxxx/g)).toHaveLength(1);
    expect(store.hostSends().get(KEY)).toContain('second_C');
  });

  it('rolls back the auto-fix note and send record if the queue refuses the message', async () => {
    const { autoFix, settings, add, sessions, store, typed, reviews } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    await add(comment('IC_new', 'erin', 'Rename it.'));
    vi.spyOn(sessions, 'sendBatchToAgent').mockReturnValueOnce(null);
    await autoFix.run();
    expect(store.findHostThread('A', 'IC_new')).toBeNull();
    expect(store.hostSends().get(KEY) ?? new Set()).not.toContain('IC_new');
    expect(reviews.autoFixDue().get('A')?.[0]?.entries[0]?.id).toBe('IC_new');
    await autoFix.run();
    await autoFix.run();
    expect(typed().match(/Rename it\./g)).toHaveLength(1);
  });

  it('records nothing as sent while the owner writes a draft', async () => {
    const { autoFix, settings, add, store, sessions, typed } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    sessions.ownerTypes('term-A', 'half a thought');
    await add({ ...comment('IC_ask', 'erin', 'Rename it.'), createdAt: Date.now() - 10_000 });
    await autoFix.run();
    expect(store.findHostThread('A', 'IC_ask')).toBeNull();
    expect(store.hostSends().get(KEY) ?? new Set()).not.toContain('IC_ask');
    sessions.ownerTypes('term-A', '\r');
    await autoFix.run();
    await vi.waitFor(() => expect(typed()).toContain('Rename it.'));
  });

  it.each([false, true])(
    'keeps an uncertain manual delivery out of auto-fix until the owner closes the discussion (fix=%s)',
    async (fix) => {
      const { autoFix, settings, add, sessions, reviews, threads, store, typed } = await setup();
      settings.reviews.autoFix = true;
      await autoFix.run();
      await add(
        comment('IC_manual', 'erin', 'Rename it.'),
        comment('IC_other', 'erin', 'Keep it.'),
      );
      const send = vi.fn(async () => {
        throw new Error('lost acknowledgment');
      });
      sessions.setInbox('A', { open: async () => ({ send, close: vi.fn() }) });
      await expect(
        threads.ask({
          key: KEY,
          sessionId: 'A',
          entry: { kind: 'comment', id: 'IC_manual' },
          body: fix ? 'Fix it.' : 'Why?',
          fix,
        }),
      ).rejects.toThrow('Could not confirm delivery');
      const thread = store.getThread(store.findHostThread('A', 'IC_manual')!)!;
      expect(thread.fix).toBe(false);
      expect(thread.messages.some((m) => m.author === 'you')).toBe(!fix);
      sessions.setInbox('A', null);
      await autoFix.run();
      expect(typed()).toContain('Keep it.');
      expect(typed()).not.toContain('Rename it.');
      expect(store.hostSends(true).get(KEY)).not.toContain('IC_manual');
      expect(store.hasDiscussion(KEY, 'IC_manual')).toBe(true);
      expect(reviews.canAutoFixEntry(KEY, 'IC_manual')).toBe(false);
      reviews.resolveDiscussion(KEY, 'IC_manual');
      expect(reviews.canAutoFixEntry(KEY, 'IC_manual')).toBe(true);
    },
  );

  it('keeps a private delivery closed when the owner resolves it before acknowledgment', async () => {
    const { add, sessions, reviews, threads, store } = await setup();
    await add(comment('IC_manual', 'erin', 'Rename it.'));
    const started = Promise.withResolvers<void>();
    const ack = Promise.withResolvers<boolean>();
    sessions.setInbox('A', {
      open: async () => ({
        send: async () => {
          started.resolve();
          return ack.promise;
        },
        close: vi.fn(),
      }),
    });
    const request = threads.ask({
      key: KEY,
      sessionId: 'A',
      entry: { kind: 'comment', id: 'IC_manual' },
      body: 'Why?',
      fix: false,
    });
    await started.promise;
    const thread = store.getThread(store.findHostThread('A', 'IC_manual')!)!;
    await threads.agentReply(
      'A',
      -thread.messages.find((m) => m.privateReplyPending)!.id,
      'Private.',
      false,
    );
    const opened = store.hasDiscussion(KEY, 'IC_manual');
    reviews.resolveDiscussion(KEY, 'IC_manual');
    ack.resolve(true);
    await request;
    expect(opened).toBe(true);
    expect(store.hasDiscussion(KEY, 'IC_manual')).toBe(false);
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

it.each(['disabled', 'new head', 'busy', 'instructions', 'question', 'read', 'ignored', 'gone'])(
  'rechecks a queued auto-fix when %s',
  async (change) => {
    const { autoFix, settings, add, sessions, store, code, reviews } = await setup();
    settings.reviews.autoFix = true;
    settings.reviews.sendWhen = 'idle';
    await autoFix.run();
    vi.spyOn(sessions.gemini, 'ownsSession').mockReturnValue(true);
    const entry = comment('IC_new', 'erin', 'Old request.');
    await add(entry);
    const pause = Promise.withResolvers<void>();
    const waiting = Promise.withResolvers<void>();
    const send = vi.fn(async () => true);
    sessions.setInbox('A', {
      open: async () => {
        waiting.resolve();
        await pause.promise;
        return { send, close: vi.fn() };
      },
    });
    const first = autoFix.run();
    await waiting.promise;
    if (change === 'gone') {
      code.answer = () => 'missing';
      await reviews.poll(true);
    }
    if (change === 'read') reviews.markRead(KEY, [entry.id], entry.createdAt + 1);
    if (change === 'ignored') settings.reviews.waits.comments = false;
    if (change === 'disabled') settings.reviews.autoFix = false;
    if (change === 'instructions') settings.reviews.instructions = 'Do not push.';
    if (change === 'question')
      store.updateSession('A', {
        state: 'needs_you',
        attentionKind: 'question',
        attention: 'Which file?',
      });
    if (change === 'busy') store.updateSession('A', { state: 'working' });
    if (change === 'new head') {
      const read = prRead();
      code.answer = () => ({
        ...read,
        detail: { ...read.detail, headRefOid: 'new', comments: [...read.detail.comments, entry] },
      });
      await reviews.poll(true);
    }
    pause.resolve();
    await first;
    expect(send).not.toHaveBeenCalled();
    expect(store.hostSends(true).get(KEY) ?? new Set()).not.toContain(entry.id);
  },
);

it('drops a manual conflict fix that waited for a newer clean head', async () => {
  const { threads, sessions, code, reviews } = await setup();
  const opening = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const send = vi.fn(async () => true);
  sessions.setInbox('A', {
    open: async () => {
      opening.resolve();
      await resume.promise;
      return { send, close: vi.fn() };
    },
  });
  const request = threads.ask({
    key: KEY,
    sessionId: 'A',
    entry: { kind: 'conflict', id: 'conflict' },
    body: 'Fix this',
    fix: true,
  });
  await opening.promise;
  const clean = prRead({ mergeable: 'MERGEABLE' as 'CONFLICTING' });
  code.answer = () => ({ ...clean, detail: { ...clean.detail, headRefOid: 'new' } });
  await reviews.poll(true);
  resume.resolve();
  await expect(request).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

it('allows a retry only while the same auto-fix reservation is still current', async () => {
  const { autoFix, settings, add, sessions, store, reviews, code } = await setup();
  settings.reviews.autoFix = true;
  await autoFix.run();
  const entry = comment('IC_new', 'erin', 'Rename it.');
  await add(entry);
  sessions.setInbox('A', {
    open: async () => ({
      send: async () => {
        throw new Error('lost acknowledgment');
      },
      close: () => {},
    }),
  });
  await autoFix.run();
  const pending = store.pendingComment(store.findHostThread('A', 'IC_new')!)!;
  expect(reviews.canRetryFeedback('A', [pending])).toBe(true);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const earlier = code.answer;
  vi.spyOn(code, 'fetchItems').mockImplementationOnce(async ([ref]) => {
    started.resolve();
    await release.promise;
    return new Map([[KEY, earlier(ref!)]]);
  });
  const reply = reviews.reply(KEY, { kind: 'item' }, 'Thanks.');
  await started.promise;
  code.answer = () => 'missing';
  await reviews.poll(true);
  release.resolve();
  await reply;
  expect(reviews.canRetryFeedback('A', [pending])).toBe('wait');
  await add(entry);
  expect(reviews.canRetryFeedback('A', [pending])).toBe(true);
  const original = settings.reviews.instructions;
  settings.reviews.instructions = 'Do not push.';
  expect(reviews.canRetryFeedback('A', [pending])).toBe(false);
  settings.reviews.instructions = original;
  store.updateSession('A', {
    state: 'needs_you',
    attentionKind: 'question',
    attention: 'Which file?',
  });
  expect(reviews.canRetryFeedback('A', [pending])).toBe(false);
  store.updateSession('A', { state: 'idle', attentionKind: null, attention: null });
  settings.reviews.sendWhen = 'idle';
  store.updateSession('A', { state: 'working' });
  expect(reviews.canRetryFeedback('A', [pending])).toBe('wait');
  store.updateSession('A', { state: 'idle' });
  store.removeHostSend(KEY, 'IC_new');
  expect(reviews.canRetryFeedback('A', [pending])).toBe(false);
});

it('leaves oversized Gemini feedback for the owner and delivers smaller entries', async () => {
  const { autoFix, settings, sessions, add, typed, waiting, store } = await setup();
  settings.reviews.autoFix = true;
  await autoFix.run();
  vi.spyOn(sessions.gemini, 'ownsSession').mockReturnValue(true);
  await add(
    comment('IC_big', 'erin', 'x'.repeat(150_000)),
    comment('IC_small', 'erin', 'Rename it.'),
  );
  await autoFix.run();
  expect(typed().includes('x'.repeat(100))).toBe(false);
  expect(typed()).toContain('Rename it.');
  expect(waiting().map((e) => e.id)).toContain('IC_big');
  expect(store.hostSends().get(KEY)).not.toContain('IC_big');
  expect(store.hostSends().get(KEY)).toContain('IC_small');
});

it.each(['review', 'comment'] as const)(
  'keeps a same-time %s edit due when the earlier text is answered before or after the edit',
  async (kind) => {
    const { autoFix, settings, add, addReviews, store, threads, typed, reviews } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const id = 'feedback';
    const original = review(id, 'erin', 'First version.');
    const note = comment(id, 'erin', original.body);
    const read = (body: string) =>
      kind === 'review' ? addReviews({ reviews: [{ ...original, body }] }) : add({ ...note, body });
    await read(original.body);
    await autoFix.run();
    const threadId = store.findHostThread('A', id)!;
    await read('Second version.');
    await threads.agentReply('A', threadId, 'Answered the first version.', true);
    expect(reviews.gitView('A').items[0]!.autoFixed).toEqual([]);
    await autoFix.run();
    expect(typed()).toContain('Second version.');
    await threads.agentReply('A', threadId, 'Answered the second version.', true);
    expect(reviews.gitView('A').items[0]!.autoFixed.map((fix) => fix.id)).toContain(id);
    await read('Third version.');
    expect(reviews.gitView('A').items[0]!.autoFixed).toEqual([]);
    await autoFix.run();
    expect(typed()).toContain('Third version.');
    await read('Third version.');
    await autoFix.run();
    expect(typed().match(/Third version\./g)).toHaveLength(1);
  },
);

it('delivers an edit to a previously sent inline comment once', async () => {
  const { autoFix, settings, addReviews, typed } = await setup();
  settings.reviews.autoFix = true;
  await autoFix.run();
  const thread = reviewThread('T_edit', null, 'erin', 'First version.');
  await addReviews({ threads: [thread] });
  await autoFix.run();
  expect(typed()).toContain('First version.');
  const original = thread.comments[0]!;
  const edited = { ...original, body: 'Second version.', editedAt: original.createdAt + 1000 };
  for (let poll = 0; poll < 2; poll++) {
    await addReviews({ threads: [{ ...thread, comments: [edited] }] });
    await autoFix.run();
  }
  expect(typed().match(/Second version\./g)).toHaveLength(1);
});

it('drops an edited review summary before submission on the same head', async () => {
  const { autoFix, settings, addReviews, sessions, store } = await setup();
  settings.reviews.autoFix = true;
  await autoFix.run();
  const original = review('R_edit', 'copilot', 'Old instructions.');
  await addReviews({ reviews: [original] });
  const opening = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const send = vi.fn(async () => true);
  sessions.setInbox('A', {
    open: async () => {
      opening.resolve();
      await resume.promise;
      return { send, close: vi.fn() };
    },
  });
  const batch = autoFix.run();
  await opening.promise;
  await addReviews({ reviews: [{ ...original, body: 'New instructions.' }] });
  resume.resolve();
  await batch;
  expect(send).not.toHaveBeenCalled();
  expect(store.hostSends(true).get(KEY) ?? new Set()).not.toContain('R_edit');
});

it('rejects a retry of an edited review summary with the same submission time', async () => {
  const { autoFix, settings, addReviews, sessions, store, reviews } = await setup();
  settings.reviews.autoFix = true;
  await autoFix.run();
  const original = review('R_edit', 'copilot', 'Old instructions.');
  await addReviews({ reviews: [original] });
  sessions.setInbox('A', {
    open: async () => ({
      send: async () => {
        throw new Error('lost acknowledgment');
      },
      close: () => {},
    }),
  });
  await autoFix.run();
  const pending = store.pendingComment(store.findHostThread('A', 'R_edit')!)!;
  expect(reviews.canRetryFeedback('A', [pending])).toBe(true);
  await addReviews({ reviews: [{ ...original, body: 'New instructions.' }] });
  expect(reviews.canRetryFeedback('A', [pending])).toBe(false);
  expect(
    reviews
      .autoFixDue()
      .get('A')?.[0]
      ?.entries.map((entry) => entry.id),
  ).toContain('R_edit');
});

it('waits for a fresh read of each Gemini feedback item after a restart', async () => {
  const { autoFix, settings, add, typed, sessions, reviews, store } = await setup();
  settings.reviews.autoFix = true;
  await autoFix.run();
  vi.spyOn(sessions.gemini, 'ownsSession').mockReturnValue(true);
  await add(comment('IC_new', 'erin', 'Old instructions.'));
  const read = vi.spyOn(reviews, 'hasReadItem').mockReturnValue(false);
  await autoFix.run();
  expect(typed()).toBe('');
  expect(store.hostSends(true).get(KEY) ?? new Set()).not.toContain('IC_new');
  read.mockRestore();
  await add(comment('IC_new', 'erin', 'Fresh instructions.'));
  await autoFix.run();
  expect(typed()).toContain('Fresh instructions.');
  expect(typed()).not.toContain('Old instructions.');
});

it.each(['comment', 'review', 'thread'] as const)(
  'rejects a manual fix for an edited %s on the same head',
  async (kind) => {
    const { threads, sessions, add, addReviews } = await setup();
    const id = 'host-entry';
    const original = comment(id, 'erin', 'Please change this.');
    const summary = review(id, 'erin', original.body);
    const thread = reviewThread(id, null, 'erin', original.body);
    const read = (body: string) => {
      if (kind === 'comment') return add({ ...original, body });
      if (kind === 'thread')
        return addReviews({
          threads: [{ ...thread, comments: [{ ...thread.comments[0]!, body }] }],
        });
      return addReviews({ reviews: [{ ...summary, body }] });
    };
    await read(original.body);
    const opening = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const send = vi.fn(async () => true);
    sessions.setInbox('A', {
      open: async () => {
        opening.resolve();
        await resume.promise;
        return { send, close: vi.fn() };
      },
    });
    const request = threads.ask({
      key: KEY,
      sessionId: 'A',
      entry: { kind, id },
      body: '',
      fix: true,
    });
    await opening.promise;
    await read('Withdrawn.');
    resume.resolve();
    await expect(request).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  },
);

it.each(['thread', 'comment'])(
  'rejects a retry of an edited %s with the same timestamp',
  async (kind) => {
    const { autoFix, settings, addReviews, add, sessions, store, reviews } = await setup();
    settings.reviews.autoFix = true;
    await autoFix.run();
    const thread = reviewThread('T_edit', null, 'erin', 'Please change this.');
    const original =
      kind === 'thread' ? thread.comments[0]! : comment('IC_edit', 'erin', 'Please change this.');
    const read = (body: string) =>
      kind === 'thread'
        ? addReviews({ threads: [{ ...thread, comments: [{ ...original, body }] }] })
        : add({ ...original, body });
    await read(original.body);
    sessions.setInbox('A', {
      open: async () => ({
        send: async () => {
          throw new Error('lost acknowledgment');
        },
        close: () => {},
      }),
    });
    await autoFix.run();
    const pending = store.pendingComment(
      store.findHostThread('A', kind === 'thread' ? thread.id : original.id)!,
    )!;
    expect(reviews.canRetryFeedback('A', [pending])).toBe(true);
    await read('Withdrawn.');
    expect(reviews.canRetryFeedback('A', [pending])).toBe(false);
  },
);

it.each(['comment', 'review'] as const)(
  'keeps a deleted %s visible for discussion but cancels its queued fix',
  async (kind) => {
    const { threads, sessions, add, addReviews, waiting, store } = await setup();
    const id = 'withdrawn';
    if (kind === 'comment') await add(comment(id, 'erin', 'Fix this.'));
    else await addReviews({ reviews: [review(id, 'erin', 'Fix this.')] });
    store.openDiscussion(KEY, id, Date.now());
    const opening = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const send = vi.fn(async () => true);
    sessions.setInbox('A', {
      open: async () => {
        opening.resolve();
        await resume.promise;
        return { send, close: vi.fn() };
      },
    });
    const request = threads.ask({
      key: KEY,
      sessionId: 'A',
      entry: { kind, id },
      body: '',
      fix: true,
    });
    await opening.promise;
    await add();
    resume.resolve();
    await expect(request).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(waiting()).toContainEqual(expect.objectContaining({ id, discussion: true }));
  },
);

it('keeps the review heading with its only oversized Gemini thread', async () => {
  const { autoFix, settings, sessions, addReviews, typed, waiting } = await setup();
  settings.reviews.autoFix = true;
  await autoFix.run();
  vi.spyOn(sessions.gemini, 'ownsSession').mockReturnValue(true);
  await addReviews({ threads: [reviewThread('T_big', 'R_empty', 'octocat', '界'.repeat(36000))] });
  await autoFix.run();
  expect(typed()).toBe('');
  expect(waiting().map((entry) => entry.id)).toContain('T_big_C');
});

it.each([true, false])(
  'withholds queued manual feedback on a missing pull request (fix %s)',
  async (fix) => {
    const { threads, sessions, add, code, reviews } = await setup();
    const id = 'missing';
    await add(comment(id, 'erin', 'Fix this.'));
    const opening = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const send = vi.fn(async () => true);
    sessions.setInbox('A', {
      open: async () => {
        opening.resolve();
        await resume.promise;
        return { send, close: vi.fn() };
      },
    });
    const request = threads.ask({
      key: KEY,
      sessionId: 'A',
      entry: { kind: 'comment', id },
      body: 'Check this.',
      fix,
    });
    await opening.promise;
    code.answer = () => 'missing';
    await reviews.poll(true);
    resume.resolve();
    await expect(request).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  },
);

it.each([true, false])(
  'accepts a poll confirming an intentional reopen unless resolved again (closed %s)',
  async (resolved) => {
    const { threads, sessions, addReviews, code, store } = await setup();
    const thread = reviewThread('T_closed', null, 'erin', 'Fix this.');
    await addReviews({ threads: [{ ...thread, resolved: true }] });
    store.updateThread(store.findHostThread('A', thread.id)!, { resolved: true });
    const opening = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const send = vi.fn(async () => true);
    sessions.setInbox('A', {
      open: async () => {
        opening.resolve();
        await resume.promise;
        return { send, close: vi.fn() };
      },
    });
    const request = threads.ask({
      key: KEY,
      sessionId: 'A',
      entry: { kind: 'thread', id: thread.id },
      body: 'Fix again.',
      fix: true,
    });
    await opening.promise;
    expect(code.writes).toContain('unresolve T_closed');
    await addReviews({ threads: [thread] });
    if (resolved) await addReviews({ threads: [{ ...thread, resolved }] });
    resume.resolve();
    if (resolved) await expect(request).rejects.toThrow();
    else await request;
    expect(send).toHaveBeenCalledTimes(resolved ? 0 : 1);
  },
);
