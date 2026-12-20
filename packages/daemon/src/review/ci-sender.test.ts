import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { defaultConfig, type Config } from '@sessionhub/protocol';
import { FakeCodeHost, issueRead, prRead } from '../../test/fake-code-host.ts';
import { memoryStore, quietNotifier, reviewRecord, sessionRecord } from '../../test/helpers.ts';
import { HostRegistry } from '../hosts/registry.ts';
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
  state: 'OPEN' | 'MERGED' = 'OPEN',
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
  const sessions = new SessionService({
    store,
    host: terminals as unknown as TerminalHost,
    notifier,
    config,
  });
  const hosts = new HostRegistry([code]);
  const reviews = new ReviewService({ store, notifier, config, hosts });
  const sender = new CiSender({ store, reviews, sessions, notifier, config, hosts });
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
    settle,
    typed,
    activity,
  };
}

describe('ciDelivery', () => {
  const session = (
    state: SessionRecord['state'],
    attentionKind: SessionRecord['attentionKind'] = null,
  ) => sessionRecord({ state, attentionKind, hooksSeen: true });

  it('sends a failure to a session that takes input', () => {
    expect(ciDelivery(session('idle'), 'failed', 'idle')).toBe('send');
    expect(ciDelivery(session('waiting'), 'failed', 'idle')).toBe('send');
    expect(ciDelivery(session('needs_you', 'review'), 'failed', 'idle')).toBe('send');
    expect(ciDelivery(session('needs_you', 'overdue'), 'failed', 'idle')).toBe('send');
    expect(ciDelivery(session('needs_you', 'question'), 'failed', 'idle')).toBe('send');
    expect(ciDelivery(session('needs_you', 'checkout'), 'failed', 'idle')).toBe('send');
    expect(ciDelivery(session('working'), 'failed', 'now')).toBe('send');
  });

  it('keeps a failure for a session that works or shows a dialog', () => {
    expect(ciDelivery(session('working'), 'failed', 'idle')).toBe('keep');
    expect(ciDelivery(session('needs_you', 'permission'), 'failed', 'idle')).toBe('keep');
    expect(ciDelivery(session('needs_you', null), 'failed', 'now')).toBe('keep');
  });

  it('sends a pass to a session that waits on outside work or on an answer', () => {
    expect(ciDelivery(session('waiting'), 'passed', 'idle')).toBe('send');
    expect(ciDelivery(session('needs_you', 'overdue'), 'passed', 'now')).toBe('send');
    expect(ciDelivery(session('needs_you', 'question'), 'passed', 'idle')).toBe('send');
  });

  it('keeps a pass until the turn that runs ends', () => {
    expect(ciDelivery(session('working'), 'passed', 'now')).toBe('keep');
    expect(ciDelivery(session('needs_you', 'permission'), 'passed', 'idle')).toBe('keep');
    expect(ciDelivery(session('needs_you', null), 'passed', 'idle')).toBe('keep');
    expect(ciDelivery(session('needs_you', 'checkout'), 'passed', 'idle')).toBe('keep');
  });

  it('drops a pass for a session that waits for nothing', () => {
    expect(ciDelivery(session('idle'), 'passed', 'idle')).toBe('drop');
    expect(ciDelivery(session('needs_you', 'review'), 'passed', 'idle')).toBe('drop');
  });

  it('drops every result for an ended or archived session', () => {
    for (const outcome of ['passed', 'failed'] as const) {
      expect(ciDelivery(session('ended'), outcome, 'now')).toBe('drop');
      expect(ciDelivery(session('archived'), outcome, 'now')).toBe('drop');
    }
  });
});

describe('CiSender', () => {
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
    expect(store.ciResult(key(5))?.status).toBe('sent');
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
      expect(store.ciResult(key(5))?.status).toBe('sent');
    },
  );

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

  it('sends each result once', async () => {
    const { sender, settle, typed } = await setup();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    const sent = typed();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    expect(typed()).toBe(sent);
  });

  it('sends a rerun that ends the same way as the result before it', async () => {
    const { sender, settle, typed } = await setup();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    const before = typed().length;
    await settle({ 5: ciRead([run('lint', null)]) });
    await settle({ 5: ciRead(failing) });
    await sender.run();
    await vi.waitFor(() => expect(typed().slice(before)).toContain('1 of 2 checks failed'));
  });

  it('sends a rerun that started and ended the same way between two reads', async () => {
    const { store, sender, settle, typed, code, reviews } = await setup();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    const before = typed().length;
    const rerun = ciRead([run('lint', 'FAILURE', 'lint-2'), run('test', 'SUCCESS')]);
    code.answer = (ref) => (ref.kind === 'pr' ? rerun : issueRead());
    await reviews.poll(true);
    // One read alone can miss a check that registers late.
    expect(store.ciResult(key(5))).toBeNull();
    await reviews.poll(true);
    await sender.run();
    await vi.waitFor(() => expect(typed().slice(before)).toContain('1 of 2 checks failed'));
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
    const { store, sender, settle, typed, activity } = await setup();
    await settle({ 5: ciRead(passing) });
    await sender.run();
    store.updateSession('A', { state: 'waiting', attention: 'auto-merge of #5' });
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    await sender.run();
    expect(typed().match(/acme\/widgets #5 was merged\./g)).toHaveLength(1);
    await vi.waitFor(() => expect(activity()).toContain('Told the agent: #5 was merged'), 3000);
  });

  it('tells a working session about a merge only when its turn ends with a wait', async () => {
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

  it('does not wake an idle session about a merge', async () => {
    const { store, sender, settle, typed } = await setup();
    await settle({ 5: ciRead(passing) });
    await settle({ 5: ciRead(passing, '3f2a9c1d0e', 'MERGED') });
    await sender.run();
    store.updateSession('A', { state: 'waiting', attention: 'something else' });
    await sender.run();
    expect(typed()).toBe('');
  });

  it('removes the saved logs of older commits of the pull request when it saves new ones', async () => {
    const { cwd, sender, settle } = await setup();
    mkdirSync(join(cwd, '.sessionhub/ci-logs/acme/widgets/5-0000000'), { recursive: true });
    await settle({ 5: ciRead(failing) });
    await sender.run();
    expect(existsSync(join(cwd, '.sessionhub/ci-logs/acme/widgets/5-0000000'))).toBe(false);
    expect(existsSync(join(cwd, '.sessionhub/ci-logs/acme/widgets/5-3f2a9c1'))).toBe(true);
  });

  it('removes the logs of older commits when it drops a pass on a newer one', async () => {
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

  it('drops a pass for an idle session without typing it', async () => {
    const { store, sender, settle, typed } = await setup();
    await settle({ 5: ciRead(passing) });
    await sender.run();
    expect(typed()).toBe('');
    expect(store.ciResult(key(5))?.status).toBe('dropped');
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
    expect(store.ciResult(key(5))?.status).toBe('sent');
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

  it('records the results found when CI results are turned on as sent, and types none', async () => {
    const { store, settings, sender, settle, typed } = await setup();
    settings.reviews.ciResults = false;
    await sender.run();
    await settle({ 5: ciRead(failing) });
    settings.reviews.ciResults = true;
    await sender.run();
    expect(typed()).toBe('');
    expect(store.ciResult(key(5))?.status).toBe('sent');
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
    const note = sender.take('A', 'tool', false);
    expect(note).toContain('[sessionhub checks · acme/widgets #5 · 3f2a9c1] 1 of 2 checks failed:');
    expect(note).toContain('log: .sessionhub/ci-logs/acme/widgets/5-3f2a9c1/lint.log (12 B)');
    expect(note).toMatch(/The owner's instructions:\W+Grep the log\.\W*$/);
    expect(store.ciResult(key(5))?.status).toBe('sent');
    expect(activity()).toContain('Told the agent: 1 check failed on #5');
    expect(sender.take('A', 'tool', false)).toBeNull();
  });

  it('gives a failure to the hook and does not type it while the owner wants results at once', async () => {
    const { sender, settle, typed, settings } = await working();
    settings.reviews.sendWhen = 'now';
    await settle({ 5: ciRead(failing) });
    await sender.run();
    expect(typed()).toBe('');
    expect(sender.take('A', 'tool', false)).toContain('1 of 2 checks failed');
  });

  it('gives a pass only at the end of a turn that waits on outside work', async () => {
    const { store, sender, settle } = await working();
    await settle({ 5: ciRead(passing) });
    await sender.run();
    expect(sender.take('A', 'tool', false)).toBeNull();
    expect(sender.take('A', 'stop', false)).toBeNull();
    expect(store.ciResult(key(5))?.status).toBe('due');
    expect(sender.take('A', 'stop', true)).toContain('All 2 checks passed.');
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
    const note = sender.take('A', 'stop', true);
    expect(note).toContain('All 2 checks passed.');
    expect(note).toContain('still waits for an answer: "Merge it?"');
  });

  it('gives nothing to the hook before the logs of the result are saved', async () => {
    const { store, sender, settle } = await working();
    await settle({ 5: ciRead(failing) });
    expect(sender.take('A', 'tool', false)).toBeNull();
    expect(store.ciResult(key(5))?.status).toBe('due');
  });

  it('gives nothing to the hook for a result that a newer push replaced', async () => {
    const { sender, settle } = await working();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    await settle({ 5: ciRead(failing, 'beefcafe00') });
    expect(sender.take('A', 'tool', false)).toBeNull();
  });

  it('types a failure that no hook took once the turn ends', async () => {
    const { store, sender, settle, typed } = await working();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    store.updateSession('A', { state: 'idle' });
    await sender.run();
    expect(typed()).toContain('1 of 2 checks failed');
    expect(store.ciResult(key(5))?.status).toBe('sent');
    expect(sender.take('A', 'tool', false)).toBeNull();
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
    expect(sender.take('A', 'tool', false)).toBeNull();
  });

  it('prepares the message again when a rerun on the same commit fails other checks', async () => {
    const { sender, settle } = await working();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    await settle({ 5: ciRead([run('lint', 'SUCCESS'), run('test', 'FAILURE')]) });
    expect(sender.take('A', 'tool', false)).toBeNull();
    await sender.run();
    const note = sender.take('A', 'tool', false);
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
    expect(sender.take('A', 'tool', false)).toContain('1 of 2 checks failed');
  });

  it('gives nothing to a late hook of an agent that stopped, and keeps the result due', async () => {
    const { store, terminals, sender, settle } = await working();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    terminals.alive.delete('term-A');
    expect(sender.take('A', 'stop', false)).toBeNull();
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
    expect(store.ciResult(key(5))?.status).toBe('dropped');
  });

  it('gives nothing to the hook while CI results are off', async () => {
    const { sender, settle, settings } = await working();
    await settle({ 5: ciRead(failing) });
    await sender.run();
    settings.reviews.ciResults = false;
    expect(sender.take('A', 'tool', false)).toBeNull();
  });
});
