import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { defaultConfig, type Config } from '@sessionhub/protocol';
import { FakeCodeHost, issueRead, prRead } from '../../test/fake-code-host.ts';
import { memoryStore, quietNotifier, reviewRecord, sessionRecord } from '../../test/helpers.ts';
import { TurnReports } from '../agents/turn-reports.ts';
import { HostRegistry } from '../hosts/registry.ts';
import { Autopilot } from '../projects/autopilot.ts';
import { ProjectService } from '../projects/project-service.ts';
import { SessionService } from '../sessions/session-service.ts';
import type { TerminalHost } from '../pty/terminal-host.ts';
import type { SessionRecord } from '../store/store.ts';
import { CiSender, ciDelivery } from './ci-sender.ts';
import { ReviewService } from './review-service.ts';

const url = (number: number) => `https://github.com/acme/widgets/pull/${number}`;
const key = (number: number) => `github:acme/widgets#${number}`;

/** A terminal host whose agent runs in each terminal of `alive`, and that records what is typed. */
class FakeTerminals extends EventEmitter {
  readonly alive = new Set<string>(['term-A']);
  readonly written: string[] = [];
  readonly killAll = vi.fn(async () => this.alive.clear());
  isAlive(id: string): boolean {
    return this.alive.has(id);
  }
  runsJob(id: string): boolean | null {
    return this.alive.has(id) ? true : null;
  }
  foregroundGroup(): number | null {
    return null;
  }
  async refreshForeground(): Promise<void> {}
  foreground(id: string): string | null {
    return this.alive.has(id) ? 'claude' : null;
  }
  write(_id: string, data: string): void {
    this.written.push(data);
  }
}

/** A check run of GitHub Actions with the job `job`, whose log id is the length of its name. It runs while `conclusion` is null. */
const run = (name: string, conclusion: 'SUCCESS' | 'FAILURE' | null, job = name) => ({
  __typename: 'CheckRun',
  name,
  status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
  conclusion,
  detailsUrl: `https://github.com/acme/widgets/actions/runs/1/job/${job}`,
  databaseId: name.length,
  checkSuite: { app: { slug: 'github-actions' } },
});

const failing = [run('lint', 'FAILURE'), run('test', 'SUCCESS')];
const passing = [run('lint', 'SUCCESS'), run('test', 'SUCCESS')];

/** A read of a pull request whose head is `oid`, with `checks` on that commit. */
const ciRead = (
  checks: Array<ReturnType<typeof run>>,
  oid = '3f2a9c1d0e',
  state: 'OPEN' | 'MERGED' | 'CLOSED' = 'OPEN',
) =>
  prRead({
    state,
    headRefOid: oid,
    commits: { nodes: [{ commit: { oid, statusCheckRollup: { contexts: { nodes: checks } } } }] },
  } as never);

/**
 * The session A in a folder of its own, whose agent runs, with the pull requests `numbers`.
 * The sender ran once before any result, so that its turn-on found nothing.
 */
async function setup(numbers = [5], patch: Partial<SessionRecord> = {}) {
  const store = memoryStore();
  const cwd = mkdtempSync(join(tmpdir(), 'sessionhub-ci-sender-'));
  store.insertSession(sessionRecord({ id: 'A', cwd, state: 'idle', hooksSeen: true, ...patch }));
  store.insertTerminal({ id: 'term-A', sessionId: 'A', kind: 'agent', title: '', cwd });
  for (const number of numbers)
    store.addArtifact('A', { kind: 'pr', title: `#${number}`, url: url(number) });
  const terminals = new FakeTerminals();
  const code = new FakeCodeHost();
  code.login = null;
  code.logs.set('4', 'error: lint\n');
  const notifier = quietNotifier();
  const settings: Config = defaultConfig();
  settings.hosts.github.enabled = true;
  const config = () => settings;
  const hosts = new HostRegistry([code]);
  const reopen = () => {
    const reviews = new ReviewService({ store, notifier, config, hosts });
    const sessions = new SessionService({
      store,
      host: terminals as unknown as TerminalHost,
      notifier,
      config,
      geminiNews: {
        current: (news) => reviews.currentNews(news),
        confirm: (news) => sender.confirmNews(news),
      },
    });
    const projects = new ProjectService({
      store,
      sessions,
      identity: { memberId: 'owner', deviceSeed: Buffer.alloc(32), devicePublicKey: '00' },
      notify: (topic) => notifier.changed(topic),
    });
    const turns = new TurnReports({
      store,
      roots: async () => [],
      covered: () => new Set(),
      linkedTests: () => new Set(),
    });
    const autopilot = new Autopilot({
      projects,
      sessions,
      store,
      notifier,
      turns,
      config,
      pendingStop: () => false,
    });
    const sender = new CiSender({ store, reviews, sessions, notifier, config, hosts, autopilot });
    return { reviews, sessions, sender, projects, turns, autopilot };
  };
  const { reviews, sessions, sender, projects, autopilot, turns } = reopen();
  await sender.run();
  /** Lets the host give `reads` by pull request number, and reads twice, so that the reads agree. */
  const settle = async (reads: Record<number, ReturnType<typeof ciRead>>) => {
    code.answer = (ref) => (ref.kind === 'pr' ? reads[ref.number]! : issueRead());
    await reviews.poll(true);
    await reviews.poll(true);
  };
  const typed = () => terminals.written.join('');
  const activity = () => store.activityOf(['A']).map((entry) => entry.text);
  return {
    store,
    notifier,
    cwd,
    terminals,
    code,
    settings,
    reviews,
    sessions,
    sender,
    projects,
    autopilot,
    turns,
    settle,
    reopen,
    typed,
    activity,
  };
}

describe('ciDelivery', () => {
  const session = (
    state: SessionRecord['state'],
    attentionKind: SessionRecord['attentionKind'] = null,
  ) => sessionRecord({ state, attentionKind, hooksSeen: true });

  it('sends an update to a session that takes input', () => {
    expect(ciDelivery(session('idle'), 'idle')).toBe('send');
    expect(ciDelivery(session('waiting'), 'idle')).toBe('send');
    expect(ciDelivery(session('needs_you', 'review'), 'idle')).toBe('send');
    expect(ciDelivery(session('needs_you', 'question'), 'idle')).toBe('send');
    expect(ciDelivery(session('working'), 'now')).toBe('send');
  });

  it('keeps an update for a session that works or shows a dialog', () => {
    expect(ciDelivery(session('working'), 'idle')).toBe('keep');
    expect(ciDelivery(session('needs_you', 'permission'), 'idle')).toBe('keep');
    expect(ciDelivery(session('needs_you', null), 'now')).toBe('keep');
  });

  it('drops updates for ended and archived sessions', () => {
    expect(ciDelivery(session('ended'), 'now')).toBe('drop');
    expect(ciDelivery(session('archived'), 'now')).toBe('drop');
  });
});

describe('CiSender', () => {
  const app = { sessionId: null, confirmed: [] };
  async function waitingProject(kind: string) {
    const ctx = await setup([5], {
      state: 'waiting',
      attention: 'CI',
      waitingSince: 7,
      agentSessionId: 'original',
    });
    const { projects, store, settle, reviews } = ctx;
    const { id: projectId } = projects.create({ name: 'Parser', fromSessionId: 'A' });
    projects.setAutopilot({ projectId, enabled: true, prompt: null, limit: 1 });
    await settle({ 5: ciRead(passing) });
    if (kind === 'news') await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    const due = () =>
      kind === 'news'
        ? reviews.pullRequestNews().some((news) => news.sessionId === 'A')
        : store.ciResult(key(5))?.status === 'due';
    expect(due()).toBe(true);
    onTestFinished(() => ctx.sender.stop());
    return { ...ctx, projectId, due };
  }

  it('lets the working agent take CI through a hook while the project is full', async () => {
    const { sender, store, typed, due } = await waitingProject('CI');
    store.updateSession('A', { state: 'working' });
    await sender.run();
    expect(typed()).toBe('');
    expect(sender.take('A')).toContain('All 2 checks passed.');
    expect(due()).toBe(false);
  });

  it('counts CI queued for the next turn of a working Codex without a hook', async () => {
    const { sender, settings, sessions, store, due, autopilot, turns } = await waitingProject('CI');
    settings.reviews.sendWhen = 'now';
    store.updateSession('A', { state: 'working', hooksSeen: false, usesCodex: true });
    const send = vi.fn(async () => true);
    sessions.setInbox('A', { open: async () => ({ send, close: () => {} }) });
    await sender.run();
    await vi.waitFor(() => expect(due()).toBe(false), 3000);
    expect(send).toHaveBeenCalledOnce();
    store.updateSession('A', { state: 'idle' });
    expect(autopilot.canWake(store.getSession('A')!)).toBe(false);
    await turns.start('A', 20);
    expect(autopilot.canWake(store.getSession('A')!)).toBe(true);
  });

  it('sends a kept result during a pause and counts the wake when autopilot resumes', async () => {
    const { sender, store, typed, due, projects, projectId, autopilot, turns } =
      await waitingProject('CI');
    store.insertSession(sessionRecord({ id: 'B', state: 'working' }));
    projects.request(projectId, { kind: 'joinSession', sessionId: 'B' }, app);
    await sender.run();
    expect(typed()).toBe('');
    projects.setAutopilot({ projectId, enabled: false, prompt: null, limit: 1 });
    await sender.run();
    await vi.waitFor(() => expect(due()).toBe(false), 3000);
    expect(typed()).toContain('All 2 checks passed.');
    store.updateSession('B', { state: 'idle' });
    projects.setAutopilot({ projectId, enabled: true, prompt: null, limit: 1 });
    expect(autopilot.canWake(store.getSession('B')!)).toBe(false);
    await turns.start('A', 20);
    expect(autopilot.canWake(store.getSession('B')!)).toBe(true);
  });

  it.each(['CI', 'news'])(
    'checks the project limit before typing %s and before Enter',
    async (kind) => {
      const { sender, projects, projectId, store, terminals, typed, due } =
        await waitingProject(kind);
      store.insertSession(sessionRecord({ id: 'B', state: 'working' }));
      projects.request(projectId, { kind: 'joinSession', sessionId: 'B' }, app);
      await sender.run();
      expect(typed()).toBe('');
      store.updateSession('B', { state: 'idle' });
      await sender.run();
      expect(typed()).toContain(kind === 'CI' ? 'CI results:' : 'was merged');
      store.updateSession('B', { state: 'starting' });
      await vi.waitFor(() => expect(terminals.written[1]).toContain('\x15'), 3000);
      expect(due()).toBe(true);
      sender.start();
      await tick();
      projects.setAutopilot({ projectId, enabled: true, prompt: null, limit: 2 });
      await vi.waitFor(() => expect(due()).toBe(false), 3000);
      expect(terminals.written.filter((text) => text === '\r')).toHaveLength(1);
    },
  );

  it.each([
    ['CI', 'accepted'],
    ['news', 'accepted'],
    ['CI', 'uncertain'],
    ['news', 'uncertain'],
    ['CI', 'refused'],
    ['news', 'refused'],
  ] as const)('counts a %s wake across restart when the queue is %s', async (kind, result) => {
    const { sender, sessions, projects, projectId, store, cwd, reopen, notifier, due } =
      await waitingProject(kind);
    store.updateSession('A', { agent: 'codex', hooksSeen: false, usesCodex: true });
    const send = vi.fn(async () => {
      if (result === 'uncertain') throw new Error('Inbox acknowledgement lost');
      return result === 'accepted';
    });
    sessions.setInbox('A', { open: async () => ({ send, close: () => {} }) });
    await sender.run();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await tick();
    expect(due()).toBe(result !== 'accepted');
    sender.stop();
    projects.request(projectId, { kind: 'addRepository', path: cwd, name: 'repo' }, app);
    projects.changePlan({
      projectId,
      changes: [{ kind: 'add', title: 'Docs', after: null, sessionId: null }],
    });
    const stepId = projects.get(projectId).steps[0]!.id;
    projects.changePlan({
      projectId,
      changes: [{ kind: 'declare', stepId, waitsFor: [], repository: null }],
    });
    const next = reopen();
    const start = vi.spyOn(next.sessions, 'create').mockRejectedValue(new Error('No terminal'));
    next.autopilot.start();
    onTestFinished(() => next.autopilot.stop());
    await tick();
    await tick();
    if (result !== 'refused') {
      expect(start).not.toHaveBeenCalled();
      if (result === 'uncertain') next.turns.forget('A');
      else if (kind === 'CI') await next.turns.start('A', 20);
      else store.updateSession('A', { waitingSince: 8 });
      notifier.changed('sessions');
    }
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0]![0].stepIds).toEqual([stepId]);
  });

  it('types a failure with the path of its saved log, and the instructions of the owner', async () => {
    const { store, cwd, sender, settle, typed, activity, settings } = await setup();
    settings.reviews.ciInstructions = 'Grep the log.';
    await settle({ 5: ciRead(failing) });
    await sender.run();
    // Each line is typed on its own, with a soft line break between.
    expect(typed()).toContain(
      '[sessionhub checks · acme/widgets #5 · 3f2a9c1] 1 of 2 checks failed:',
    );
    expect(typed()).toContain(
      '  lint  https://github.com/acme/widgets/actions/runs/1/job/lint  log: .sessionhub/ci-logs/acme/widgets/5-3f2a9c1/lint.log (12 B)',
    );
    expect(typed()).toMatch(/The owner's instructions:\W+Grep the log\.\W*$/);
    expect(
      readFileSync(join(cwd, '.sessionhub/ci-logs/acme/widgets/5-3f2a9c1/lint.log'), 'utf8'),
    ).toBe('error: lint\n');
    await vi.waitFor(() => expect(store.ciResult(key(5))?.status).toBe('sent'), 3000);
    expect(store.ciResult(key(5))?.told).toEqual({
      sessionId: 'A',
      checks: ['lint https://github.com/acme/widgets/actions/runs/1/job/lint'],
    });
    expect(activity()).toContain('Told the agent: 1 check failed on #5');
  });

  it('types nothing, and keeps the result due, when a permission prompt shows during the log download', async () => {
    const { store, code, sender, settle, typed } = await setup();
    await settle({ 5: ciRead(failing) });
    code.checkLog = async () => {
      store.updateSession('A', {
        state: 'needs_you',
        attention: 'Allow?',
        attentionKind: 'permission',
      });
      return 'error: lint\n';
    };
    await sender.run();
    expect(typed()).toBe('');
    expect(store.ciResult(key(5))?.status).toBe('due');
  });

  it('types nothing when a push replaces the result during the log download', async () => {
    const { code, sender, settle, typed } = await setup();
    await settle({ 5: ciRead(failing) });
    code.checkLog = async () => {
      await settle({ 5: ciRead(failing, 'beefcafe00') });
      return 'error: lint\n';
    };
    await sender.run();
    expect(typed()).not.toContain('3f2a9c1');
  });

  it('removes the logs that a download saved after the session was archived', async () => {
    const { store, cwd, code, sender, settle, typed } = await setup();
    await settle({ 5: ciRead(failing) });
    code.checkLog = async () => {
      store.updateSession('A', { state: 'archived' });
      return 'error: lint\n';
    };
    await sender.run();
    expect(typed()).toBe('');
    expect(existsSync(join(cwd, '.sessionhub/ci-logs/acme/widgets/5-3f2a9c1'))).toBe(false);
  });

  it.each(['idle', 'waiting'] as const)(
    'keeps CI for a reopened %s Codex session until its hooks connect',
    async (state) => {
      const { store, sender, settle, typed } = await setup([5], {
        state,
        agent: 'codex',
        agentSessionId: 'original',
        hooksSeen: false,
      });
      await settle({ 5: ciRead(state === 'waiting' ? passing : failing) });
      await sender.run();
      expect(typed()).toBe('');
      expect(store.ciResult(key(5))?.status).toBe('due');
      store.updateSession('A', { hooksSeen: true });
      await sender.run();
      await sender.run();
      expect(typed().match(/CI results:/g)).toHaveLength(1);
      await vi.waitFor(() => expect(store.ciResult(key(5))?.status).toBe('sent'), 3000);
    },
  );

  it('sends CI and a merge to the queue of a resumed Codex that ran no hook yet', async () => {
    const { store, sender, sessions, settle, typed } = await setup([5], {
      state: 'waiting',
      agent: 'codex',
      agentSessionId: 'original',
      hooksSeen: false,
    });
    const send = vi.fn(async (_text: string) => true);
    sessions.setInbox('A', { open: async () => ({ send, close: () => {} }) });
    await settle({ 5: ciRead(passing) });
    await sender.run();
    await vi.waitFor(() => expect(store.ciResult(key(5))?.status).toBe('sent'));
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[0]![0]).toContain('CI results:');
    expect(send.mock.calls[1]![0]).toContain('acme/widgets #5 was merged.');
    expect(typed()).toBe('');
  });

  it.each(['claude', 'codex'])(
    'holds a failure when %s has yet to report a conversation ID',
    async (agent) => {
      const { store, sender, settle, typed } = await setup([5], {
        agent,
        usesCodex: agent === 'codex',
        hooksSeen: false,
        agentSessionId: null,
      });
      await settle({ 5: ciRead(failing) });
      await sender.run();
      expect(store.ciResult(key(5))?.status).toBe('due');
      store.updateSession('A', { agentSessionId: 'fresh', hooksSeen: true });
      await sender.run();
      expect(typed()).toContain('CI results:');
    },
  );

  it('keeps a merge while Codex reconnects to a waiting session', async () => {
    const { store, sender, settle, typed } = await setup([5], {
      state: 'waiting',
      agent: 'codex',
      agentSessionId: 'original',
      hooksSeen: false,
    });
    await settle({ 5: ciRead(passing) });
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    expect(typed()).toBe('');
    store.updateSession('A', { hooksSeen: true });
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 was merged.');
  });

  it('forgets a merge when the owner stops the session during startup', async () => {
    const { store, sender, settle, typed } = await setup([5], {
      state: 'waiting',
      agent: 'codex',
      hooksSeen: false,
    });
    await settle({ 5: ciRead(passing) });
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    store.updateSession('A', { state: 'ended' });
    await sender.run();
    store.updateSession('A', { state: 'waiting', hooksSeen: true });
    await sender.run();
    expect(typed()).not.toContain('was merged');
  });

  it('drops a result for a session whose agent does not report its turns', async () => {
    const { store, sender, settle, typed } = await setup([5], {
      agent: 'gemini',
      hooksSeen: false,
    });
    await settle({ 5: ciRead(failing) });
    await sender.run();
    expect(typed()).toBe('');
    expect(store.ciResult(key(5))?.status).toBe('dropped');
  });

  it('drops a result for a review session, whose pull request is not its own work', async () => {
    const { store, sender, settle, typed } = await setup();
    store.insertReview(reviewRecord({ sessionId: 'A', number: 5 }));
    await settle({ 5: ciRead(failing) });
    await sender.run();
    expect(typed()).toBe('');
    expect(store.ciResult(key(5))?.status).toBe('dropped');
  });

  async function afterFailedChecks() {
    const { sender, settle, typed, store, code, reviews } = await setup();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const send = async () => {
      await sender.run();
      // Enter marks the result sent before the terminal accepts the next message.
      await vi.runAllTimersAsync();
      expect(store.ciResult(key(5))?.status).toBe('sent');
    };
    await settle({ 5: ciRead(failing) });
    await send();
    expect(typed()).toContain('1 of 2 checks failed');
    return { send, settle, typed, store, code, reviews, first: typed() };
  }

  it('sends each result once', async () => {
    const { send, settle, typed, first } = await afterFailedChecks();
    await settle({ 5: ciRead(failing) });
    await send();
    expect(typed()).toBe(first);
  });

  it('sends a rerun that ends the same way as the result before it', async () => {
    const { send, settle, typed, first } = await afterFailedChecks();
    await settle({ 5: ciRead([run('lint', null)]) });
    await settle({ 5: ciRead(failing) });
    await send();
    expect(typed().slice(first.length)).toContain('1 of 2 checks failed');
  });

  it('sends a rerun that started and ended the same way between two reads', async () => {
    const { store, send, typed, code, reviews, first } = await afterFailedChecks();
    const rerun = ciRead([run('lint', 'FAILURE', 'lint-2'), run('test', 'SUCCESS')]);
    code.answer = (ref) => (ref.kind === 'pr' ? rerun : issueRead());
    await reviews.poll(true);
    // One read alone can miss a check that registers late.
    expect(store.ciResult(key(5))).toBeNull();
    await reviews.poll(true);
    await send();
    expect(typed().slice(first.length)).toContain('1 of 2 checks failed');
  });

  it('reminds a session of the question that it asked the owner', async () => {
    const { store, sender, settle, typed } = await setup();
    store.updateSession('A', {
      state: 'needs_you',
      attention: 'Rerun it?',
      attentionKind: 'question',
    });
    await settle({ 5: ciRead(passing) });
    await sender.run();
    expect(typed()).toContain('All 2 checks passed.');
    expect(typed()).toContain('still waits for an answer: "Rerun it?"');
  });

  it('tells a session that waits when its pull request merges, once', async () => {
    const { store, sender, settle, typed, activity, reviews } = await setup();
    await settle({ 5: ciRead(passing) });
    await sender.run();
    store.updateSession('A', { state: 'waiting', attention: 'auto-merge of #5' });
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    await sender.run();
    await vi.waitFor(() => expect(activity()).toContain('Told the agent: #5 was merged'), 3000);
    expect(typed().match(/acme\/widgets #5 was merged\./g)).toHaveLength(1);
    expect(reviews.pullRequestNews()).toEqual([]);
  });

  it('tells a session to keep waiting for the merge of its other pull request', async () => {
    const { store, sender, settle, typed } = await setup([5, 6]);
    await settle({ 5: ciRead(passing), 6: ciRead(passing) });
    store.updateSession('A', { state: 'waiting', attention: 'your merge of #5 and #6' });
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED'), 6: ciRead(passing) });
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 was merged.');
    expect(typed()).toContain(
      'If you still wait for other work, such as the merge of another pull request, end the turn with end_turn, waiting_for "external", again.',
    );
  });

  it('says that a merge can settle the question that the owner still has to answer', async () => {
    const { store, sender, settle, typed } = await setup();
    await settle({ 5: ciRead(passing) });
    await sender.run();
    store.updateSession('A', {
      state: 'needs_you',
      attention: 'Have you merged #5?',
      attentionKind: 'question',
    });
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    await vi.waitFor(() => expect(typed()).toContain('was merged.'), 3000);
    const news = typed().slice(typed().indexOf('[sessionhub] acme/widgets #5'));
    expect(news).toContain('"Have you merged #5?" The news above can settle it');
    expect(news).not.toContain('This message is not the answer.');
  });

  it('keeps a merge until the working agent can take input', async () => {
    const { store, sender, settle, typed } = await setup();
    await settle({ 5: ciRead(passing) });
    store.updateSession('A', { state: 'working' });
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    expect(typed()).toBe('');
    store.updateSession('A', { state: 'waiting', attention: 'auto-merge of #5' });
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 was merged.');
  });

  it.each(['working', 'idle'] as const)(
    'keeps a question asked while a merge waits in a %s session',
    async (state) => {
      const { store, sessions, sender, settle, typed, settings } = await setup([5], { state });
      settings.reviews.sendWhen = 'now';
      await settle({ 5: ciRead(passing) });
      await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
      sessions.sendToAgent('A', 'Review feedback.', {
        label: { from: 'sessionhub', purpose: 'test' },
      });
      await sender.run();
      store.updateSession('A', {
        state: 'needs_you',
        attention: 'Ship it?',
        attentionKind: 'question',
      });
      await sender.run();
      await vi.waitFor(() => expect(typed()).toContain('was merged.'), 3000);
      expect(typed()).toContain('still waits for an answer: "Ship it?"');
      expect(typed().match(/was merged/g)).toHaveLength(1);
    },
  );

  it('tells a waiting session about a merge once its process groups can be read again', async () => {
    const { store, terminals, sender, settle, typed } = await setup();
    await settle({ 5: ciRead(passing) });
    store.updateSession('A', { state: 'waiting', attention: 'auto-merge of #5' });
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    terminals.runsJob = () => null;
    await sender.run();
    expect(typed()).toBe('');
    terminals.runsJob = () => true;
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 was merged.');
  });

  it('types no merge message into a prompt that opens while it waits behind other text', async () => {
    const { store, notifier, sessions, sender, settle, typed, activity } = await setup();
    await settle({ 5: ciRead(passing) });
    store.updateSession('A', { state: 'waiting', attention: 'auto-merge of #5' });
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    sessions.sendToAgent('A', 'Other text.', { label: { from: 'sessionhub', purpose: 'test' } });
    await sender.run();
    store.updateSession('A', {
      state: 'needs_you',
      attention: 'Allow?',
      attentionKind: 'permission',
    });
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(typed()).toBe('Other text.');
    store.updateSession('A', { state: 'waiting', attention: 'auto-merge of #5' });
    notifier.changed('sessions', 'A');
    await sender.run();
    await vi.waitFor(() => expect(activity()).toContain('Told the agent: #5 was merged'), 3000);
    await vi.waitFor(
      () => expect(typed()).toMatch(/^Other text\.\r[^]*#5 was merged[^]*\r$/),
      3000,
    );
    expect(typed().match(/was merged/g)).toHaveLength(1);
  });

  it('keeps a merge message due when it does not reach the agent', async () => {
    const { store, sessions, sender, settle, activity } = await setup();
    await settle({ 5: ciRead(passing) });
    store.updateSession('A', { state: 'waiting', attention: 'auto-merge of #5' });
    const deliver = vi.spyOn(sessions, 'deliverToAgent').mockResolvedValueOnce(false);
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(activity()).not.toContain('Told the agent: #5 was merged');
    await sender.run();
    await vi.waitFor(() => expect(activity()).toContain('Told the agent: #5 was merged'), 3000);
    await sender.run();
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  /** A read of an open pull request that `count` people approve. */
  const approvedRead = (
    count: number,
    decision: 'APPROVED' | 'REVIEW_REQUIRED' | 'CHANGES_REQUESTED' | null = null,
    id = 'PRR',
  ) =>
    prRead({
      reviewDecision: decision,
      latestOpinionatedReviews: {
        nodes: Array.from({ length: count }, (_, index) => ({
          id: `${id}_${index}`,
          state: 'APPROVED',
        })),
      },
    } as never);

  const wait = { state: 'waiting', attention: 'Review of #5' } as const;

  it.each(['CI', 'news'])('allows Retry for the same Gemini project %s wake', async (kind) => {
    const first = await waitingProject(kind);
    first.store.updateSession('A', { agent: 'gemini' });
    const path = join(first.cwd, 'original.jsonl');
    writeFileSync(path, '');
    const send = connectGemini(first.sessions, path).mockResolvedValueOnce(false);
    await first.sender.run();
    const queue = first.sessions.geminiMessages;
    await queue.settle();
    const [{ id }] = send.mock.calls[0]!;
    queue.retry('A', id);
    await queue.settle();
    expect(send.mock.calls.map(([delivery]) => delivery.id)).toEqual([id, id]);
    expect(first.due()).toBe(false);
  });

  it.each(['CI', 'news'])('recovers the Gemini receipt for a project %s wake', async (kind) => {
    const first = await waitingProject(kind);
    first.store.updateSession('A', { agent: 'gemini' });
    const path = join(first.cwd, 'original.jsonl');
    writeFileSync(path, '');
    const send = connectGemini(first.sessions, path).mockResolvedValueOnce(false);
    await first.sender.run();
    await first.sessions.geminiMessages.settle();
    const [{ id, text }] = send.mock.calls[0]!;
    first.sender.stop();
    await first.sessions.geminiMessages.stop();
    const next = first.reopen();
    onTestFinished(() => next.sender.stop());
    const resumed = connectGemini(next.sessions, path);
    await next.reviews.poll(true);
    await next.sender.run();
    const queue = next.sessions.geminiMessages;
    await queue.settle();
    expect(queue.pending('A')).toMatchObject({ id, state: 'uncertain', count: 1 });
    writeFileSync(
      path,
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        status: 'DONE',
        content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
      }) + '\n',
    );
    queue.wake('A');
    await queue.settle();
    expect(resumed).not.toHaveBeenCalled();
    expect(queue.pending('A')).toBeUndefined();
    expect(first.due()).toBe(false);
  });

  function connectGemini(sessions: SessionService, transcriptPath: string) {
    vi.spyOn(sessions.gemini, 'has').mockReturnValue(true);
    vi.spyOn(sessions, 'geminiDeliveryStatus').mockReturnValue({
      conversationId: 'original',
      transcriptPath,
      agentState: 'idle',
      taskCount: 0,
      toolConfirmationPending: false,
      searchPath: '',
    });
    return vi.spyOn(sessions.gemini, 'deliver').mockResolvedValue(true);
  }

  async function restartWithNews(
    read: ReturnType<typeof ciRead>,
    accepted: boolean,
    other = approvedRead(0),
    known = approvedRead(0),
    legacyLines?: string[],
  ) {
    const first = await setup([5, 6], { ...wait, agent: 'gemini', agentSessionId: 'original' });
    const transcriptPath = join(first.cwd, 'original.jsonl');
    writeFileSync(transcriptPath, '{}\n');
    const connect = (sessions: SessionService) => connectGemini(sessions, transcriptPath);
    const send = connect(first.sessions).mockResolvedValueOnce(false);
    await first.settle({ 5: known, 6: approvedRead(0) });
    await first.settle({ 5: read, 6: other });
    if (legacyLines) {
      const text = [
        ...legacyLines.map((line) => '[sessionhub] acme/widgets ' + line + '.'),
        'If you waited for this, go on with the work. If you still wait for other work, such as the merge of another pull request, end the turn with end_turn, waiting_for "external", again.',
      ].join('\n');
      void first.sessions.deliverToAgent('A', text, {
        label: { from: 'sessionhub', purpose: 'news of a pull request' },
        expireOnRestart: true,
        ready: () => true,
        canSubmit: () => true,
      });
    } else await first.sender.run();
    await first.sessions.geminiMessages.settle();
    const [{ id, text }] = send.mock.calls[0]!;
    const receipt = () =>
      writeFileSync(
        transcriptPath,
        JSON.stringify({
          type: 'USER_INPUT',
          source: 'USER_EXPLICIT',
          status: 'DONE',
          content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST>',
        }) + '\n',
      );
    if (accepted) receipt();
    first.sender.stop();
    await first.sessions.geminiMessages.stop();
    const next = first.reopen();
    const resumed = connect(next.sessions);
    const queue = next.sessions.geminiMessages;
    onTestFinished(() => next.sender.stop());
    return { ...next, queue, resumed, id, receipt, first, connect };
  }

  it.each([true, false])(
    'recovers one Gemini merge notice after restart (receipt %s)',
    async (accepted) => {
      const {
        sender,
        reviews,
        queue,
        resumed,
        id,
        first: { activity },
      } = await restartWithNews(ciRead([], 'abc', 'MERGED'), accepted);
      queue.wake('A');
      await queue.settle();
      await sender.run();
      await queue.settle();
      expect(resumed).not.toHaveBeenCalled();
      if (!accepted) {
        expect(queue.pending('A')).toMatchObject({ id, state: 'uncertain', count: 1 });
        queue.retry('A', id);
        await queue.settle();
        expect(resumed.mock.calls.map(([delivery]) => delivery.id)).toEqual([id]);
      }
      expect(reviews.pullRequestNews()).toEqual([]);
      expect(queue.pending('A')).toBeUndefined();
      expect(activity().filter((text) => text === 'Told the agent: #5 was merged')).toHaveLength(1);
    },
  );

  it('settles an accepted Gemini merge while the host reports the PR missing', async () => {
    const merged = ciRead([], 'abc', 'MERGED');
    const {
      reviews,
      sender,
      resumed,
      queue,
      first: { code, activity },
    } = await restartWithNews(merged, true);
    code.answer = () => 'missing';
    await reviews.poll(true);
    queue.wake('A');
    await queue.settle();
    expect(queue.pending('A')).toBeUndefined();
    expect(activity()).toContain('Told the agent: #5 was merged');
    code.answer = (ref) => (ref.number === 5 ? merged : approvedRead(0));
    await reviews.poll(true);
    await sender.run();
    await queue.settle();
    expect(resumed).not.toHaveBeenCalled();
  });

  it('replaces an uncertain approval with the merge after Gemini reconnects', async () => {
    const {
      reviews,
      sender,
      resumed,
      queue,
      first: { code },
      id,
    } = await restartWithNews(approvedRead(1), false);
    await reviews.poll(true);
    await sender.run();
    await queue.settle();
    expect(queue.pending('A')).toMatchObject({ id, state: 'uncertain' });
    code.answer = (ref) => (ref.number === 5 ? ciRead([], 'abc', 'MERGED') : approvedRead(0));
    await reviews.poll(true);
    queue.wake('A');
    await queue.settle();
    await sender.run();
    await queue.settle();
    expect(resumed).toHaveBeenCalledOnce();
    expect(resumed.mock.calls[0]![0].text).toContain('#5 was merged');
    expect(queue.pending('A')).toBeUndefined();
  });

  it('keeps a newer approval separate from an earlier Gemini receipt with the same text', async () => {
    const {
      sender,
      reviews,
      queue,
      resumed,
      id,
      first: { code },
    } = await restartWithNews(approvedRead(1), true);
    code.answer = (ref) => (ref.number === 5 ? approvedRead(1, null, 'new') : approvedRead(0));
    await reviews.poll(true);
    await sender.run();
    await queue.settle();
    expect(resumed).toHaveBeenCalledOnce();
    const [delivery] = resumed.mock.calls[0]!;
    expect(delivery.id).not.toBe(id);
    expect(delivery.text).toContain('#5 was approved');
    expect(reviews.pullRequestNews()).toEqual([]);
  });

  it('discards a withdrawn Gemini approval after a fresh read on restart', async () => {
    const {
      sender,
      reviews,
      queue,
      resumed,
      first: { code },
    } = await restartWithNews(approvedRead(1), false);
    code.answer = (ref) => approvedRead(ref.number === 6 ? 1 : 0);
    await reviews.poll(true);
    await sender.run();
    await queue.settle();
    expect(resumed).toHaveBeenCalledOnce();
    expect(resumed.mock.calls[0]![0].text).toContain('#6 was approved');
    expect(queue.pending('A')).toBeUndefined();
  });

  it('keeps the Gemini receipt when only the repository capitalization changes', async () => {
    const { sender, reviews, queue, resumed, first } = await restartWithNews(
      ciRead([], 'abc', 'MERGED'),
      true,
    );
    first.store.db
      .prepare('UPDATE artifacts SET url = ? WHERE url = ?')
      .run(url(5).replace('acme/widgets', 'Acme/Widgets'), url(5));
    expect(reviews.pullRequestNews()[0]?.ref.repo).toBe('Widgets');
    await sender.run();
    await queue.settle();
    expect(resumed).not.toHaveBeenCalled();
    expect(reviews.pullRequestNews()).toEqual([]);
    expect(first.activity()).toContain('Told the agent: #5 was merged');
  });

  it('sends a new Gemini notice when a reopened PR closes again before reconnect', async () => {
    const closed = ciRead([], 'abc', 'CLOSED');
    const { sender, reviews, queue, resumed, first, id } = await restartWithNews(closed, true);
    first.code.answer = () => approvedRead(0);
    await reviews.poll(true);
    expect(reviews.pullRequestNews()).toEqual([]);
    first.code.answer = (ref) => (ref.number === 5 ? closed : approvedRead(0));
    await reviews.poll(true);
    queue.wake('A');
    await queue.settle();
    await sender.run();
    await queue.settle();
    expect(resumed).toHaveBeenCalledOnce();
    expect(resumed.mock.calls[0]![0].id).not.toBe(id);
    expect(resumed.mock.calls[0]![0].text).toContain('#5 was closed');
    expect(reviews.pullRequestNews()).toEqual([]);
  });

  it.each([
    ['APPROVED', 'CHANGES_REQUESTED', 1],
    [null, 'REVIEW_REQUIRED', 1],
    [null, 'CHANGES_REQUESTED', 1],
    [null, null, 0],
  ] as const)(
    'sends a new Gemini notice when approval returns with the same review IDs (%s via %s, approvals left %i)',
    async (decision, blocked, remaining) => {
      const approved = approvedRead(1, decision);
      const { sender, reviews, queue, resumed, first, id, receipt } = await restartWithNews(
        approved,
        false,
      );
      first.code.answer = (ref) =>
        ref.number === 5 ? approvedRead(remaining, blocked) : approvedRead(0);
      await reviews.poll(true);
      expect(reviews.pullRequestNews()[0]?.event).toBe(remaining ? 'partly approved' : undefined);
      first.code.answer = (ref) => (ref.number === 5 ? approved : approvedRead(0));
      await reviews.poll(true);
      receipt();
      queue.wake('A');
      await queue.settle();
      await sender.run();
      await queue.settle();
      expect(resumed).toHaveBeenCalledOnce();
      expect(resumed.mock.calls[0]![0].id).not.toBe(id);
      expect(resumed.mock.calls[0]![0].text).toContain('#5 was approved');
      expect(reviews.pullRequestNews()).toEqual([]);
    },
  );

  it('keeps one Gemini notice when an overlapping reply and poll see the same change', async () => {
    const { reviews, sender, queue, resumed, first } = await restartWithNews(
      approvedRead(1, 'APPROVED'),
      false,
    );
    const { code } = first;
    code.answer = (ref) =>
      ref.number === 5 ? approvedRead(1, 'CHANGES_REQUESTED') : approvedRead(0);
    const fetch = code.fetchItems.bind(code);
    const start = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    vi.spyOn(code, 'fetchItems')
      .mockImplementationOnce(async (refs) => {
        start.resolve();
        return fetch(refs);
      })
      .mockImplementationOnce(async (refs) => {
        await finish.promise;
        return fetch(refs);
      });
    const reply = reviews.reply(key(5), { kind: 'item' }, 'Thanks.');
    await start.promise;
    const poll = reviews.poll(true);
    await reply;
    resumed.mockResolvedValueOnce(false);
    await sender.run();
    await queue.settle();
    const pending = queue.pending('A');
    expect(pending?.state).toBe('uncertain');
    finish.resolve();
    await poll;
    queue.wake('A');
    await queue.settle();
    await sender.run();
    await queue.settle();
    expect(resumed).toHaveBeenCalledOnce();
    expect(queue.pending('A')).toEqual(pending);
  });

  it('keeps the Gemini receipt for a new approval when an older approval disappears', async () => {
    const { reviews, sender, queue, resumed, first } = await restartWithNews(
      approvedRead(2, 'APPROVED'),
      true,
      approvedRead(0),
      approvedRead(1, 'APPROVED'),
    );
    const remaining = approvedRead(1, 'APPROVED');
    remaining.detail.approvalIds = ['PRR_1'];
    first.code.answer = (ref) => (ref.number === 5 ? remaining : approvedRead(0));
    await reviews.poll(true);
    queue.wake('A');
    await queue.settle();
    await sender.run();
    await queue.settle();
    expect(resumed).not.toHaveBeenCalled();
    expect(reviews.pullRequestNews()).toEqual([]);
    expect(first.store.toldReview(key(5))?.approvalIds).toEqual(['PRR_1']);
    expect(first.activity()).toContain('Told the agent: #5 was approved');
  });

  it.each(['APPROVED', 'REVIEW_REQUIRED', null] as const)(
    'sends a fresh Gemini notice when an untold approval returns under the same decision (%s)',
    async (decision) => {
      const known = approvedRead(1, decision);
      const both = approvedRead(2, decision);
      const { reviews, sender, queue, resumed, first, id, receipt } = await restartWithNews(
        both,
        false,
        approvedRead(0),
        known,
      );
      first.code.answer = (ref) => (ref.number === 5 ? known : approvedRead(0));
      await reviews.poll(true);
      expect(reviews.pullRequestNews()).toEqual([]);
      first.code.answer = (ref) => (ref.number === 5 ? both : approvedRead(0));
      await reviews.poll(true);
      receipt();
      queue.wake('A');
      await queue.settle();
      await sender.run();
      await queue.settle();
      expect(resumed).toHaveBeenCalledOnce();
      expect(resumed.mock.calls[0]![0].id).not.toBe(id);
      expect(resumed.mock.calls[0]![0].text).toContain(
        decision === 'REVIEW_REQUIRED' ? '#5 got an approval' : '#5 was approved',
      );
      expect(reviews.pullRequestNews()).toEqual([]);
    },
  );

  it('keeps the Gemini receipt if a different approval comes and goes before reconnect', async () => {
    const { reviews, sender, queue, resumed, first, receipt } = await restartWithNews(
      approvedRead(1),
      false,
    );
    first.code.answer = (ref) => (ref.number === 5 ? approvedRead(2) : approvedRead(0));
    await reviews.poll(true);
    first.code.answer = (ref) => (ref.number === 5 ? approvedRead(1) : approvedRead(0));
    await reviews.poll(true);
    receipt();
    queue.wake('A');
    await queue.settle();
    await sender.run();
    await queue.settle();
    expect(resumed).not.toHaveBeenCalled();
    expect(reviews.pullRequestNews()).toEqual([]);
    expect(first.activity()).toContain('Told the agent: #5 was approved');
  });

  it('uses the Gemini receipt for only one of two simultaneous merges', async () => {
    const merged = ciRead([], 'abc', 'MERGED');
    const { sender, reviews, queue, resumed, id, first } = await restartWithNews(
      merged,
      true,
      merged,
    );
    await sender.run();
    await queue.settle();
    expect(resumed).toHaveBeenCalledOnce();
    const [later] = resumed.mock.calls[0]!;
    expect(later.id).not.toBe(id);
    expect(later.text.match(/#\d+ was merged/g)).toHaveLength(1);
    expect(first.activity().filter((text) => text.startsWith('Told the agent:'))).toEqual(
      expect.arrayContaining(['Told the agent: #5 was merged', 'Told the agent: #6 was merged']),
    );
    expect(reviews.pullRequestNews()).toEqual([]);
  });

  it('keeps the original Gemini receipt valid when Retry finds the PR missing', async () => {
    const { reviews, sender, resumed, queue, id, receipt, first } = await restartWithNews(
      ciRead([], 'abc', 'MERGED'),
      false,
    );
    await sender.run();
    await queue.settle();
    first.code.answer = () => 'missing';
    await reviews.poll(true);
    queue.retry('A', id);
    await queue.settle();
    expect(queue.pending('A')?.id).toBe(id);
    receipt();
    queue.wake('A');
    await queue.settle();
    expect(resumed).not.toHaveBeenCalled();
    expect(first.activity()).toContain('Told the agent: #5 was merged');
    expect(queue.pending('A')).toBeUndefined();
  });

  it('releases the previous Gemini owner when another session takes the PR', async () => {
    const { sender, sessions, resumed, queue, first } = await restartWithNews(
      ciRead([], 'abc', 'MERGED'),
      false,
    );
    await sender.run();
    await queue.settle();
    expect(queue.pending('A')?.state).toBe('uncertain');
    const { store, cwd, terminals } = first;
    const status = sessions.geminiDeliveryStatus('A')!;
    vi.mocked(sessions.geminiDeliveryStatus).mockImplementation((id) =>
      id === 'B' ? { ...status, conversationId: 'second' } : undefined,
    );
    store.insertSession(
      sessionRecord({
        ...wait,
        id: 'B',
        cwd,
        hooksSeen: true,
        agent: 'gemini',
        agentSessionId: 'second',
      }),
    );
    store.insertTerminal({ id: 'term-B', sessionId: 'B', kind: 'agent', title: '', cwd });
    terminals.alive.add('term-B');
    store.addArtifact('B', { kind: 'pr', title: '#5', url: url(5) });
    await sender.run();
    await queue.settle();
    await sender.run();
    await queue.settle();
    expect(resumed.mock.calls.map(([delivery]) => delivery.conversationId)).toEqual(['second']);
    expect(queue.pending('A')).toBeUndefined();
  });

  it.each([
    { grouped: false, accepted: true },
    { grouped: false, accepted: false },
    { grouped: true, accepted: true },
    { grouped: true, accepted: false },
  ])(
    'recovers a legacy Gemini notice on upgrade (grouped $grouped, receipt $accepted)',
    async ({ grouped, accepted }) => {
      const lines = grouped ? ['#6 was closed', '#5 was merged'] : ['#5 was merged'];
      const { reviews, sender, queue, resumed, first, id } = await restartWithNews(
        ciRead([], 'abc', 'MERGED'),
        accepted,
        grouped ? ciRead([], 'abc', 'CLOSED') : approvedRead(0),
        approvedRead(0),
        lines,
      );
      if (accepted) {
        queue.wake('A');
        await queue.settle();
      }
      await sender.run();
      await queue.settle();
      expect(resumed).not.toHaveBeenCalled();
      if (!accepted) {
        expect(queue.pending('A')).toMatchObject({ id, count: 1, state: 'uncertain' });
        queue.retry('A', id);
        await queue.settle();
        expect(resumed.mock.calls.map(([delivery]) => delivery.id)).toEqual([id]);
        for (const line of lines) expect(resumed.mock.calls[0]![0].text).toContain(line);
      }
      expect(queue.pending('A')).toBeUndefined();
      expect(reviews.pullRequestNews()).toEqual([]);
      expect(
        first
          .activity()
          .filter((text) => text.startsWith('Told the agent:'))
          .sort(),
      ).toEqual(lines.map((line) => 'Told the agent: ' + line).sort());
    },
  );

  it('keeps a legacy Gemini group together while an approval awaits its first refresh', async () => {
    const lines = ['#5 was merged', '#6 was approved'];
    const { reviews, sender, queue, resumed, id } = await restartWithNews(
      ciRead([], 'abc', 'MERGED'),
      false,
      approvedRead(1),
      approvedRead(0),
      lines,
    );
    await sender.run();
    await queue.settle();
    expect(queue.pending('A')).toMatchObject({ id, count: 1, state: 'checking' });
    await reviews.poll(true);
    await sender.run();
    await queue.settle();
    expect(queue.pending('A')).toMatchObject({ id, count: 1, state: 'uncertain' });
    expect(resumed).not.toHaveBeenCalled();
    queue.retry('A', id);
    await queue.settle();
    expect(resumed.mock.calls.map(([delivery]) => delivery.id)).toEqual([id]);
    for (const line of lines) expect(resumed.mock.calls[0]![0].text).toContain(line);
    expect(reviews.pullRequestNews()).toEqual([]);
  });

  it('omits a withdrawn approval when retrying a legacy Gemini group', async () => {
    const merged = ciRead([], 'abc', 'MERGED');
    const { reviews, sender, queue, resumed, first, id } = await restartWithNews(
      merged,
      false,
      approvedRead(1),
      approvedRead(0),
      ['#5 was merged', '#6 was approved'],
    );
    await reviews.poll(true);
    await sender.run();
    await queue.settle();
    first.code.answer = (ref) => (ref.number === 5 ? merged : approvedRead(0));
    await reviews.poll(true);
    queue.wake('A');
    await queue.settle();
    await sender.run();
    await queue.settle();
    expect(resumed).not.toHaveBeenCalled();
    expect(queue.pending('A')).toMatchObject({ id, count: 1, state: 'uncertain' });
    queue.retry('A', id);
    await queue.settle();
    expect(resumed.mock.calls.map(([delivery]) => delivery.id)).toEqual([id]);
    expect(resumed.mock.calls[0]![0].text).toContain('#5 was merged');
    expect(resumed.mock.calls[0]![0].text).not.toContain('#6');
    expect(reviews.pullRequestNews()).toEqual([]);
  });

  it('retires a legacy Gemini receipt if the approval was already withdrawn before upgrade', async () => {
    const { reviews, sender, queue, first, id, connect } = await restartWithNews(
      approvedRead(0),
      true,
      approvedRead(0),
      approvedRead(0),
      ['#5 was approved'],
    );
    first.code.answer = (ref) => (ref.number === 5 ? approvedRead(1) : approvedRead(0));
    await reviews.poll(true);
    sender.stop();
    await queue.stop();
    const next = first.reopen();
    onTestFinished(() => next.sender.stop());
    const resumed = connect(next.sessions);
    await next.reviews.poll(true);
    await next.sender.run();
    await next.sessions.geminiMessages.settle();
    expect(resumed).toHaveBeenCalledOnce();
    expect(resumed.mock.calls[0]![0].id).not.toBe(id);
    expect(resumed.mock.calls[0]![0].text).toContain('#5 was approved');
  });

  it('keeps a legacy Gemini receipt separate from a replacement approval in the same group', async () => {
    const merged = ciRead([], 'abc', 'MERGED');
    const { reviews, sender, queue, resumed, first, id } = await restartWithNews(
      merged,
      true,
      approvedRead(1),
      approvedRead(0),
      ['#5 was merged', '#6 was approved'],
    );
    first.code.answer = (ref) => (ref.number === 5 ? merged : approvedRead(1, null, 'new'));
    await reviews.poll(true);
    await sender.run();
    await queue.settle();
    expect(resumed).toHaveBeenCalledOnce();
    const [later] = resumed.mock.calls[0]!;
    expect(later.id).not.toBe(id);
    expect(later.text).toContain('#6 was approved');
    expect(later.text).not.toContain('#5 was merged');
    expect(reviews.pullRequestNews()).toEqual([]);
  });

  it('keeps an approval for a reconnecting Gemini session until the PR is readable', async () => {
    const { sessions, store, sender, settle, code, reviews } = await setup([5], {
      ...wait,
      agent: 'gemini',
      hooksSeen: false,
      needsReopen: true,
    });
    const owns = vi.spyOn(sessions.gemini, 'ownsSession').mockReturnValue(false);
    const deliver = vi.spyOn(sessions, 'deliverToAgent').mockResolvedValue(false);
    await settle({ 5: approvedRead(0) });
    await settle({ 5: approvedRead(1) });
    await sender.run();
    expect(deliver).not.toHaveBeenCalled();

    code.answer = () => 'missing';
    await reviews.poll(true);
    owns.mockReturnValue(true);
    store.updateSession('A', { needsReopen: false, hooksSeen: true });
    await sender.run();
    expect(deliver).not.toHaveBeenCalled();

    await settle({ 5: approvedRead(1) });
    await sender.run();
    expect(deliver).toHaveBeenCalledOnce();
    expect(deliver.mock.calls[0]![1]).toContain('#5 was approved.');
  });

  it('wakes a waiting session once when its pull request is approved without a comment', async () => {
    const { sender, settle, typed, activity } = await setup([5], wait);
    await settle({ 5: approvedRead(0) });
    await settle({ 5: approvedRead(1) });
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 was approved.');
    await vi.waitFor(() => expect(activity()).toContain('Told the agent: #5 was approved'), 3000);
    await settle({ 5: approvedRead(1) });
    await sender.run();
    expect(typed().match(/was approved/g)).toHaveLength(1);
  });

  it('wakes a waiting session again when the same person approves again', async () => {
    const { store, sender, settle, typed, activity } = await setup([5], wait);
    await settle({ 5: approvedRead(0) });
    await settle({ 5: approvedRead(1) });
    await sender.run();
    await vi.waitFor(() => expect(activity()).toContain('Told the agent: #5 was approved'), 3000);
    store.updateSession('A', wait);
    await settle({ 5: approvedRead(1, null, 'PRR_again') });
    await sender.run();
    await vi.waitFor(() => expect(typed().match(/was approved/g)).toHaveLength(2), 3000);
  });

  it('says that the review is not complete when the pull request needs more approvals', async () => {
    const { sender, settle, typed } = await setup([5], wait);
    await settle({ 5: approvedRead(0, 'REVIEW_REQUIRED') });
    await settle({ 5: approvedRead(1, 'REVIEW_REQUIRED') });
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 got an approval, but its review is not complete.');
  });

  it('says nothing about an approval that the first read already finds', async () => {
    const { sender, settle, typed } = await setup([5], wait);
    await settle({ 5: approvedRead(1) });
    await sender.run();
    expect(typed()).toBe('');
  });

  it('keeps an approval during a turn, and sends it when the turn ends with a wait', async () => {
    const { store, sender, settle, typed } = await setup([5], { state: 'working' });
    await settle({ 5: approvedRead(0) });
    await settle({ 5: approvedRead(1) });
    await sender.run();
    expect(typed()).toBe('');
    store.updateSession('A', wait);
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 was approved.');
  });

  it('keeps an approval for an idle session until it waits', async () => {
    const { store, sender, settle, typed } = await setup([5], { state: 'idle' });
    await settle({ 5: approvedRead(0) });
    await settle({ 5: approvedRead(1) });
    await sender.run();
    expect(typed()).toBe('');
    store.updateSession('A', wait);
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 was approved.');
  });

  it('says that the review is not complete when someone requests changes after the approval', async () => {
    const { store, sender, settle, typed } = await setup([5], { state: 'working' });
    await settle({ 5: approvedRead(0, 'REVIEW_REQUIRED') });
    await settle({ 5: approvedRead(1, 'APPROVED') });
    await sender.run();
    await settle({ 5: approvedRead(1, 'CHANGES_REQUESTED') });
    store.updateSession('A', wait);
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 got an approval, but its review is not complete.');
    expect(typed()).not.toContain('was approved');
  });

  it('sends an approval and a merge that a stopped daemon did not send', async () => {
    const { store, sender, settle, typed, reopen } = await setup([5, 6], { state: 'working' });
    await settle({ 5: approvedRead(0), 6: approvedRead(0) });
    await settle({ 5: approvedRead(1), 6: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    store.updateSession('A', wait);
    const next = reopen();
    await next.sender.run();
    // The approval can be gone, so it waits for a new read.
    expect(typed()).not.toContain('was approved');
    await next.reviews.poll(true);
    await next.sender.run();
    await vi.waitFor(() => expect(typed()).toContain('acme/widgets #5 was approved.'), 3000);
    expect(typed()).toContain('acme/widgets #6 was merged.');
  });

  it('forgets an approval that is withdrawn before the agent hears of it', async () => {
    const { store, sender, settle, typed } = await setup([5], { state: 'working' });
    await settle({ 5: approvedRead(0) });
    await settle({ 5: approvedRead(1) });
    await sender.run();
    await settle({ 5: approvedRead(0) });
    await sender.run();
    store.updateSession('A', wait);
    await sender.run();
    expect(typed()).toBe('');
  });

  it('sends no message from before a change of the approvals', async () => {
    const { sessions, sender, settle, activity, store } = await setup([5], wait);
    await settle({ 5: approvedRead(0, 'REVIEW_REQUIRED') });
    await settle({ 5: approvedRead(2, 'REVIEW_REQUIRED') });
    const deliver = vi.spyOn(sessions, 'deliverToAgent').mockResolvedValue(false);
    await sender.run();
    const { ready } = deliver.mock.calls[0]![2]!;
    expect(ready!()).toBe(true);
    await settle({ 5: approvedRead(1, 'REVIEW_REQUIRED') });
    expect(ready!()).toBe(false);
    expect(store.toldReview(key(5))).toEqual({ approvalIds: [], approved: false });
    expect(activity().join()).not.toContain('Told the agent');
  });

  it('cancels Enter when the approval is withdrawn after typing the news', async () => {
    const { sender, settle, terminals, activity } = await setup([5], wait);
    await settle({ 5: approvedRead(0) });
    await settle({ 5: approvedRead(1) });
    await sender.run();
    expect(terminals.written[0]).toContain('was approved');
    await settle({ 5: approvedRead(0) });
    await vi.waitFor(() => expect(terminals.written).toHaveLength(2), 3000);
    const lines = terminals.written[0]!.split('\x1b\r');
    expect(terminals.written[1]).toBe(lines.map(() => '\x15').join('\x7f'));
    expect(activity().join()).not.toContain('Told the agent');
  });

  it('records the news before shutdown just after Enter', async () => {
    const { sender, settle, typed, reviews } = await setup([5], wait);
    await settle({ 5: approvedRead(0) });
    await settle({ 5: approvedRead(1) });
    await sender.run();
    await vi.waitFor(() => expect(typed()).toMatch(/\r$/), 3000);
    sender.stop();
    expect(reviews.pullRequestNews()).toEqual([]);
  });

  it.each([true, false])(
    'forgets the news of a session that ended, with CI results on: %s',
    async (ciResults) => {
      const { store, settings, sender, settle, typed } = await setup([5, 6], { state: 'working' });
      settings.reviews.ciResults = ciResults;
      await settle({ 5: approvedRead(0), 6: approvedRead(0) });
      await settle({ 5: approvedRead(1), 6: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
      store.updateSession('A', { state: 'ended' });
      await sender.run();
      store.updateSession('A', wait);
      await sender.run();
      expect(typed()).toBe('');
    },
  );

  it('tells of a merge when the stored read is from before the approval ids', async () => {
    const { store, sender, settle, typed } = await setup([5], wait);
    await settle({ 5: approvedRead(1) });
    store.db.exec(
      `DELETE FROM told_reviews; UPDATE host_items SET detail = json_remove(detail, '$.approvalIds')`,
    );
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 was merged.');
  });

  it.each([
    ['after', 1000, true],
    ['long before', -120_000, false],
  ])(
    'on a first read, tells of a merge from %s the session added the pull request',
    async (_when, offset, told) => {
      const { store, sender, settle, typed } = await setup([5], wait);
      const { createdAt } = store.trackedItems()[0]!;
      const read = ciRead(passing, '3f2a9c1d0e', 'MERGED');
      read.detail.updatedAt = createdAt + offset;
      await settle({ 5: read });
      await sender.run();
      expect(typed().includes('acme/widgets #5 was merged.')).toBe(told);
      await vi.waitFor(() => expect(typed()).toMatch(told ? /\r$/ : /^$/), 3000);
      await settle({ 5: read });
      await sender.run();
      expect(typed().match(/was merged/g) ?? []).toHaveLength(told ? 1 : 0);
    },
  );

  it('names the pull requests that another session added later, until they merge', async () => {
    const { store, reviews, settle } = await setup([5, 6]);
    store.insertSession(sessionRecord({ id: 'B' }));
    vi.setSystemTime(Date.now() + 1000);
    onTestFinished(() => void vi.useRealTimers());
    store.addArtifact('B', { kind: 'pr', title: '#5', url: url(5) });
    expect(reviews.toldToOthers('A')).toEqual([
      { label: 'acme/widgets #5', sessionId: 'B', hears: true },
    ]);
    expect(reviews.toldToOthers('B')).toEqual([]);
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED'), 6: ciRead(passing) });
    expect(reviews.toldToOthers('A')).toEqual([]);
  });

  it('tells the child session of a merge when its parent added the pull request later', async () => {
    const { store, reviews, sender, settle, typed, activity } = await setup([5], {
      ...wait,
      parentId: 'B',
    });
    store.insertSession(sessionRecord({ id: 'B', ...wait }));
    vi.setSystemTime(Date.now() + 1000);
    onTestFinished(() => void vi.useRealTimers());
    store.addArtifact('B', { kind: 'pr', title: '#5', url: url(5) });
    expect(reviews.toldToOthers('A')).toEqual([]);
    const told = { label: 'acme/widgets #5', sessionId: 'A', hears: true };
    expect(reviews.toldToOthers('B')).toEqual([told]);
    await settle({ 5: ciRead(passing) });
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 was merged.');
    expect(typed()).toContain('Your parent session also has acme/widgets #5');
    await vi.waitFor(() => expect(activity()).toContain('Told the agent: #5 was merged'), 3000);
    expect(store.activityOf(['B']).map((entry) => entry.text)).not.toContain(
      'Told the agent: #5 was merged',
    );
  });

  it.each([
    ['idle', false],
    ['waiting', true],
  ] as const)(
    'with CI results off, says whether a merge reaches a child that is %s',
    async (state, hears) => {
      const { store, settings, reviews } = await setup([5], { state, parentId: 'B' });
      store.insertSession(sessionRecord({ id: 'B' }));
      store.addArtifact('B', { kind: 'pr', title: '#5', url: url(5) });
      settings.reviews.ciResults = false;
      expect(reviews.toldToOthers('B')).toMatchObject([{ sessionId: 'A', hears }]);
    },
  );

  it('names no parent session that does not have the pull request', async () => {
    const { store, sender, settle, typed } = await setup([5], { ...wait, parentId: 'B' });
    store.insertSession(sessionRecord({ id: 'B', ...wait }));
    await settle({ 5: ciRead(passing) });
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 was merged.');
    expect(typed()).not.toContain('parent session');
  });

  it('tells only of the merge when the pull request merges after an approval', async () => {
    const { store, sender, settle, typed } = await setup([5], { state: 'working' });
    await settle({ 5: approvedRead(0) });
    await settle({ 5: approvedRead(1) });
    await sender.run();
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    store.updateSession('A', wait);
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 was merged.');
    expect(typed()).not.toContain('approved');
  });

  it('tells a waiting session of an approval and a merge while CI results are off', async () => {
    const { settings, sender, settle, typed } = await setup([5, 6], wait);
    settings.reviews.ciResults = false;
    await settle({ 5: approvedRead(0), 6: approvedRead(0) });
    await settle({ 5: approvedRead(1), 6: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 was approved.');
    expect(typed()).toContain('acme/widgets #6 was merged.');
  });

  it('keeps a merge for an idle session until it waits while CI results are off', async () => {
    const { store, settings, sender, settle, typed } = await setup([5], { state: 'idle' });
    settings.reviews.ciResults = false;
    await settle({ 5: ciRead(passing) });
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    expect(typed()).toBe('');
    store.updateSession('A', wait);
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 was merged.');
  });

  it('does not tell an idle session of a merge from before CI results were turned on', async () => {
    const { settings, sender, settle, typed } = await setup([5], { state: 'idle' });
    settings.reviews.ciResults = false;
    await settle({ 5: ciRead(passing) });
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    settings.reviews.ciResults = true;
    await sender.run();
    expect(typed()).toBe('');
  });

  it('rechecks the head before sending a pass behind review feedback', async () => {
    const { sessions, sender, settle, typed, store } = await setup();
    await settle({ 5: ciRead(passing) });
    sessions.sendToAgent('A', 'Review feedback.', {
      label: { from: 'sessionhub', purpose: 'test' },
    });
    await sender.run();
    expect(store.ciResult(key(5))?.status).toBe('due');
    await settle({ 5: ciRead(passing, 'aaaaaaa000') });
    await sender.run();
    await vi.waitFor(() => expect(typed()).toContain('aaaaaaa'), 3000);
    expect(typed()).not.toContain('3f2a9c1');
    expect(typed().match(/All 2 checks passed/g)).toHaveLength(1);
  });

  it('lets a new turn take a pass that was waiting behind review feedback', async () => {
    const { sessions, sender, settle, typed, store } = await setup();
    await settle({ 5: ciRead(passing) });
    const feedback = sessions.deliverToAgent('A', 'Review feedback.', {
      label: { from: 'sessionhub', purpose: 'test' },
    });
    await sender.run();
    store.updateSession('A', { state: 'working' });
    await sender.run();
    expect(sender.take('A')).toContain('All 2 checks passed.');
    await feedback;
    await sender.run();
    expect(typed()).not.toContain('CI results');
  });

  it('delivers each part of a large CI update once', async () => {
    const { sender, settle, typed } = await setup([5, 6]);
    const large = [run('lint', 'FAILURE', 'x'.repeat(8000))];
    await settle({ 5: ciRead(large), 6: ciRead(passing, 'aaaaaaa000') });
    await sender.run();
    await vi.waitFor(() => expect(typed().match(/CI results:/g)).toHaveLength(2), 3000);
    expect(typed().match(/sessionhub checks · acme\/widgets #5/g)).toHaveLength(1);
    expect(typed().match(/sessionhub checks · acme\/widgets #6/g)).toHaveLength(1);
  });

  it('finishes a multiline message when a turn starts after typing begins', async () => {
    const { store, sender, settle, typed } = await setup();
    await settle({ 5: ciRead(passing) });
    await sender.run();
    expect(typed()).toContain('All 2 checks passed.');
    store.updateSession('A', { state: 'working' });
    expect(sender.take('A')).toBeNull();
    await vi.waitFor(() => expect(typed()).toMatch(/\r$/), 3000);
    expect(typed()).not.toContain('\x15');
    expect(sender.take('A')).toBeNull();
  });

  it('cancels Enter when shutdown starts after typing a result', async () => {
    const { store, sender, settle, terminals } = await setup();
    await settle({ 5: ciRead(passing) });
    await sender.run();
    expect(terminals.written[0]).toContain('All 2 checks passed.');
    sender.stop();
    await vi.waitFor(() => expect(terminals.written).toHaveLength(2), 3000);
    const lines = terminals.written[0]!.split('\x1b\r');
    expect(terminals.written[1]).toBe(lines.map(() => '\x15').join('\x7f'));
    expect(store.ciResult(key(5))?.status).toBe('due');
  });

  it('records the result before shutdown just after Enter', async () => {
    const { store, sender, settle, typed } = await setup();
    await settle({ 5: ciRead(passing) });
    await sender.run();
    await vi.waitFor(() => expect(typed()).toMatch(/\r$/), 3000);
    sender.stop();
    expect(store.ciResult(key(5))?.status).toBe('sent');
  });

  it('delivers a same-commit rerun that finished while the previous pass was going out', async () => {
    const { sender, settle, typed } = await setup();
    await settle({ 5: ciRead(passing) });
    await sender.run();
    expect(typed()).toContain('All 2 checks passed.');
    await settle({ 5: ciRead([run('lint', 'SUCCESS', 'lint-2'), run('test', 'SUCCESS')]) });
    await sender.run();
    await vi.waitFor(() => expect(typed().match(/All 2 checks passed/g)).toHaveLength(2), 3000);
  });

  it('records one delivery when failed checks change order before the inbox replies', async () => {
    const { sessions, sender, settle, store } = await setup();
    const ack = Promise.withResolvers<boolean>();
    const send = vi.fn((_text: string) => ack.promise);
    sessions.setInbox('A', { open: async () => ({ send, close: () => {} }) });
    const checks = [run('test', 'FAILURE', 'windows'), run('test', 'FAILURE', 'ubuntu')];
    await settle({ 5: ciRead(checks) });
    await sender.run();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await settle({ 5: ciRead(checks.toReversed()) });
    ack.resolve(true);
    await vi.waitFor(() => expect(store.ciResult(key(5))?.status).toBe('sent'));
    await sender.run();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/job\/windows.*job\/ubuntu/s),
    );
  });

  it.each([true, false])(
    'settles a pending inbox send before shutdown when the inbox returns %s',
    async (accepted) => {
      const { sessions, sender, settle, store, terminals, typed } = await setup();
      const ack = Promise.withResolvers<boolean>();
      const send = vi.fn(() => ack.promise);
      sessions.setInbox('A', { open: async () => ({ send, close: () => {} }) });
      sessions.ownerTypes('term-A', 'draft');
      await settle({ 5: ciRead(passing) });
      await sender.run();
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      sender.stop();
      sessions.beginStop();
      const shutdown = sessions.shutdownTerminals();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(terminals.killAll).not.toHaveBeenCalled();
      ack.resolve(accepted);
      await shutdown;
      expect(terminals.killAll).toHaveBeenCalledOnce();
      expect(store.ciResult(key(5))?.status).toBe(accepted ? 'sent' : 'due');
      expect(typed()).toBe('draft');
    },
  );

  it('records an inbox delivery once and leaves a rejected delivery due', async () => {
    const { sessions, sender, settle, typed, store } = await setup();
    const send = vi.fn(async (_text: string) => true);
    sessions.setInbox('A', { open: async () => ({ send, close: () => {} }) });
    vi.spyOn(sessions, 'deliverToAgent').mockResolvedValueOnce(false);
    await settle({ 5: ciRead(passing) });
    await sender.run();
    expect(store.ciResult(key(5))?.status).toBe('due');
    await sender.run();
    await vi.waitFor(() => expect(store.ciResult(key(5))?.status).toBe('sent'));
    await sender.run();
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('All 2 checks passed.'));
    expect(typed()).toBe('');
  });

  it('leaves a queued pass due when the daemon stops before delivery', async () => {
    const { sessions, sender, settle, typed, store } = await setup();
    await settle({ 5: ciRead(passing) });
    const feedback = sessions.deliverToAgent('A', 'Review feedback.', {
      label: { from: 'sessionhub', purpose: 'test' },
    });
    await sender.run();
    sender.stop();
    await feedback;
    await sessions.deliverToAgent('A', 'Next message.', {
      label: { from: 'sessionhub', purpose: 'test' },
    });
    expect(store.ciResult(key(5))?.status).toBe('due');
    expect(typed()).not.toContain('All 2 checks passed.');
  });

  it('lets a hook take the result while a rejected inbox waits for a draft', async () => {
    const { sessions, sender, settle, typed, activity, store } = await setup();
    sessions.setInbox('A', {
      open: async () => ({ send: async () => false, close: () => {} }),
    });
    sessions.ownerTypes('term-A', 'draft');
    await settle({ 5: ciRead(passing) });
    await sender.run();
    await vi.waitFor(() => expect(activity().join()).toContain('waits until'));
    store.updateSession('A', { state: 'working' });
    expect(sender.take('A')).toContain('All 2 checks passed.');
    expect(sender.take('A')).toBeNull();
    sessions.ownerTypes('term-A', '\x03');
    await sessions.deliverToAgent('A', 'Next message.', {
      label: { from: 'sessionhub', purpose: 'test' },
    });
    expect(typed()).not.toContain('All 2 checks passed.');
    expect(store.ciResult(key(5))?.status).toBe('sent');
  });

  it.each(['open', 'send'])(
    'rechecks a pass after inbox %s fails while the owner has a draft',
    async (failure) => {
      const { sessions, sender, settle, typed, activity, store } = await setup();
      sessions.setInbox('A', {
        open: async () =>
          failure === 'open' ? null : { send: async () => false, close: () => {} },
      });
      sessions.ownerTypes('term-A', 'draft');
      await settle({ 5: ciRead(passing) });
      await sender.run();
      await vi.waitFor(() => expect(activity().join()).toContain('waits until'));
      await settle({ 5: ciRead(passing, 'aaaaaaa000') });
      sessions.ownerTypes('term-A', '\x03');
      await sender.run();
      await vi.waitFor(() => expect(store.ciResult(key(5))?.status).toBe('sent'), 3000);
      expect(typed()).not.toContain('3f2a9c1');
      expect(typed()).toContain('aaaaaaa');
      expect(typed().match(/All 2 checks passed/g)).toHaveLength(1);
    },
  );

  it('keeps a failure while the owner writes a draft, and sends the result of that time', async () => {
    const { sessions, sender, settle, typed, activity } = await setup();
    sessions.ownerTypes('term-A', 'half a thought');
    await settle({ 5: ciRead(failing) });
    await sender.run();
    expect(activity().filter((text) => /waits until/.test(text))).toHaveLength(1);
    expect(activity().join()).not.toContain('Told the agent');
    await settle({ 5: ciRead(failing, 'aaaaaaa000') });
    sessions.ownerTypes('term-A', '\x03');
    await sender.run();
    expect(typed()).toContain('aaaaaaa');
    expect(typed()).not.toContain('3f2a9c1');
  });

  it('keeps a merge for a held idle session, whose turn can still go on', async () => {
    const { store, sender, settle, typed } = await setup();
    await settle({ 5: ciRead(passing) });
    sender.hold('A');
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    store.updateSession('A', { state: 'waiting', attention: 'auto-merge of #5' });
    sender.release('A');
    await sender.run();
    expect(typed()).toContain('acme/widgets #5 was merged.');
  });

  it.each(['MERGED', 'CLOSED'] as const)(
    'tells an idle session once when a PR is %s',
    async (state) => {
      const { sender, settle, typed } = await setup();
      await settle({ 5: ciRead(passing) });
      await settle({ 5: ciRead(passing, '3f2a9c1d0e', state) });
      await sender.run();
      await sender.run();
      expect(typed().match(/#5 was (merged|closed)\./g)).toEqual([
        `#5 was ${state.toLowerCase()}.`,
      ]);
    },
  );

  it('removes the saved logs of older commits of the pull request when it saves new ones', async () => {
    const { cwd, sender, settle } = await setup();
    mkdirSync(join(cwd, '.sessionhub/ci-logs/acme/widgets/5-0000000'), { recursive: true });
    await settle({ 5: ciRead(failing) });
    await sender.run();
    expect(existsSync(join(cwd, '.sessionhub/ci-logs/acme/widgets/5-0000000'))).toBe(false);
    expect(existsSync(join(cwd, '.sessionhub/ci-logs/acme/widgets/5-3f2a9c1'))).toBe(true);
  });

  it('removes the logs of older commits when a newer commit passes', async () => {
    const { cwd, sender, settle } = await setup();
    mkdirSync(join(cwd, '.sessionhub/ci-logs/acme/widgets/5-0000000'), { recursive: true });
    await settle({ 5: ciRead(passing) });
    await sender.run();
    expect(existsSync(join(cwd, '.sessionhub/ci-logs/acme/widgets/5-0000000'))).toBe(false);
  });

  it('removes the logs of a pull request that merges while CI results are off', async () => {
    const { cwd, settings, sender, settle } = await setup();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    settings.reviews.ciResults = false;
    await settle({ 5: ciRead(failing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    expect(existsSync(join(cwd, '.sessionhub/ci-logs/acme/widgets/5-3f2a9c1'))).toBe(false);
  });

  it('puts the results of two pull requests of one session in one message', async () => {
    const { sender, settle, typed } = await setup([5, 6]);
    await settle({ 5: ciRead(failing), 6: ciRead(failing, 'abcdef01') });
    await sender.run();
    expect(typed().match(/CI results: /g)).toHaveLength(1);
    expect(typed()).toContain('CI results: 2 results on acme/widgets #5, acme/widgets #6.');
  });

  it('keeps a result due while the agent of the session does not run', async () => {
    const { store, terminals, sender, settle, typed } = await setup();
    terminals.alive.clear();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    expect(typed()).toBe('');
    expect(store.ciResult(key(5))?.status).toBe('due');
  });

  it('keeps a pass through a permission prompt and sends it once with a review reminder', async () => {
    const { store, sender, settle, typed } = await setup([5], {
      state: 'needs_you',
      attention: 'Allow?',
      attentionKind: 'permission',
    });
    await settle({ 5: ciRead(passing) });
    await sender.run();
    expect(typed()).toBe('');
    expect(store.ciResult(key(5))?.status).toBe('due');
    store.updateSession('A', { attention: 'New comment on #5', attentionKind: 'review' });
    await sender.run();
    await sender.run();
    expect(typed().match(/All 2 checks passed/g)).toHaveLength(1);
    await vi.waitFor(() => expect(store.ciResult(key(5))?.status).toBe('sent'), 3000);
  });

  it('sends a pass to a session that waits on outside work', async () => {
    const { store, sender, settle, typed, activity } = await setup([5], {
      state: 'waiting',
      waitingSince: Date.now(),
    });
    await settle({ 5: ciRead(passing) });
    await sender.run();
    expect(typed()).toContain(
      '[sessionhub checks · acme/widgets #5 · 3f2a9c1] All 2 checks passed.',
    );
    await vi.waitFor(() => expect(store.ciResult(key(5))?.status).toBe('sent'), 3000);
    expect(activity()).toContain('Told the agent: checks passed on #5');
  });

  it('types nothing for a session that was archived while its result was due', async () => {
    const { store, sender, settle, typed } = await setup();
    await settle({ 5: ciRead(failing) });
    store.updateSession('A', { state: 'archived' });
    await sender.run();
    expect(typed()).toBe('');
    expect(store.ciResult(key(5))?.status).toBe('dropped');
  });

  it('sends nothing while CI results are off, and drops what is due', async () => {
    const { store, settings, sender, settle, typed } = await setup();
    await settle({ 5: ciRead(failing) });
    settings.reviews.ciResults = false;
    await sender.run();
    expect(typed()).toBe('');
    expect(store.ciResult(key(5))?.status).toBe('dropped');
  });

  it('drops the results found when CI results are turned on, and types none', async () => {
    const { store, settings, sender, settle, typed } = await setup();
    settings.reviews.ciResults = false;
    await sender.run();
    await settle({ 5: ciRead(failing) });
    settings.reviews.ciResults = true;
    await sender.run();
    expect(typed()).toBe('');
    expect(store.ciResult(key(5))?.status).toBe('dropped');
  });

  it('removes the saved logs of a pull request once it merges', async () => {
    const { cwd, sender, settle } = await setup();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    await settle({ 5: ciRead(failing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    expect(existsSync(join(cwd, '.sessionhub/ci-logs/acme/widgets/5-3f2a9c1'))).toBe(false);
    mkdirSync(join(cwd, '.sessionhub/ci-logs/acme/widgets/5-3f2a9c1'), { recursive: true });
    await sender.run();
    expect(existsSync(join(cwd, '.sessionhub/ci-logs/acme/widgets/5-3f2a9c1'))).toBe(true);
  });
});

describe('CiSender hook notes', () => {
  /** The session A, whose agent works on a turn. */
  const working = () => setup([5], { state: 'working' });

  it('types nothing to a working agent, and gives a failure once to the hook after a tool', async () => {
    const { store, sender, settle, typed, activity, settings } = await working();
    settings.reviews.ciInstructions = 'Grep the log.';
    await settle({ 5: ciRead(failing) });
    await sender.run();
    expect(typed()).toBe('');
    const note = sender.take('A');
    expect(note).toContain('[sessionhub checks · acme/widgets #5 · 3f2a9c1] 1 of 2 checks failed:');
    expect(note).toContain('log: .sessionhub/ci-logs/acme/widgets/5-3f2a9c1/lint.log (12 B)');
    expect(note).toMatch(/The owner's instructions:\W+Grep the log\.\W*$/);
    expect(store.ciResult(key(5))?.status).toBe('sent');
    expect(activity()).toContain('Told the agent: 1 check failed on #5');
    expect(sender.take('A')).toBeNull();
  });

  it('gives a failure to the hook and does not type it while the owner wants results at once', async () => {
    const { sender, settle, typed, settings } = await working();
    settings.reviews.sendWhen = 'now';
    await settle({ 5: ciRead(failing) });
    await sender.run();
    expect(typed()).toBe('');
    expect(sender.take('A')).toContain('1 of 2 checks failed');
  });

  it('gives a pass to the next hook without typing it again after the turn', async () => {
    const { store, sender, settle, typed } = await working();
    await settle({ 5: ciRead(passing) });
    await sender.run();
    expect(sender.take('A')).toContain('All 2 checks passed.');
    expect(sender.take('A')).toBeNull();
    store.updateSession('A', { state: 'idle' });
    await sender.run();
    expect(typed()).toBe('');
    expect(store.ciResult(key(5))?.status).toBe('sent');
  });

  it('reminds the agent of its question in a note at the end of the turn', async () => {
    const { store, sender, settle } = await setup([5], { state: 'working' });
    await settle({ 5: ciRead(passing) });
    await sender.run();
    store.updateSession('A', {
      state: 'needs_you',
      attention: 'Merge it?',
      attentionKind: 'question',
    });
    const note = sender.take('A');
    expect(note).toContain('All 2 checks passed.');
    expect(note).toContain('still waits for an answer: "Merge it?"');
  });

  it('gives nothing to the hook before the logs of the result are saved', async () => {
    const { store, sender, settle } = await working();
    await settle({ 5: ciRead(failing) });
    expect(sender.take('A')).toBeNull();
    expect(store.ciResult(key(5))?.status).toBe('due');
  });

  it('gives nothing to the hook for a result that a newer push replaced', async () => {
    const { sender, settle } = await working();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    await settle({ 5: ciRead(failing, 'beefcafe00') });
    expect(sender.take('A')).toBeNull();
  });

  it('types a failure that no hook took once the turn ends', async () => {
    const { store, sender, settle, typed } = await working();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    store.updateSession('A', { state: 'idle' });
    await sender.run();
    expect(typed()).toContain('1 of 2 checks failed');
    await vi.waitFor(() => expect(store.ciResult(key(5))?.status).toBe('sent'), 3000);
    expect(sender.take('A')).toBeNull();
  });

  it('removes the logs that a download for the hook saved after the session was archived', async () => {
    const { store, cwd, code, sender, settle } = await working();
    await settle({ 5: ciRead(failing) });
    code.checkLog = async () => {
      store.updateSession('A', { state: 'archived' });
      return 'error: lint\n';
    };
    await sender.run();
    expect(existsSync(join(cwd, '.sessionhub/ci-logs/acme/widgets/5-3f2a9c1'))).toBe(false);
    expect(sender.take('A')).toBeNull();
  });

  it('prepares the message again when a rerun on the same commit fails other checks', async () => {
    const { sender, settle } = await working();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    await settle({ 5: ciRead([run('lint', 'SUCCESS'), run('test', 'FAILURE')]) });
    expect(sender.take('A')).toBeNull();
    await sender.run();
    const note = sender.take('A');
    expect(note).toContain('  test  https://github.com/acme/widgets/actions/runs/1/job/test');
    expect(note).not.toContain('job/lint');
  });

  it('keeps a failure for the hooks of a turn that started during its log download', async () => {
    const { store, code, sender, settle, typed, settings } = await setup();
    settings.reviews.sendWhen = 'now';
    await settle({ 5: ciRead(failing) });
    code.checkLog = async () => {
      store.updateSession('A', { state: 'working' });
      return 'error: lint\n';
    };
    await sender.run();
    expect(typed()).toBe('');
    expect(store.ciResult(key(5))?.status).toBe('due');
    expect(sender.take('A')).toContain('1 of 2 checks failed');
  });

  it('gives nothing to a late hook of an agent that stopped, and keeps the result due', async () => {
    const { store, terminals, sender, settle } = await working();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    terminals.alive.delete('term-A');
    expect(sender.take('A')).toBeNull();
    expect(store.ciResult(key(5))?.status).toBe('due');
  });

  it('types nothing into a held session until it is released', async () => {
    const { store, sender, settle, typed } = await setup();
    await settle({ 5: ciRead(failing) });
    sender.hold('A');
    await sender.run();
    expect(typed()).toBe('');
    expect(store.ciResult(key(5))?.status).toBe('due');
    sender.release('A');
    await sender.run();
    expect(typed()).toContain('1 of 2 checks failed');
  });

  it('keeps a pass of a held idle session due until it is released', async () => {
    const { store, sender, settle } = await setup();
    await settle({ 5: ciRead(passing) });
    sender.hold('A');
    await sender.run();
    expect(store.ciResult(key(5))?.status).toBe('due');
    sender.release('A');
    await sender.run();
    await vi.waitFor(() => expect(store.ciResult(key(5))?.status).toBe('sent'), 3000);
  });

  it('gives nothing to the hook while CI results are off', async () => {
    const { sender, settle, settings } = await working();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    settings.reviews.ciResults = false;
    expect(sender.take('A')).toBeNull();
  });
});

it('gives each Gemini CI result its own delivery ID for independent refreshes', async () => {
  const { sessions, settle, sender } = await setup([5, 6]);
  vi.spyOn(sessions.gemini, 'ownsSession').mockReturnValue(true);
  const deliver = vi.spyOn(sessions, 'deliverToAgent').mockResolvedValue(false);
  await settle({ 5: ciRead(passing), 6: ciRead(passing) });
  await sender.run();
  expect(deliver.mock.calls[0]![2].ciResult?.key).toBe(key(5));
  expect(deliver.mock.calls[0]![1]).toContain('1 result on');
});

it('downloads each failed check log once across separate Gemini deliveries', async () => {
  const { code, sessions, sender, settle } = await setup([5, 6, 7]);
  code.logs.set('5', 'build failed');
  code.logs.set('6', 'format failed');
  vi.spyOn(sessions.gemini, 'ownsSession').mockReturnValue(true);
  const deliver = vi
    .spyOn(sessions, 'deliverToAgent')
    .mockImplementation(async (_, _text, options) => {
      if (!options.ready?.()) return false;
      options.onSubmitted?.();
      return true;
    });
  await settle({
    5: ciRead(failing),
    6: ciRead([run('build', 'FAILURE')]),
    7: ciRead([run('format', 'FAILURE')]),
  });
  await sender.run();
  await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(3));
  sender.stop();
  expect(deliver.mock.calls.map((call) => call[2].ciResult?.key).sort()).toEqual([
    key(5),
    key(6),
    key(7),
  ]);
  expect(code.logReads.sort()).toEqual(['4', '5', '6']);
});

it('keeps Gemini results due until the first hook after restart', async () => {
  const { sessions, store, settle, sender } = await setup([5], {
    agent: 'gemini',
    hooksSeen: false,
    agentSessionId: 'original',
    needsReopen: true,
  });
  const owns = vi.spyOn(sessions.gemini, 'ownsSession').mockReturnValue(false);
  const deliver = vi.spyOn(sessions, 'deliverToAgent').mockResolvedValue(false);
  await settle({ 5: ciRead(passing) });
  await sender.run();
  expect(store.ciResult(key(5))?.status).toBe('due');
  owns.mockReturnValue(true);
  store.updateSession('A', { needsReopen: false });
  await sender.run();
  expect(store.ciResult(key(5))?.status).toBe('due');
  expect(deliver).not.toHaveBeenCalled();
  store.updateSession('A', { hooksSeen: true });
  await sender.run();
  expect(deliver).toHaveBeenCalledOnce();
});

it('alerts the owner about an oversized Gemini result and sends the next PR', async () => {
  const { sessions, store, settle, sender, activity, code } = await setup([5, 6]);
  vi.spyOn(code, 'checkLog').mockResolvedValue('lint failed');
  vi.spyOn(sessions.gemini, 'ownsSession').mockReturnValue(true);
  const deliver = vi.spyOn(sessions, 'deliverToAgent').mockResolvedValue(false);
  const failed = Array.from({ length: 80 }, (_, i) =>
    run('lint-' + i, 'FAILURE', 'job-' + i + 'a'.repeat(1400)),
  );
  await settle({ 5: ciRead(failed), 6: ciRead(passing) });
  await sender.run();
  expect(store.ciResult(key(5))?.status).toBe('dropped');
  expect(activity().some((line) => line.includes('#5') && line.includes('too long'))).toBe(true);
  expect(store.getSession('A')?.state).toBe('needs_you');
  expect(deliver.mock.calls.map((call) => call[2].ciResult?.key)).toEqual([key(6)]);
});

it.each([false, true])(
  'matches a Gemini acknowledgment when a poll reports the PR missing (rerun %s)',
  async (rerun) => {
    const { sessions, store, settle, sender, reviews, code } = await setup();
    vi.spyOn(sessions.gemini, 'ownsSession').mockReturnValue(true);
    const ack = Promise.withResolvers<boolean>();
    const deliver = vi.spyOn(sessions, 'deliverToAgent').mockReturnValue(ack.promise);
    await settle({ 5: ciRead(passing) });
    await sender.run();
    const delivery = deliver.mock.calls[0]![2];
    expect(delivery.ready?.()).toBe(true);
    const checks = rerun ? [run('lint', 'SUCCESS', 'lint-2'), run('test', 'SUCCESS')] : passing;
    if (rerun) await settle({ 5: ciRead(checks) });
    code.answer = () => 'missing';
    await reviews.poll(true);
    expect(reviews.ciDue()).toEqual([]);
    delivery.onSubmitted?.();
    sender.stop();
    ack.resolve(true);
    await settle({ 5: ciRead(checks) });
    expect(store.ciResult(key(5))?.status).toBe(rerun ? 'due' : 'sent');
    expect(reviews.ciDue()).toHaveLength(rerun ? 1 : 0);
  },
);

it.each(['reopens', 'changes owners'])(
  'retires a queued Gemini closure notice when the PR %s',
  async (change) => {
    const { sessions, store, settle, sender } = await setup();
    vi.spyOn(sessions.gemini, 'ownsSession').mockReturnValue(true);
    const ack = Promise.withResolvers<boolean>();
    const deliver = vi.spyOn(sessions, 'deliverToAgent').mockReturnValue(ack.promise);
    await settle({ 5: ciRead([]) });
    await settle({ 5: ciRead([], '3f2a9c1d0e', 'CLOSED') });
    await sender.run();
    const [notice] = deliver.mock.calls;
    expect(notice?.[1]).toContain('#5 was closed');
    expect(notice?.[2].ready?.()).toBe(true);
    if (change === 'reopens') await settle({ 5: ciRead([]) });
    else {
      store.insertSession(sessionRecord({ id: 'B' }));
      store.addArtifact('B', { kind: 'pr', title: '#5', url: url(5) });
    }
    expect(notice?.[2].ready?.()).toBe(false);
    ack.resolve(false);
    await Promise.resolve();
    await sender.run();
    expect(deliver).toHaveBeenCalledOnce();
    sender.stop();
  },
);

it('holds a queued Gemini closure notice until the missing PR is readable again', async () => {
  const { sessions, settle, sender, reviews, code } = await setup();
  vi.spyOn(sessions.gemini, 'ownsSession').mockReturnValue(true);
  const ack = Promise.withResolvers<boolean>();
  const next = Promise.withResolvers<boolean>();
  const deliver = vi
    .spyOn(sessions, 'deliverToAgent')
    .mockReturnValueOnce(ack.promise)
    .mockReturnValue(next.promise);
  const closed = ciRead([], '3f2a9c1d0e', 'CLOSED');
  await settle({ 5: ciRead([]) });
  await settle({ 5: closed });
  await sender.run();
  const notice = deliver.mock.calls[0]![2];
  expect(notice.ready?.()).toBe(true);
  code.answer = () => 'missing';
  await reviews.poll(true);
  expect(notice.ready?.()).toBe(false);
  ack.resolve(false);
  await Promise.resolve();
  await sender.run();
  expect(deliver).toHaveBeenCalledOnce();
  await settle({ 5: closed });
  await sender.run();
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(deliver.mock.calls[1]![2].ready?.()).toBe(true);
  next.resolve(true);
  sender.stop();
});
