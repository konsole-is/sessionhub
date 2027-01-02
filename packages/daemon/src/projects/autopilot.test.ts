import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultConfig, type PlanChange } from '@sessionhub/protocol';
import { fakeAgentCommand, memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { TurnReports } from '../agents/turn-reports.ts';
import { TerminalHost } from '../pty/terminal-host.ts';
import { SessionService } from '../sessions/session-service.ts';
import { Autopilot, readyGroups } from './autopilot.ts';
import { ChangeNotes } from './change-notes.ts';
import { ProjectService } from './project-service.ts';

const app = { sessionId: null, confirmed: [] };
const settle = async () => {
  await setImmediate();
  await setImmediate();
  await setImmediate();
};

function setup() {
  const store = memoryStore();
  const notifier = quietNotifier();
  const profile = { command: fakeAgentCommand, resume: null };
  const config = () => ({
    ...defaultConfig(),
    agents: { fake: profile },
    defaultAgent: 'fake',
  });
  const host = new TerminalHost();
  const sessions = new SessionService({
    store,
    notifier,
    host,
    config,
    projectWakes: (): Autopilot => autopilot,
  });
  const projects = new ProjectService({
    store,
    sessions,
    identity: { memberId: 'owner', deviceSeed: Buffer.alloc(32), devicePublicKey: '00' },
    notify: (topic) => notifier.changed(topic),
  });
  sessions.setProjects(projects);
  const { id: projectId } = projects.create({ name: 'Parser' });
  const view = () => projects.get(projectId);
  const set = (enabled: boolean, limit = 2) =>
    projects.setAutopilot({ projectId, enabled, limit, prompt: null });
  const repo = (path: string, replaces?: string) =>
    projects.request(projectId, { kind: 'addRepository', path, replaces, name: 'parser' }, app);
  const plan = (...changes: PlanChange[]) => projects.changePlan({ projectId, changes });
  plan(
    ...['Docs', 'Parser', 'Examples', 'Later', 'Tests'].reverse().map((title): PlanChange => ({
      kind: 'add',
      title,
      sessionId: null,
      after: null,
    })),
  );
  const [docs, parser, examples, later, tests] = view().steps.map((step) => step.id) as [
    string,
    string,
    string,
    string,
    string,
  ];
  const declare = (
    stepId: string,
    repository: string | null = null,
    waitsFor: string[] = [],
  ): PlanChange => ({ kind: 'declare', stepId, repository, waitsFor });
  const turns = new TurnReports({
    store,
    roots: async () => [],
    covered: () => new Set(),
    linkedTests: () => new Set(),
  });
  const stopping = new Set<string>();
  const retryNotes = vi.fn<() => void>();
  const autopilot = new Autopilot({
    projects,
    sessions,
    store,
    notifier,
    turns,
    config,
    pendingStop: (id) => stopping.has(id),
    retryNotes,
  });
  return {
    profile,
    autopilot,
    retryNotes,
    host,
    store,
    notifier,
    projects,
    sessions,
    turns,
    stopping,
    projectId,
    set,
    view,
    repo,
    plan,
    declare,
    docs,
    parser,
    examples,
    later,
    tests,
  };
}

describe('project autopilot', () => {
  let context: ReturnType<typeof setup>;

  beforeEach(() => {
    context = setup();
  });

  afterEach(async () => {
    vi.useRealTimers();
    context.sessions.beginStop();
    await context.autopilot.stop();
    await context.projects.stop();
    context.store.db.close();
  });

  it('does not start on an incomplete plan, without a destination, or without owner opt-in', async () => {
    const { sessions, repo, set, plan, declare, parser, autopilot } = context;
    const starts = vi.spyOn(sessions, 'create').mockRejectedValue(new Error('Unexpected start'));
    autopilot.start();
    set(true);
    await settle();
    plan(declare(parser));
    await settle();
    set(false);
    repo('/a');
    await settle();
    expect(starts).not.toHaveBeenCalled();
  });

  it.each([
    { command: 'codex -- "Check the parser."' },
    { command: 'codex resume --last' },
    { command: 'codex fork 123' },
    { command: 'codex -p fork resume --last' },
    { command: 'codex exec --json resume --last' },
    { command: 'claude --name resume --continue' },
    { command: 'claude -cp' },
    { command: `bash -lc 'exec codex "$@"' -- fork --last` },
    { command: 'eval "$(mise activate bash)" && codex fork --last' },
    { command: 'claude --continue' },
    { command: 'npx -y @anthropic-ai/claude-code --continue --fork-session' },
    { command: 'npx -y @openai/codex fork --last' },
    { command: 'npx -y @anthropic-ai/claude-code@latest -r previous' },
    { command: 'claude -r previous' },
    { command: 'agy --server --conversation previous' },
    { command: 'claude', prompt: '--continue --fork-session -- {prompt}' },
    { command: 'codex', defaultModel: 'test', model: 'resume --last --model {model}' },
  ])('requires a fresh task and conversation for a reviewer using %o', async (settings) => {
    const { profile, sessions } = context;
    Object.assign(profile, settings);
    await expect(
      sessions.create(
        { cwd: '/missing-review-checkout', prompt: 'Review decision 001.' },
        'owner',
        { decisionReview: { current: () => true, onFailure: () => {} } },
      ),
    ).rejects.toThrow(/remove the task|fresh conversation/i);
  });

  it.each([
    'claude --name resume',
    'codex -p fork',
    'codex --profile resume --search',
    'npx -y @anthropic-ai/claude-code --name fork',
    'npx -y @openai/codex -p resume',
  ])(
    'starts a fresh reviewer when an option value looks like a subcommand in %s',
    async (command) => {
      const { host, sessions, profile } = context;
      profile.command = command;
      vi.spyOn(host, 'spawn').mockImplementation(() => {});
      vi.spyOn(host, 'waitForOutput').mockResolvedValue(undefined);
      vi.spyOn(host, 'isAlive').mockReturnValue(true);
      const write = vi.spyOn(host, 'write');
      await sessions.create({ cwd: tmpdir(), prompt: 'Review decision 001.' }, 'owner', {
        decisionReview: { current: () => true, onFailure: () => {} },
      });
      expect(write).toHaveBeenCalledWith(expect.any(String), expect.stringContaining(command));
    },
  );

  it.each([
    'claude -- "--print"',
    'claude "Explain -p"',
    'claude --append-system-prompt "-p"',
    'codex -p daily',
    'codex -p review',
    'codex -- exec',
    'codex resume --last review',
  ])('offers a delegated wait for an interactive launch using %s', (command) => {
    const { projects, sessions } = context;
    vi.spyOn(sessions, 'launchOf').mockReturnValue({ command, hasMessageRule: true });
    expect(projects.reviews.canWait(sessionRecord({ hooksSeen: true }))).toBe(true);
  });

  it.each([
    'owner verdict',
    'timeout',
    'manual start',
    'failed launch',
    'missing hooks',
    'one-shot Claude',
    'archive retry',
    'end turn before archive',
  ])('respects a single session slot during decision review after %s', async (cause) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { projects, projectId, store, autopilot, sessions, profile } = context;
    if (cause === 'one-shot Claude') profile.command = 'claude -p';
    store.insertSession(
      sessionRecord({
        id: 'writer',
        agent: 'fake',
        state: 'working',
        hooksSeen: cause !== 'missing hooks',
      }),
    );
    projects.addSession(projectId, 'writer');
    projects.review(projectId, {
      kind: 'publish',
      requestId: 'begin',
      summary: 'API',
      sections: [{ id: 'api', title: 'API', notes: '', body: 'v1', global: true }],
      links: [],
      steps: [],
      phases: [],
    });
    const sectionId = projects.get(projectId).design!.sections[0]!.id;
    const create = vi
      .spyOn(sessions, 'create')
      .mockImplementation(async (_params, _by, options) => {
        const agent = sessionRecord({ id: 'reviewer', state: 'working', hooksSeen: true });
        store.insertSession(agent);
        await options!.beforeLaunch!(agent);
        return agent;
      });
    autopilot.start();
    projects.setAutopilot({
      projectId,
      enabled: true,
      limit: 1,
      prompt: null,
      decisionMode: 'delegated',
    });
    const { id } = projects.review(
      projectId,
      {
        kind: 'propose',
        proposal: {
          title: 'Upgrade',
          reason: 'Add fields',
          alternatives: 'v1',
          consequences: 'Update callers',
          plan: [],
          links: [],
          sections: [
            { sectionId, baseRevision: 1, title: 'API', notes: '', body: 'v2', global: true },
          ],
        },
      },
      'writer',
    )!;
    await settle();
    expect(create).not.toHaveBeenCalled();
    if (cause === 'missing hooks' || cause === 'one-shot Claude') {
      expect(projects.waiting([projectId])[0]?.waiting).toEqual([
        { kind: 'decision', decisionId: id, revision: 1 },
      ]);
      return;
    }
    store.updateSession('writer', { state: 'idle' });
    autopilot.wake();
    await settle();
    expect(create).toHaveBeenCalledOnce();
    const archive = vi.spyOn(sessions, 'archive').mockResolvedValue(undefined);
    const launch = create.mock.calls[0]![2]!;
    expect(launch.decisionReview?.current()).toBe(true);
    if (cause === 'failed launch') {
      launch.decisionReview?.onFailure();
      expect(projects.startingSessions(projectId)).toBe(0);
      expect(projects.waiting([projectId])[0]?.waiting).toEqual([
        { kind: 'decision', decisionId: id, revision: 1 },
      ]);
      return;
    }
    if (cause === 'archive retry' || cause === 'end turn before archive') {
      archive.mockRejectedValueOnce(new Error('Cannot confirm stop'));
      if (cause === 'end turn before archive') {
        projects.reviews.end('reviewer');
        await settle();
      } else await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(projects.startingSessions(projectId)).toBe(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(archive).toHaveBeenCalledTimes(2);
      expect(projects.startingSessions(projectId)).toBe(0);
      return;
    }
    if (cause === 'manual start') {
      store.updateSession('writer', { state: 'working' });
      expect(launch.decisionReview?.current()).toBe(false);
      expect(projects.get(projectId).design?.decisions[0]?.reviewing).toBe(true);
      expect(projects.startingSessions(projectId)).toBe(0);
      return;
    }
    if (cause === 'timeout') vi.advanceTimersByTime(10 * 60_000);
    else projects.review(projectId, { kind: 'reject', decisionId: id, revision: 1 });
    expect(launch.decisionReview?.current()).toBe(false);
    expect(projects.reviews.of('reviewer')).toBeUndefined();
    expect(autopilot.canWake(store.getSession('writer')!)).toBe(false);
    projects.discussionEnded('reviewer');
    await settle();
    expect(autopilot.canWake(store.getSession('writer')!)).toBe(true);
  });

  it('keeps a delegated wait tied to the original project when two decisions share a number', async () => {
    const { store, projects, projectId, turns, autopilot, sessions } = context;
    store.insertSession(
      sessionRecord({ id: 'writer', state: 'waiting', hooksSeen: true, attention: 'Review' }),
    );
    const submit = (id: string, decisionMode: 'delegated' | 'autonomous') => {
      projects.addSession(id, 'writer');
      projects.review(id, {
        kind: 'publish',
        requestId: 'first',
        summary: 'API',
        sections: [{ id: 'api', title: 'API', body: 'v1', global: true, notes: '' }],
        links: [],
        steps: [],
        phases: [],
      });
      projects.setAutopilot({ projectId: id, enabled: true, limit: 1, decisionMode, prompt: null });
      const sectionId = projects.get(id).design!.sections[0]!.id;
      return projects.review(
        id,
        {
          kind: 'propose',
          proposal: {
            title: 'Upgrade',
            reason: 'Add fields',
            alternatives: 'v1',
            consequences: 'Update callers',
            plan: [],
            links: [],
            sections: [
              { sectionId, baseRevision: 1, title: 'API', notes: '', body: 'v2', global: true },
            ],
          },
        },
        'writer',
      )!.id;
    };
    const number = submit(projectId, 'delegated');
    turns.noteCall('writer', 'end_turn', {
      waiting_for: 'external',
      waiting_on: 'Review',
      delegated_decision_id: number,
    });
    await projects.removeSession('writer');
    projects.setAutopilot({ projectId, enabled: false, limit: 1, prompt: null });
    expect(submit(projects.create({ name: 'Other' }).id, 'autonomous')).toBe(number);
    vi.spyOn(sessions, 'refreshAgents').mockResolvedValue(undefined);
    vi.spyOn(sessions, 'agentRunning').mockReturnValue(true);
    vi.spyOn(sessions, 'takesMessage').mockReturnValue(true);
    const deliver = vi.spyOn(sessions, 'deliverToAgent').mockResolvedValue(true);
    autopilot.start();
    await settle();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('archives an interrupted reviewer instead of reopening it on restart', async () => {
    const { store, sessions } = context;
    store.insertSession(sessionRecord({ id: 'reviewer', state: 'working', needsReopen: true }));
    store.setValue('decision-reviewer:reviewer', context.projectId);
    const archive = vi.spyOn(sessions, 'archive').mockResolvedValue(undefined);
    expect(sessions.recoverAfterStart().has('reviewer')).toBe(false);
    expect(store.getSession('reviewer')?.needsReopen).toBe(false);
    expect(archive).toHaveBeenCalledWith('reviewer', 'archive');
  });

  it.each(['retry', 'stop', 'switch'])(
    'handles a failed Gemini reviewer reconnect followed by a %s',
    async (action) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { store, sessions, projects, projectId } = context;
      const reviewer = sessionRecord({
        id: 'reviewer',
        agent: 'gemini',
        agentSessionId: 'original',
        state: 'idle',
        needsReopen: true,
      });
      store.insertSession(reviewer);
      store.setValue('decision-reviewer:reviewer', projectId);
      store.setValue('gemini-conversation:reviewer', 'active');
      sessions.recoverAfterStart();
      const reopen = vi
        .spyOn(sessions, 'reopen')
        .mockRejectedValueOnce(new Error('Client unavailable'))
        .mockResolvedValue(reviewer);
      projects.reviews.detached(reviewer);
      projects.reviews.detached(reviewer);
      await vi.advanceTimersToNextTimerAsync();
      expect(reopen).toHaveBeenCalledTimes(1);
      expect(projects.startingSessions(projectId)).toBe(1);
      if (action === 'stop') {
        store.updateSession(reviewer.id, { state: 'ended' });
        projects.reviews.end(reviewer.id);
      }
      if (action === 'switch') store.updateSession(reviewer.id, { agentSessionId: 'other' });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reopen).toHaveBeenCalledTimes(action === 'retry' ? 2 : 1);
      expect(projects.startingSessions(projectId)).toBe(action === 'stop' ? 0 : 1);
    },
  );

  it('does not reserve a slot again after a Gemini reviewer failed before check-in', () => {
    const { store, sessions, projects, projectId } = context;
    store.insertSession(
      sessionRecord({
        id: 'reviewer',
        agent: 'gemini',
        agentSessionId: null,
        state: 'idle',
        needsReopen: true,
        hooksSeen: false,
      }),
    );
    store.setValue('decision-reviewer:reviewer', projectId);
    store.setValue('gemini-conversation:reviewer', 'active');
    expect(sessions.recoverAfterStart().has('reviewer')).toBe(false);
    expect(projects.startingSessions(projectId)).toBe(0);
    expect(projects.reviews.of('reviewer')).toBeUndefined();
    expect(store.getSession('reviewer')?.needsReopen).toBe(true);
  });

  it('counts a reservation for several steps once against the project limit', async () => {
    const {
      sessions,
      repo,
      set,
      view,
      projects,
      projectId,
      plan,
      declare,
      parser,
      docs,
      tests,
      autopilot,
    } = context;
    const starts = vi.spyOn(sessions, 'create').mockRejectedValue(new Error('No terminal'));
    repo('/a');
    plan(declare(parser), declare(docs), declare(tests));
    const manual = projects.reserveSteps(projectId, [docs, parser], false);
    set(true);
    await settle();
    autopilot.start();
    await settle();
    expect(starts.mock.calls.map(([params]) => params.stepIds)).toEqual([[tests]]);
    expect(view().autopilot!.failures).toEqual([{ stepIds: [tests], message: 'No terminal' }]);
    manual.cancel();
  });

  it('holds a slot during a permission request and frees it for an owner question', async () => {
    const { sessions, store, projects, projectId, repo, set, plan, declare, parser, autopilot } =
      context;
    store.insertSession(
      sessionRecord({
        id: 's',
        state: 'needs_you',
        attentionKind: 'permission',
        attention: 'Allow this?',
      }),
    );
    projects.request(projectId, { kind: 'joinSession', sessionId: 's' }, app);
    const starts = vi.spyOn(sessions, 'create').mockRejectedValue(new Error('No terminal'));
    repo('/a');
    plan(declare(parser));
    set(true, 1);
    autopilot.start();
    await settle();
    expect(starts).not.toHaveBeenCalled();
    store.updateSession('s', { attentionKind: 'question', attention: 'Which file?' });
    autopilot.wake();
    await settle();
    expect(starts).toHaveBeenCalledOnce();
  });

  it('holds a slot while a Stop can still return a session to work', async () => {
    const {
      sessions,
      store,
      projects,
      projectId,
      stopping,
      repo,
      set,
      plan,
      declare,
      parser,
      autopilot,
    } = context;
    store.insertSession(sessionRecord({ id: 's', state: 'idle' }));
    projects.request(projectId, { kind: 'joinSession', sessionId: 's' }, app);
    const starts = vi.spyOn(sessions, 'create').mockRejectedValue(new Error('No terminal'));
    repo('/a');
    plan(declare(parser));
    set(true, 1);
    stopping.add('s');
    autopilot.start();
    await settle();
    expect(starts).not.toHaveBeenCalled();
    store.updateSession('s', { state: 'working' });
    stopping.delete('s');
    autopilot.wake();
    await settle();
    expect(starts).not.toHaveBeenCalled();
    store.updateSession('s', { state: 'idle' });
    autopilot.wake();
    await settle();
    expect(starts).toHaveBeenCalledOnce();
  });

  it('groups only ready steps with the same destination in plan order', () => {
    const {
      projects,
      projectId,
      set,
      view,
      repo,
      plan,
      declare,
      docs,
      parser,
      examples,
      later,
      tests,
    } = context;
    repo('/a');
    repo('/b');
    repo('/gone');
    plan(
      { kind: 'recommend', stepIds: [examples, tests, docs, later], reason: 'One feature' },
      { kind: 'wait', stepId: later, on: docs, reason: 'Needs examples' },
      declare(later, '/a', [docs]),
      declare(docs, '/a'),
      declare(examples, '/a'),
      declare(tests, '/b'),
    );
    set(true);
    const groups = () => readyGroups(view()).map((group) => group.stepIds);
    expect(groups()).toEqual([[docs, examples], [tests]]);
    plan(declare(parser));
    expect(groups()).toEqual([[docs, examples], [tests]]);
    plan(declare(parser, '/gone'));
    expect(groups()).toEqual([[docs, examples], [parser], [tests]]);
    repo('/new', '/gone');
    const start = projects.reserveSteps(projectId, [docs], false);
    expect(groups()).toEqual([[examples], [tests]]);
    start.cancel();
    expect(groups()).toEqual([[docs, examples], [tests]]);
  });

  describe('project notes sent before enabling autopilot', () => {
    let notes: ChangeNotes;

    beforeEach(() => {
      const { store, sessions, projects, projectId, plan, repo, declare, parser, notifier } =
        context;
      store.insertSession(sessionRecord({ id: 's', hooksSeen: true, agentSessionId: 'original' }));
      store.insertTerminal({ id: 't', sessionId: 's', kind: 'agent', title: '', cwd: '/a' });
      projects.request(projectId, { kind: 'joinSession', sessionId: 's' }, app);
      repo('/a');
      plan(declare(parser));
      vi.spyOn(sessions, 'agentRunning').mockReturnValue(true);
      vi.spyOn(sessions, 'tracksTurns').mockReturnValue(true);
      notes = new ChangeNotes({ store, sessions, projects, notifier });
    });

    afterEach(() => notes.stop());

    it.each(['terminal', 'accepted', 'uncertain', 'refused'])(
      'holds the slot until the note starts a turn unless delivery is refused (%s)',
      async (result) => {
        const { sessions, host, autopilot, set, turns } = context;
        const write = vi.spyOn(host, 'write');
        const send = vi.fn(async () => {
          if (result === 'uncertain') throw new Error('Inbox acknowledgement lost');
          if (result === 'refused') set(true, 1);
          return result === 'accepted';
        });
        if (result !== 'terminal')
          sessions.setInbox('s', { open: async () => ({ send, close: () => {} }) });
        const delivery = vi.spyOn(sessions, 'deliverToAgent');
        await notes.run();
        expect(delivery).toHaveBeenCalledOnce();
        expect(await delivery.mock.results[0]!.value).toBe(
          result === 'terminal' || result === 'accepted',
        );
        if (result === 'terminal') expect(write).toHaveBeenCalledWith('t', '\r');
        else {
          expect(send).toHaveBeenCalledOnce();
          expect(write).not.toHaveBeenCalled();
        }
        const start = vi.spyOn(sessions, 'create').mockRejectedValue(new Error('No terminal'));
        set(true, 1);
        autopilot.start();
        await settle();
        if (result !== 'refused') {
          expect(start).not.toHaveBeenCalled();
          await turns.start('s', 20);
          autopilot.wake();
          await settle();
        }
        expect(start).toHaveBeenCalledOnce();
      },
    );

    it.each([false, true])(
      'counts a Gemini note including a retry without a listener (retry %s)',
      async (retry) => {
        const { sessions, store, autopilot, set, turns } = context;
        const transcriptPath = join(mkdtempSync(join(tmpdir(), 'note-')), 'log');
        writeFileSync(transcriptPath, '{}\n');
        store.updateSession('s', { agent: 'gemini' });
        vi.spyOn(sessions.gemini, 'has').mockReturnValue(true);
        vi.spyOn(sessions, 'geminiDeliveryStatus').mockReturnValue({
          conversationId: 'original',
          transcriptPath,
          searchPath: '',
          agentState: 'idle',
          taskCount: 0,
          toolConfirmationPending: false,
        });
        const send = vi
          .spyOn(sessions.gemini, 'deliver')
          .mockResolvedValue(true)
          .mockResolvedValueOnce(false);
        const queue = sessions.geminiMessages;
        await notes.run();
        await queue.settle();
        expect(send).toHaveBeenCalledOnce();
        queue.finishSession('s');
        if (retry) {
          await turns.start('s', 20);
          queue.retry('s', queue.pending('s')!.id);
          await queue.settle();
          expect(send).toHaveBeenCalledTimes(2);
        }
        set(true, 1);
        expect(autopilot.canWake(store.getSession('s')!)).toBe(false);
      },
    );
  });

  describe('dependency waits', () => {
    const messages: string[] = [];
    let beforeSubmit: () => void;
    const report = () =>
      context.turns.noteCall('s', 'end_turn', {
        waiting_for: 'external',
        waiting_on: 'Parser',
        dependency_step_id: context.docs,
      });
    const complete = () => {
      context.projects.request(
        context.projectId,
        {
          kind: 'reportStep',
          stepId: context.parser,
          state: 'done',
          links: [],
        },
        { sessionId: 'a', confirmed: [] },
      );
    };

    beforeEach(() => {
      const { store, sessions, projects, projectId, set, plan, docs, parser, declare } = context;
      for (const id of ['s', 'a']) {
        store.insertSession(
          sessionRecord({ id, state: 'waiting', hooksSeen: true, attention: 'Parser' }),
        );
        projects.request(projectId, { kind: 'joinSession', sessionId: id }, app);
      }
      plan(
        { kind: 'wait', stepId: docs, on: parser, reason: 'Uses its names' },
        declare(docs, null, [parser]),
        { kind: 'assign', stepId: docs, sessionId: 's' },
        { kind: 'assign', stepId: parser, sessionId: 'a' },
      );
      beforeSubmit = () => {};
      messages.length = 0;
      vi.spyOn(sessions, 'agentRunning').mockReturnValue(true);
      vi.spyOn(sessions, 'deliverToAgent').mockImplementation(async (id, text, options) => {
        if (options.ready && !options.ready()) return false;
        beforeSubmit();
        if (options.canSubmit && !options.canSubmit()) return false;
        messages.push(id + ' ' + text);
        options.onSubmitted?.();
        return true;
      });
      set(true, 1);
      report();
    });

    it('resumes the original session once after the prerequisite and the Stop hook finish', async () => {
      const { autopilot, stopping, notifier, docs } = context;
      autopilot.start();
      await settle();
      expect(messages).toEqual([]);
      stopping.add('s');
      complete();
      await settle();
      expect(messages).toEqual([]);
      stopping.delete('s');
      notifier.changed('sessions');
      await settle();
      complete();
      notifier.changed('sessions');
      await settle();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatch(/^s /);
      expect(messages[0]).toContain(docs);
    });

    it('resumes once after the last prerequisite is removed and the empty set is confirmed', async () => {
      const { autopilot, plan, docs, parser, projects, projectId, declare, notifier } = context;
      autopilot.start();
      plan({ kind: 'unwait', stepId: docs, on: parser });
      await settle();
      expect(messages).toEqual([]);
      projects.changePlan({
        projectId,
        sessionId: 's',
        changes: [declare(docs, null, [])],
      });
      await settle();
      expect(messages[0]).toMatch(/^s /);
      expect(messages[0]).toContain(`The prerequisites of your step ${docs} no longer block it`);
      notifier.changed('sessions');
      await settle();
      expect(messages).toHaveLength(1);
    });

    it('counts manual work and gives a free slot to a resume before a new start', async () => {
      const { store, sessions, notifier, autopilot, repo, plan, declare, tests } = context;
      const starts = vi.spyOn(sessions, 'create').mockRejectedValue(new Error('Unexpected start'));
      repo('/a');
      plan(declare(tests));
      complete();
      store.updateSession('a', { state: 'working' });
      autopilot.start();
      await settle();
      expect(messages).toEqual([]);
      expect(starts).not.toHaveBeenCalled();
      store.updateSession('a', { state: 'needs_you', attentionKind: 'question' });
      notifier.changed('sessions');
      await settle();
      expect(messages).toHaveLength(1);
      expect(starts).not.toHaveBeenCalled();
    });

    it.each(['Parser ready', 'Parser  \nready'])(
      'matches the wait when the agent displays %j',
      async (attention) => {
        const { turns, docs, store, autopilot } = context;
        turns.noteCall('s', 'end_turn', {
          waiting_for: 'external',
          waiting_on: 'Parser  \nready',
          dependency_step_id: docs,
        });
        store.updateSession('s', { attention });
        complete();
        autopilot.start();
        await settle();
        expect(messages).toHaveLength(1);
      },
    );

    it.each(['no agent', 'refused', 'owner draft'])(
      'starts independent work when a resume fails (%s)',
      async (failure) => {
        const { sessions, repo, plan, declare, tests, autopilot } = context;
        const starts = vi.spyOn(sessions, 'create').mockRejectedValue(new Error('No terminal'));
        if (failure === 'no agent') vi.mocked(sessions.agentRunning).mockReturnValue(false);
        else if (failure === 'owner draft')
          vi.spyOn(sessions, 'takesMessage').mockReturnValue(false);
        else vi.mocked(sessions.deliverToAgent).mockResolvedValue(false);
        repo('/a');
        plan(declare(tests));
        complete();
        await settle();
        autopilot.start();
        await settle();
        expect(starts.mock.calls.map(([params]) => params.stepIds)).toEqual([[tests]]);
        expect(messages).toEqual([]);
      },
    );

    it.each(['dependency resume', 'inbox message'])(
      'offers the slot to an approval answer after a refused %s',
      async (kind) => {
        const { sessions, store, projects, notifier, autopilot, retryNotes } = context;
        const notes = new ChangeNotes({ store, sessions, projects, notifier });
        retryNotes.mockImplementation(() => notes.schedule());
        store.updateSession('a', { state: 'idle', attention: null });
        vi.spyOn(projects.updates, 'isAnswer').mockImplementation((id) => id === 'a');
        vi.spyOn(sessions, 'tracksTurns').mockImplementation((id) => id === 'a');
        if (kind === 'dependency resume') {
          vi.mocked(sessions.deliverToAgent).mockResolvedValueOnce(false);
          complete();
        }
        await settle();
        expect(projects.peekNote('a')).not.toBeNull();
        if (kind === 'inbox message') {
          const undo = autopilot.reserveWake('s');
          await notes.run();
          expect(messages).toEqual([]);
          undo!();
        } else autopilot.start();
        await settle();
        notes.stop();
        expect(messages).toHaveLength(1);
        expect(messages[0]).toMatch(/^a /);
      },
    );

    it('leaves ordinary external waits alone even if the reason matches', async () => {
      context.turns.noteCall('s', 'end_turn', { waiting_for: 'external', waiting_on: 'Parser' });
      complete();
      context.autopilot.start();
      await settle();
      expect(messages).toEqual([]);
    });

    it.each([
      'pause',
      'new turn',
      'owner question',
      'Git question',
      'unassign',
      'another wait',
      'new conversation',
      'later wait',
    ])('checks for a change before submitting the resume message (%s)', async (change) => {
      const { turns, projects, store, projectId, set, docs, tests, plan, autopilot } = context;
      store.updateSession('s', { agentSessionId: 'original', waitingSince: 7 });
      turns.saveDependencyWait('s');
      complete();
      await settle();
      let attempted = false;
      beforeSubmit = () => {
        attempted = true;
        switch (change) {
          case 'pause':
            set(false);
            break;
          case 'new turn':
            void turns.start('s', Date.now());
            break;
          case 'new conversation':
            store.updateSession('s', { agentSessionId: 'other' });
            break;
          case 'later wait':
            store.updateSession('s', { waitingSince: 8 });
            break;
          case 'owner question':
            store.updateSession('s', { state: 'needs_you', attentionKind: 'question' });
            break;
          case 'Git question':
            store.setHostQuestion('pr', 't', 'Ready?', 1, { sessionId: 's', commentId: 5 });
            break;
          case 'unassign':
            projects.changePlan({
              projectId,
              sessionId: 's',
              changes: [{ kind: 'assign', stepId: docs, sessionId: null }],
            });
            break;
          case 'another wait':
            plan({ kind: 'wait', stepId: docs, on: tests, reason: 'Needs passing tests' });
            break;
        }
      };
      autopilot.start();
      await settle();
      expect(attempted).toBe(true);
      expect(messages).toEqual([]);
    });
  });
});
