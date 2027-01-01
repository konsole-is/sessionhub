import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { shellQuote } from '@sessionhub/protocol/node';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { slashed } from '../../../test/platform.ts';
import { CodexInbox } from '../src/agents/codex-inbox.ts';
import { TerminalHost } from '../src/pty/terminal-host.ts';
import { SessionService, START_REPORT_MS } from '../src/sessions/session-service.ts';
import {
  agentChain,
  client,
  daemon,
  daemonEnv,
  home,
  hookEvent,
  paths,
  repo,
  restartDaemon,
  setConfig,
  startSession,
  useDaemon,
} from './daemon-suite.ts';
import { fakeAgent, fakeAgentCommand, fakeCodex, oneLine } from './helpers.ts';
import {
  fakeClaude,
  fakeCodexAgent,
  waitFor,
  waitForAgentArgs,
  waitForAgentOutput,
} from './review-daemon.ts';

describe('dependency waits across a daemon restart', () => {
  useDaemon();

  async function waiting(
    agent = 'claude',
    command = agent === 'codex' ? fakeCodexAgent(home) : fakeAgentCommand,
  ) {
    await setConfig({
      agents: { fake: { command, resume: `${command} --resume {id}` } },
      remindToReport: false,
    });
    const {
      session: { id },
    } = await startSession();
    const hook = (event: string) =>
      client.request(
        'hooks.event',
        hookEvent(
          event,
          { session_id: 'original' },
          { sessionEnv: id, agent, searchPath: process.env.PATH },
        ),
      );
    await hook('SessionStart');
    await hook('UserPromptSubmit');
    const { id: projectId } = daemon.projects.create({ name: 'Parser', fromSessionId: id });
    daemon.projects.changePlan({
      projectId,
      changes: ['Docs', 'Parser'].map((title) => ({
        kind: 'add',
        title,
        sessionId: id,
        after: null,
      })),
    });
    const [parser, docs] = daemon.projects.get(projectId).steps.map((step) => step.id);
    daemon.projects.changePlan({
      projectId,
      sessionId: id,
      changes: [
        { kind: 'wait', stepId: docs!, on: parser!, reason: 'Names' },
        { kind: 'declare', stepId: docs!, waitsFor: [parser!], repository: null },
      ],
    });
    const end = (dependency: boolean) =>
      client.request('mcp.call', {
        caller: { sessionEnv: id, parentPid: 0 },
        tool: 'end_turn',
        args: {
          waiting_for: 'external',
          waiting_on: 'Parser',
          ...(dependency && { dependency_step_id: docs }),
        },
      });
    await end(true);
    await hook('Stop');
    expect(daemon.sessions.get(id)).toMatchObject({ state: 'waiting', attention: 'Parser' });
    const complete = () =>
      daemon.projects.request(
        projectId,
        { kind: 'reportStep', stepId: parser!, state: 'done', links: [] },
        { sessionId: id, confirmed: [] },
      );
    const set = (enabled: boolean) =>
      daemon.projects.setAutopilot({ projectId, enabled, prompt: null, limit: 1 });
    const output = () => daemon.host.buffer(daemon.sessions.agentTerminal(id)!.id);
    const restart = async () => {
      await restartDaemon(() => {
        const closed = hookEvent('SessionEnd', { session_id: 'original' }, { sessionEnv: id });
        writeFileSync(paths.spool, JSON.stringify(closed) + '\n');
      });
      await waitFor(() => !daemon.sessions.get(id).needsReopen);
      expect(await waitForAgentArgs(output)).toEqual(['--resume', 'original']);
      await daemon.sessions.refreshAgents();
      expect(daemon.sessions.agentRunning(id)).toBe(true);
      expect(daemon.sessions.get(id).state).toBe('waiting');
      vi.spyOn(daemon.sessions, 'refreshAgents').mockResolvedValue();
      const delivery = vi.spyOn(daemon.sessions, 'deliverToAgent');
      return async () => {
        daemon.notifier.changed('sessions');
        await setImmediate();
        await setImmediate();
        expect(delivery).not.toHaveBeenCalled();
        expect(oneLine(output())).not.toContain(docs);
      };
    };
    const independent = () => {
      daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'add', title: 'Release', after: null, sessionId: null }],
      });
      const step = () => daemon.projects.get(projectId).steps.find((s) => s.title === 'Release')!;
      daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'declare', stepId: step().id, waitsFor: [], repository: null }],
      });
      return step;
    };
    return { id, docs: docs!, hook, end, complete, set, output, restart, independent };
  }

  it.each(['accepted', 'uncertain', 'later wait'])(
    'reserves the slot across restart while a dependency resume awaits its turn (%s)',
    async (result) => {
      const { id, complete, set, hook, independent, restart } = await waiting();
      daemon.sessions.setInbox(id, {
        open: async () => ({
          close: () => {},
          send: async () => {
            if (result === 'uncertain') throw new Error('Inbox acknowledgement lost');
            return true;
          },
        }),
      });
      const delivery = vi.spyOn(daemon.sessions, 'deliverToAgent');
      complete();
      set(true);
      await waitFor(() => delivery.mock.results.length === 1);
      expect(await delivery.mock.results[0]!.value).toBe(result !== 'uncertain');
      const step = independent();
      const starts = vi.spyOn(SessionService.prototype, 'create');
      onTestFinished(() => starts.mockRestore());
      const quiet = await restart();
      await quiet();
      expect(starts).not.toHaveBeenCalled();
      await hook('SessionStart');
      await quiet();
      expect(starts).not.toHaveBeenCalled();
      if (result === 'accepted') {
        await hook('UserPromptSubmit');
        await quiet();
        expect(starts).not.toHaveBeenCalled();
        await hook('Stop');
      } else if (result === 'uncertain') await hook('Interrupt');
      else {
        daemon.store.updateSession(id, { waitingSince: 12 });
        daemon.notifier.changed('sessions');
      }
      await waitFor(() => !!step().sessionId);
      expect(starts).toHaveBeenCalledOnce();
    },
  );

  it('starts independent work after the reconnected Codex queue refuses a resume', async () => {
    const { id, complete, set, output, independent } = await waiting('codex');
    await restartDaemon();
    await waitFor(() => daemon.sessions.queueOpen(id));
    const step = independent();
    const send = vi.fn(async () => true).mockResolvedValueOnce(false);
    daemon.sessions.setInbox(id, { open: async () => ({ send, close: () => {} }) });
    const starts = vi.spyOn(daemon.sessions, 'create');
    complete();
    set(true);
    await waitFor(() => send.mock.results.length > 0);
    await setImmediate();
    await setImmediate();
    expect(starts).toHaveBeenCalledOnce();
    expect(daemon.sessions.get(id).hooksSeen).toBe(false);
    expect(oneLine(output())).not.toContain('[sessionhub project]');
    await waitFor(() => !!step().sessionId);
    await daemon.sessions.stop(step().sessionId!);
    await waitFor(() => send.mock.results.length === 2);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('resumes through the original Codex queue without another hook', async () => {
    const log = join(home, 'queue.log');
    writeFileSync(
      join(repo, 'queue'),
      `require('node:fs').appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(' ') + '\\n');`,
    );
    // Node runs the script with -i. Codex takes the path as an option value, leaving the task empty.
    const { id, docs, complete, set, hook, independent } = await waiting(
      'codex',
      `${fakeCodex(home)} -i ${fakeAgent}`,
    );
    set(true);
    await restartDaemon();
    complete();
    await waitFor(() => daemon.sessions.queueOpen(id));
    const queued = () => (existsSync(log) ? readFileSync(log, 'utf8') : '');
    await waitFor(() => queued().includes(`prerequisites of your step ${docs}`));
    expect(queued()).toContain('--thread=original --message=[sessionhub project]');
    expect(daemon.sessions.get(id)).toMatchObject({ state: 'waiting', hooksSeen: false });
    await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
    expect(daemon.sessions.overdueStarts()).toEqual([]);
    const step = independent();
    await restartDaemon();
    await waitFor(() => daemon.sessions.queueOpen(id));
    const shown = async () => (await client.request('overview.get', { sessionId: id })).session;
    await daemon.sessions.expireStarts(Date.now());
    expect(await shown()).toMatchObject({ state: 'waiting', attention: 'Parser' });
    await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
    expect((await shown()).attention).toMatch(/holds a project slot/i);
    await hook('SessionStart');
    await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
    expect(await shown()).toMatchObject({ state: 'needs_you', attentionKind: 'startup' });
    expect(daemon.sessions.get(id)).toMatchObject({ state: 'waiting', attention: 'Parser' });
    expect(step().sessionId).toBeNull();
    expect(queued().split('--message=')).toHaveLength(2);
    await hook('UserPromptSubmit');
    expect(daemon.sessions.overdueStarts()).toEqual([]);
    await hook('Stop');
    await waitFor(() => !!step().sessionId);
  });

  it.each(['idle', 'waiting'] as const)(
    'warns only about a restored Codex project wake while %s',
    async (state) => {
      const { id, hook, end } = await waiting('codex');
      if (state === 'idle') await hook('Interrupt');
      else await end(false);
      const reserve = () => daemon.sessions.projectWakes!().reserveWake(id, 'feedback');
      expect(reserve()).toBeTypeOf('function');
      await restartDaemon();
      await waitFor(() => daemon.sessions.queueOpen(id));
      await hook('SessionStart');
      const current = daemon.sessions.get(id);
      expect(current.state).toBe(state);
      await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
      const review = {
        ...current,
        state: 'needs_you' as const,
        attentionKind: 'review' as const,
        attention: 'Review?',
        waitingSince: null,
      };
      expect(daemon.sessions.asShown([review])).toEqual([review]);
      const shown = async () =>
        (await client.request('sessions.list', {})).find((s) => s.id === id)!;
      expect(await shown()).toMatchObject({ state: 'needs_you', attentionKind: 'startup' });
      expect(daemon.sessions.overdueStarts()[0]?.attention).toMatch(/holds a project slot/i);
      expect(daemon.sessions.get(id)).toEqual(current);
      if (state === 'idle') await hook('Interrupt');
      else daemon.store.updateSession(id, { waitingSince: current.waitingSince! + 1 });
      expect(reserve()).toBeTypeOf('function');
      expect(daemon.sessions.overdueStarts()).toEqual([]);
      expect((await shown()).state).toBe(state);
    },
  );

  it('resumes once after the same conversation reconnects and the owner enables autopilot', async () => {
    const { docs, hook, complete, set, output, restart } = await waiting();
    complete();
    const quiet = await restart();
    set(true);
    await quiet();
    set(false);
    await hook('SessionStart');
    await quiet();
    set(true);
    await waitForAgentOutput(output, 'got: [sessionhub project]');
    expect(oneLine(output())).toContain(docs);
    const afterDelivery = await restart();
    await hook('SessionStart');
    await afterDelivery();
  });

  it.each(['feedback', 'dependency'])(
    'warns about a restored Claude %s submission after a lost reply',
    async (kind) => {
      const { id, hook, output, independent, complete, set } = await waiting(
        'claude',
        fakeClaude(home),
      );
      if (kind === 'feedback') {
        await hook('Interrupt');
        await daemon.sessions.refreshAgents();
      }
      const send = vi.fn(async () => {
        throw new Error('Inbox acknowledgement lost');
      });
      daemon.sessions.setInbox(id, { open: async () => ({ send, close: () => {} }) });
      const delivery = vi.spyOn(daemon.sessions, 'deliverToAgent');
      if (kind === 'feedback')
        await daemon.sessions.deliverToAgent(id, 'Check this review', {
          label: { from: 'sessionhub', purpose: 'feedback' },
          beforeSubmit: () => {
            daemon.sessions.projectWakes!().reserveWake(id, 'feedback');
          },
        });
      else complete();
      set(true);
      await waitFor(() => delivery.mock.calls.length > 0);
      expect(await delivery.mock.results[0]!.value).toBe(false);
      expect(send).toHaveBeenCalledOnce();
      const step = independent();
      await restartDaemon();
      await waitFor(() => !daemon.sessions.get(id).needsReopen);
      await waitForAgentArgs(output);
      daemon.sessions.setInbox(id, { open: async () => ({ send, close: () => {} }) });
      await hook('SessionStart');
      await daemon.sessions.expireStarts(Date.now());
      expect(daemon.sessions.overdueStarts()).toEqual([]);
      await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
      const { session } = await client.request('overview.get', { sessionId: id });
      expect(session).toMatchObject({ state: 'needs_you', attentionKind: 'startup' });
      expect(session.attention).toMatch(/holds a project slot.*Check Claude in this terminal/);
      expect(session.attention).toContain('only if Claude is running, idle and has no queued work');
      expect(daemon.sessions.get(id).state).toBe(kind === 'feedback' ? 'idle' : 'waiting');
      expect(step().sessionId).toBeNull();
      expect(send).toHaveBeenCalledOnce();
      await hook('Interrupt');
      expect(daemon.sessions.overdueStarts()).toEqual([]);
      await waitFor(() => !!step().sessionId);
    },
  );

  it('keeps project notes out of an open inbox while a paused dependency wait reconnects', async () => {
    const { id, restart } = await waiting();
    const quiet = await restart();
    vi.spyOn(daemon.sessions, 'tracksTurns').mockReturnValue(true);
    vi.spyOn(daemon.sessions, 'queueOpen').mockReturnValue(true);
    vi.mocked(daemon.sessions.deliverToAgent).mockResolvedValue(false);
    daemon.projects.changePlan({
      projectId: daemon.projects.projectOf(id)!,
      changes: [{ kind: 'add', title: 'Release', after: null, sessionId: null }],
    });
    expect(daemon.projects.peekNote(id)).not.toBeNull();
    await quiet();
    daemon.store.updateSession(id, { waitingSince: 12 });
    daemon.notifier.changed('sessions');
    await waitFor(() => vi.mocked(daemon.sessions.deliverToAgent).mock.calls.length > 0);
  });

  it.each(['new turn', 'interrupt', 'ordinary wait', 'different conversation', 'later wait'])(
    'does not restore an outdated dependency wait (%s)',
    async (change) => {
      const { id, end, complete, set, restart, hook } = await waiting();
      if (change === 'ordinary wait') await end(false);
      if (change === 'new turn' || change === 'interrupt') {
        await hook(change === 'new turn' ? 'UserPromptSubmit' : 'Interrupt');
        await end(false);
        await hook('Stop');
      }
      if (change === 'later wait') daemon.store.updateSession(id, { waitingSince: 12 });
      const quiet = await restart();
      if (change === 'different conversation') {
        await client.request(
          'hooks.event',
          hookEvent(
            'SessionStart',
            { session_id: 'other', source: 'resume' },
            { sessionEnv: id, ...agentChain(id) },
          ),
        );
        expect(daemon.sessions.get(id).agentSessionId).toBe('other');
      } else await hook('SessionStart');
      complete();
      set(true);
      await quiet();
    },
  );

  it('shuts down with an uncertain Gemini resume and never submits it a second time', async () => {
    const { id, complete, hook, restart, set } = await waiting();
    const transcriptPath = join(home, 'original.jsonl');
    writeFileSync(transcriptPath, '{}\n');
    const { sessions } = daemon;
    vi.spyOn(sessions, 'geminiDeliveryStatus').mockReturnValue({
      conversationId: 'original',
      transcriptPath,
      agentState: 'idle',
      taskCount: 0,
      toolConfirmationPending: false,
      searchPath: '',
    });
    vi.spyOn(sessions.gemini, 'deliver').mockResolvedValue(false);
    vi.spyOn(sessions, 'deliverToAgent').mockImplementation((sessionId, message, options) =>
      sessions.geminiMessages.enqueue(sessionId, message, options)!,
    );
    complete();
    set(true);
    await waitFor(() => sessions.geminiMessages.pending(id)?.state === 'uncertain');
    client.close();
    let stopped = false;
    const shutdown = daemon.stop().then(() => {
      stopped = true;
    });
    try {
      await waitFor(
        () => stopped,
        3000,
        () => 'shutdown with an attempted delivery',
      );
    } finally {
      if (!stopped) await sessions.geminiMessages.stop();
      await shutdown;
    }
    const quiet = await restart();
    await hook('SessionStart');
    await quiet();
  });

  it.each(['uncertain', 'refused'])(
    'retries a resume only after a definite inbox refusal (%s)',
    async (result) => {
      const { id, docs, complete, hook, restart, set } = await waiting();
      const received: string[] = [];
      let first = true;
      daemon.sessions.setInbox(id, {
        open: async () => ({
          close: () => {},
          send: async (text) => {
            if (first) {
              first = false;
              set(false);
              if (result === 'refused') return false;
              received.push(text);
              throw new Error('Inbox acknowledgement lost');
            }
            received.push(text);
            return true;
          },
        }),
      });
      vi.spyOn(daemon.sessions, 'refreshAgents').mockResolvedValue();
      const delivery = vi.spyOn(daemon.sessions, 'deliverToAgent');
      await setImmediate();
      await setImmediate();
      expect(delivery).not.toHaveBeenCalled();
      complete();
      set(true);
      await waitFor(() => delivery.mock.results.length > 0);
      expect(await delivery.mock.results[0]!.value).toBe(false);
      expect(received).toHaveLength(result === 'refused' ? 0 : 1);
      set(true);
      if (result === 'refused') {
        await waitFor(() => delivery.mock.results.length > 1);
        expect(await delivery.mock.results[1]!.value).toBe(true);
      }
      await setImmediate();
      await setImmediate();
      expect(delivery).toHaveBeenCalledTimes(result === 'refused' ? 2 : 1);
      expect(received).toHaveLength(1);
      expect(received[0]).toContain(docs);
      const quiet = await restart();
      await hook('SessionStart');
      await quiet();
    },
  );
});

describe('restart before a project session begins its first turn', () => {
  useDaemon();

  const plan = () => {
    const { id: projectId } = daemon.projects.create({ name: 'Parser' });
    const view = () => daemon.projects.get(projectId);
    daemon.projects.request(
      projectId,
      { kind: 'addRepository', path: repo, name: 'repo' },
      { sessionId: null, confirmed: [] },
    );
    daemon.projects.changePlan({
      projectId,
      changes: ['Docs', 'Parser'].map((title) => ({
        kind: 'add',
        title,
        sessionId: null,
        after: null,
      })),
    });
    const [parser, docs] = view().steps.map((step) => step.id);
    daemon.projects.changePlan({
      projectId,
      changes: [parser!, docs!].map((stepId) => ({
        kind: 'declare',
        stepId,
        waitsFor: [],
        repository: null,
      })),
    });
    const enable = (prompt: string) =>
      daemon.projects.setAutopilot({ projectId, enabled: true, prompt, limit: 1 });
    return { projectId, view, parser, enable };
  };

  const launch = async (prompt?: string) => {
    await setConfig({
      agents: { fake: { command: fakeAgentCommand, resume: `${fakeAgentCommand} --resume {id}` } },
      remindToReport: false,
    });
    const { projectId, view, parser, enable } = plan();
    let id: string;
    if (prompt) {
      ({ id } = await client.request('sessions.create', { cwd: repo, projectId, prompt }));
    } else {
      enable('Original owner instructions');
      await waitFor(() => !!view().steps[0]?.sessionId);
      id = view().steps[0]!.sessionId!;
    }
    const output = () => daemon.host.buffer(daemon.sessions.agentTerminal(id)!.id);
    await waitFor(() => !!daemon.sessions.agentTerminal(id));
    const [assignment] = await waitForAgentArgs(output);
    if (!prompt) expect(assignment).toContain(parser);
    expect(assignment).toContain(prompt ?? 'Original owner instructions');
    const hook = (event: string, conversation = 'original') =>
      client.request(
        'hooks.event',
        hookEvent(
          event,
          { session_id: conversation, source: 'resume' },
          { sessionEnv: id, ...agentChain(id) },
        ),
      );
    return { id, view, hook, output, assignment: assignment!, enable, projectId };
  };

  const start = async (prompt?: string) => {
    const { id, projectId, view, hook, output, assignment, enable } = await launch(prompt);
    await hook('SessionStart');
    expect(daemon.sessions.get(id).state).toBe('idle');
    enable('Updated owner instructions');
    const restart = async () => {
      await restartDaemon(() => {
        const closed = hookEvent('SessionEnd', { session_id: 'original' }, { sessionEnv: id });
        writeFileSync(paths.spool, JSON.stringify(closed) + '\n');
      });
      await waitFor(() => !daemon.sessions.get(id).needsReopen);
      expect(await waitForAgentArgs(output)).toEqual(['--resume', 'original']);
      await daemon.sessions.refreshAgents();
      const send = vi.fn(async (_text: string) => true);
      daemon.sessions.setInbox(id, { open: async () => ({ send, close: () => {} }) });
      const continuations = vi.spyOn(daemon.sessions, 'continueAfterRestart');
      const settle = async () => {
        await Promise.all(continuations.mock.results.map(({ value }) => value));
        await setImmediate();
        await setImmediate();
      };
      return { send, settle };
    };
    return { id, projectId, view, hook, assignment, restart, enable };
  };

  const askOwner = (id: string) => {
    daemon.store.setHostQuestion('pr', 'thread', 'Keep the old parser?', Date.now(), {
      sessionId: id,
      commentId: 1,
    });
    daemon.store.updateSession(id, {
      state: 'needs_you',
      attentionKind: 'review',
      attention: 'Keep the old parser?',
    });
    daemon.notifier.changed('git');
  };

  const resolveQuestion = (id: string) => {
    daemon.store.clearHostQuestion('pr', 'thread');
    daemon.store.updateSession(id, { state: 'idle', attention: null });
    daemon.notifier.changed('git');
  };

  const propose = (projectId: string, requestedBy: string) =>
    daemon.store.insertPendingChange({
      id: 'change',
      projectId,
      changes: [{ kind: 'remove', stepId: 'old-step' }],
      reason: 'Obsolete',
      touches: [],
      requestedBy,
      at: Date.now(),
    });

  it.each(['no event', 'SessionEnd'])(
    'requires explicit retry when an automatic start never checked in (%s)',
    async (event) => {
      const { id, projectId, view, enable } = await launch();
      const stepId = view().steps[0]!.id;
      daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'remove', stepId: view().steps[1]!.id }],
      });
      const checkout = daemon.sessions.get(id).cwd;
      await restartDaemon(() => {
        if (event === 'SessionEnd') {
          const closed = hookEvent('SessionEnd', { session_id: 'other' }, { sessionEnv: id });
          writeFileSync(paths.spool, JSON.stringify(closed) + '\n');
        }
      });
      expect(view().steps[0]!.sessionId).toBeNull();
      expect(view().autopilot!.failures).toEqual([
        { stepIds: [stepId], message: expect.stringMatching(/restart.*retry/i) },
      ]);
      expect(daemon.sessions.get(id).state).toBe('ended');
      expect(existsSync(join(checkout, '.git'))).toBe(true);
      await restartDaemon();
      daemon.notifier.changed('projects');
      await setImmediate();
      await setImmediate();
      expect(view().starting).toBeUndefined();
      expect(view().steps[0]!.sessionId).toBeNull();
      enable('Retry instructions');
      await waitFor(() => !!view().steps[0]!.sessionId);
      const retry = view().steps[0]!.sessionId!;
      expect(retry).not.toBe(id);
      await waitFor(() => !!daemon.sessions.agentTerminal(retry));
      const args = await waitForAgentArgs(() =>
        daemon.host.buffer(daemon.sessions.agentTerminal(retry)!.id),
      );
      expect(args[0]).toContain('Retry instructions');
    },
  );

  it.each(['unsent', 'submitted', 'cancelled'])(
    'requires explicit retry only if Claude ends a reopen before receiving its assignment (%s)',
    async (state) => {
      const { id, view, hook, projectId, enable, restart } = await start();
      const stepId = view().steps[0]!.id;
      daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'remove', stepId: view().steps[1]!.id }],
      });
      const checkout = daemon.sessions.get(id).cwd;
      const { send, settle } = await restart();
      expect(view().steps[0]!.sessionId).toBe(id);
      if (state === 'submitted') {
        await hook('SessionStart');
        await settle();
        expect(send).toHaveBeenCalledOnce();
      } else if (state === 'cancelled') await hook('Interrupt');
      await client.request(
        'hooks.event',
        hookEvent(
          'SessionEnd',
          { session_id: 'original', reason: 'other' },
          { sessionEnv: id, ...agentChain(id) },
        ),
      );
      expect(daemon.sessions.get(id).state).toBe('ended');
      expect(existsSync(join(checkout, '.git'))).toBe(true);
      if (state !== 'unsent') {
        expect(view().steps[0]!.sessionId).toBe(id);
        expect(view().autopilot!.failures).toEqual([]);
        return;
      }
      expect(send).not.toHaveBeenCalled();
      expect(view().steps[0]!.sessionId).toBeNull();
      expect(view().autopilot!.failures).toEqual([
        { stepIds: [stepId], message: expect.stringMatching(/resume.*retry/i) },
      ]);
      await settle();
      expect(view().starting).toBeUndefined();
      expect(view().steps[0]!.sessionId).toBeNull();
      enable('Retry instructions');
      await waitFor(() => !!view().steps[0]!.sessionId);
      expect(view().steps[0]!.sessionId).not.toBe(id);
    },
  );

  it('honors a reassignment and a pause before the first check-in', async () => {
    const { id, view, projectId } = await launch();
    daemon.projects.setAutopilot({ projectId, enabled: false, prompt: null, limit: 1 });
    const { id: other } = await client.request('sessions.create', { cwd: repo, projectId });
    daemon.projects.changePlan({
      projectId,
      sessionId: id,
      changes: [{ kind: 'assign', stepId: view().steps[0]!.id, sessionId: other }],
    });
    await restartDaemon();
    expect(view().steps[0]!.sessionId).toBe(other);
    expect(view().autopilot!.failures).toEqual([]);
    expect(daemon.sessions.get(id).state).toBe('ended');
    await waitFor(() => !daemon.sessions.get(other).needsReopen);
  });

  it('honors a spooled first check-in instead of failing the automatic start', async () => {
    const { id, view, hook, output, assignment } = await launch();
    await restartDaemon(() => {
      const event = hookEvent('SessionStart', { session_id: 'original' }, { sessionEnv: id });
      writeFileSync(paths.spool, JSON.stringify(event) + '\n');
    });
    await waitFor(() => !daemon.sessions.get(id).needsReopen);
    expect(await waitForAgentArgs(output)).toEqual(['--resume', 'original']);
    await daemon.sessions.refreshAgents();
    const send = vi.fn(async (_text: string) => true);
    daemon.sessions.setInbox(id, { open: async () => ({ send, close: () => {} }) });
    await hook('SessionStart');
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
    await waitFor(() => send.mock.calls.length > 0);
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(assignment));
    expect(view().autopilot!.failures).toEqual([]);
    expect(view().sessionIds).toEqual([id]);
  });

  it('keeps the original manual assignment out of the shell command before the first check-in', async () => {
    const prompt = 'Check `examples` in the $PROJECT.';
    const { id, output } = await launch(prompt);
    for (let i = 0; i < 2; i++) {
      await restartDaemon();
      await waitFor(() => !daemon.sessions.get(id).needsReopen);
      expect(await waitForAgentArgs(output)).toEqual([prompt]);
      expect(daemon.sessions.launchOf(id)!.command).not.toContain(prompt);
      expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
    }
  });

  it('defers a manual launch before its first check-in until a Git question closes', async () => {
    const { id, output, assignment } = await launch('Check the examples');
    askOwner(id);
    const resume = vi.spyOn(SessionService.prototype, 'resumeAfterStart');
    try {
      await restartDaemon();
      await resume.mock.results[0]!.value;
    } finally {
      resume.mockRestore();
    }
    const shown = (await client.request('sessions.list', {})).find((session) => session.id === id);
    expect(shown).toMatchObject({
      needsReopen: true,
      state: 'needs_you',
      attentionKind: 'review',
      attention: 'Keep the old parser?',
    });
    expect(daemon.sessions.launchOf(id)).toBeUndefined();
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(false);
    resolveQuestion(id);
    await waitFor(() => !daemon.sessions.get(id).needsReopen);
    expect(await waitForAgentArgs(output)).toEqual([assignment]);
  });

  it('keeps manual steps when only SessionEnd was spooled before the first check-in', async () => {
    await setConfig({
      agents: { fake: { command: fakeAgentCommand, resume: `${fakeAgentCommand} --resume {id}` } },
    });
    const { id: projectId } = daemon.projects.create({ name: 'Parser' });
    daemon.projects.changePlan({
      projectId,
      changes: [{ kind: 'add', title: 'Docs', sessionId: null, after: null }],
    });
    const step = () => daemon.projects.get(projectId).steps[0]!;
    const { id } = await client.request('sessions.create', {
      cwd: repo,
      projectId,
      stepIds: [step().id],
    });
    const output = () => daemon.host.buffer(daemon.sessions.agentTerminal(id)!.id);
    const [task] = await waitForAgentArgs(output);
    expect(task).toContain(step().id);
    await restartDaemon(() => {
      const closed = hookEvent('SessionEnd', { session_id: 'other' }, { sessionEnv: id });
      writeFileSync(paths.spool, JSON.stringify(closed) + '\n');
    });
    await waitFor(() => !daemon.sessions.get(id).needsReopen);
    expect(await waitForAgentArgs(output)).toEqual([task]);
    expect(daemon.sessions.get(id).agentSessionId).toBeNull();
    expect(step().sessionId).toBe(id);
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
  });

  it('passes a manual Codex profile task once before the first check-in', async () => {
    const command = fakeCodexAgent(home);
    const profile = (suffix: string) =>
      setConfig({
        agents: { fake: { command: command + suffix, resume: command + ' --resume {id}' } },
      });
    await profile(' -- "Check the parser."');
    const { id: projectId } = daemon.projects.create({ name: 'Parser' });
    const { id } = await client.request('sessions.create', { cwd: repo, projectId });
    const output = () => daemon.host.buffer(daemon.sessions.agentTerminal(id)!.id);
    await waitForAgentArgs(output);
    for (let i = 0; i < 2; i++) {
      await restartDaemon();
      await waitFor(() => !daemon.sessions.get(id).needsReopen);
      const tasks = (await waitForAgentArgs(output)).filter((arg) =>
        arg.includes('Check the parser.'),
      );
      expect(tasks).toHaveLength(1);
      if (i === 1) expect(tasks[0]).toContain('read_status');
      await profile('');
    }
  });

  it('refuses a profile task that could become an option before the first check-in', async () => {
    const command = fakeCodexAgent(home);
    const profile = (suffix: string) =>
      setConfig({ agents: { fake: { command: command + suffix, resume: null } } });
    await profile(' -- "--unsafe"');
    const { id: projectId } = daemon.projects.create({ name: 'Parser' });
    const { id } = await client.request('sessions.create', { cwd: repo, projectId });
    await waitForAgentArgs(() => daemon.host.buffer(daemon.sessions.agentTerminal(id)!.id));
    await profile('');
    const reopen = vi.spyOn(SessionService.prototype, 'reopen');
    onTestFinished(() => reopen.mockRestore());
    await restartDaemon();
    await expect(reopen.mock.results[0]!.value).rejects.toThrow(/must not start/);
    expect(daemon.sessions.get(id).needsReopen).toBe(true);
  });

  it('recovers the original manual project prompt without assigned steps', async () => {
    const prompt = 'Check all the API examples';
    const { hook, restart } = await start(prompt);
    const { send, settle } = await restart();
    await hook('SessionStart');
    await settle();
    expect(send).toHaveBeenCalledOnce();
    const [message] = send.mock.calls[0]!;
    expect(message).toContain(prompt);
    expect(message).not.toContain('Updated owner instructions');
    expect(message).not.toContain(fakeAgentCommand);
  });

  const blockedRestart = async (id: string) => {
    const reopen = vi.spyOn(SessionService.prototype, 'reopen');
    try {
      await restartDaemon();
      await expect(reopen.mock.results[0]!.value).rejects.toThrow(/profile.*assignment/i);
    } finally {
      reopen.mockRestore();
    }
    expect(daemon.sessions.get(id).needsReopen).toBe(true);
    expect(daemon.sessions.launchOf(id)).toBeUndefined();
  };

  const startCodexProject = async (prompt?: string, task = '"Check the parser."') => {
    const command = fakeCodexAgent(home);
    const resume = `${command} --resume {id}`;
    await setConfig({
      agents: { fake: { command: command + ' -c "model = fast" -- ' + task, resume } },
    });
    const { id: projectId } = daemon.projects.create({ name: 'Parser' });
    const { id } = await client.request('sessions.create', {
      cwd: repo,
      projectId,
      ...(prompt && { prompt }),
    });
    await waitForAgentArgs(() => daemon.host.buffer(daemon.sessions.agentTerminal(id)!.id));
    await client.request(
      'hooks.event',
      hookEvent(
        'SessionStart',
        { session_id: 'original' },
        {
          sessionEnv: id,
          agent: 'codex',
          searchPath: process.env.PATH,
        },
      ),
    );
    const send = vi.fn(async (_text: string) => true);
    const open = vi
      .spyOn(CodexInbox.prototype, 'open')
      .mockResolvedValue({ send, close: () => {} });
    onTestFinished(() => open.mockRestore());
    const profile = (task = '') =>
      setConfig({ agents: { fake: { command, resume: resume + task } } });
    const restart = async (task = '') => {
      await profile(task);
      await restartDaemon();
      await waitFor(() => daemon.sessions.queueOpen(id));
    };
    const refuse = async (after: () => Promise<void>) => {
      const reply = Promise.withResolvers<boolean>();
      send.mockReturnValueOnce(reply.promise);
      await restart();
      await waitFor(() => send.mock.calls.length > 0);
      vi.useFakeTimers({ toFake: ['setTimeout'] });
      try {
        reply.resolve(false);
        await setImmediate();
        await after();
        vi.advanceTimersByTime(60_000);
      } finally {
        vi.useRealTimers();
      }
    };
    return { id, projectId, open, send, restart, refuse, profile };
  };

  it.each([
    ['claude', '--model $MODEL', /quote.*retry/i],
    ['codex', '-- "Check the parser."', /remove.*task.*retry/i],
    ['codex', 'summarize', /remove.*task.*retry/i],
  ] as const)(
    'requires an explicit retry after correcting the profile task %s %s',
    async (agent, options, warning) => {
      await restartDaemon(undefined, { env: { ...daemonEnv(), MODEL: 'opus summarize' } });
      const command = agent === 'codex' ? fakeCodexAgent(home) : fakeClaude(home);
      const profile = (args: string) =>
        setConfig({ agents: { fake: { command: command + ' ' + args, resume: null } } });
      const { projectId, view, parser, enable } = plan();
      daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'remove', stepId: view().steps[1]!.id }],
      });
      await profile(options);
      enable('Review the parser.');
      await waitFor(() => !!view().steps[0]!.sessionId || !!view().autopilot!.failures.length);
      expect(view().sessionIds).toEqual([]);
      expect(view().steps[0]!.sessionId).toBeNull();
      expect(view().autopilot!.failures).toEqual([
        { stepIds: [parser], message: expect.stringMatching(warning) },
      ]);
      await profile('--model "$MODEL"');
      expect(view().autopilot!.failures).toHaveLength(1);
      enable('Review the parser.');
      await waitFor(() => !!view().steps[0]!.sessionId);
      const id = view().steps[0]!.sessionId!;
      await waitFor(() => !!daemon.sessions.agentTerminal(id));
      const args = await waitForAgentArgs(() =>
        daemon.host.buffer(daemon.sessions.agentTerminal(id)!.id),
      );
      expect(args.slice(0, 2)).toEqual(['--model', 'opus summarize']);
      expect(args).toContainEqual(expect.stringContaining(parser!));
    },
  );

  const startWithModel = async (model: string, value = '$MODEL') => {
    const env = { ...daemonEnv(), MODEL: model };
    await restartDaemon(undefined, { env });
    const command = fakeClaude(home);
    await setConfig({
      agents: {
        fake: {
          command: command + ' --model ' + value,
          resume: command + ' --resume {id} --model $MODEL',
        },
      },
    });
    const { id: projectId } = daemon.projects.create({ name: 'Parser' });
    const { id } = await client.request('sessions.create', { cwd: repo, projectId });
    const output = () => daemon.host.buffer(daemon.sessions.agentTerminal(id)!.id);
    const args = await waitForAgentArgs(output);
    const hook = (event: string) =>
      client.request(
        'hooks.event',
        hookEvent(event, { session_id: 'original' }, { sessionEnv: id, ...agentChain(id) }),
      );
    await hook('SessionStart');
    return { id, env, args, output, hook };
  };

  it('reserves a Claude task split from a model variable and asks the owner after restart', async () => {
    const { id, args } = await startWithModel('opus summarize');
    expect(args.slice(0, 3)).toEqual(['--model', 'opus', 'summarize']);
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
    await restartDaemon();
    expect(daemon.sessions.get(id)).toMatchObject({ state: 'ended', needsReopen: false });
    expect(daemon.store.activityOf([id])).toContainEqual(
      expect.objectContaining({ text: expect.stringMatching(/shell.*resubmit/i) }),
    );
  });

  it.each([
    ['launch', 'UserPromptSubmit'],
    ['resume', 'Interrupt'],
  ])('warns about a possible split task on %s until %s', async (phase, event) => {
    const { id, env, args, output, hook } = await startWithModel(
      'opus',
      phase === 'resume' ? '"$MODEL"' : '$MODEL',
    );
    expect(args.slice(0, 2)).toEqual(['--model', 'opus']);
    if (phase === 'resume') {
      expect(daemon.sessions.hasPendingPrompt(id)).toBe(false);
      await restartDaemon(undefined, { env });
      await waitFor(() => !daemon.sessions.get(id).needsReopen);
      await waitForAgentArgs(output);
      await hook('SessionStart');
    }
    await daemon.sessions.expireStarts(Date.now());
    expect(daemon.sessions.overdueStarts()).toEqual([]);
    await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
    const { session } = await client.request('overview.get', { sessionId: id });
    expect(session).toMatchObject({ state: 'needs_you', attentionKind: 'startup' });
    expect(session.attention).toMatch(/shell.*split/i);
    expect(session.attention).toMatch(/project slot/i);
    expect(session.attention).toMatch(/quote.*model/i);
    expect(session.attention).toMatch(/stop/i);
    expect(daemon.sessions.get(id).state).toBe('idle');
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
    await hook(event);
    expect(daemon.sessions.overdueStarts()).toEqual([]);
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(false);
  });

  it.each(['SessionEnd', 'SessionStart'])(
    'asks the owner for a shell-expanded Codex task after only %s',
    async (event) => {
      const command = fakeCodexAgent(home);
      await setConfig({
        agents: {
          fake: {
            command: command + ' -- "Check $HOME for changes."',
            resume: command + ' --resume {id}',
          },
        },
      });
      const { id: projectId } = daemon.projects.create({ name: 'Parser' });
      const { id } = await client.request('sessions.create', { cwd: repo, projectId });
      const args = await waitForAgentArgs(() =>
        daemon.host.buffer(daemon.sessions.agentTerminal(id)!.id),
      );
      expect(args).toContainEqual(expect.stringMatching(/^Check (?!\$HOME).+ for changes\.$/));
      expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
      await restartDaemon(() => {
        const hook = hookEvent(
          event,
          { session_id: 'original' },
          { sessionEnv: id, agent: 'codex' },
        );
        writeFileSync(paths.spool, JSON.stringify(hook) + '\n');
      });
      expect(daemon.sessions.get(id)).toMatchObject({
        state: 'ended',
        needsReopen: false,
        agentSessionId: event === 'SessionStart' ? 'original' : null,
      });
      expect(daemon.store.activityOf([id])).toContainEqual(
        expect.objectContaining({ text: expect.stringMatching(/shell.*resubmit/i) }),
      );
      await restartDaemon();
      expect(daemon.sessions.get(id).state).toBe('ended');
    },
  );

  it.each([
    [undefined, "'Check $HOME for changes.'"],
    [undefined, '"Check \\$HOME for changes."'],
    ['Check $HOME for changes.', '"Check $HOME for changes."'],
  ])('keeps the literal task %j from profile %s when resume expands it', async (prompt, task) => {
    const { id, open, send, restart, profile } = await startCodexProject(prompt, task);
    await profile(' -- "Check $HOME for changes."');
    await blockedRestart(id);
    expect(open).not.toHaveBeenCalled();
    await restart();
    await waitFor(() => send.mock.calls.length > 0);
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('Check $HOME for changes.'),
    );
  });

  it.each(['sessions.reopen', 'sessions.reopenAll'] as const)(
    'blocks a different Codex task until the owner corrects the profile and retries with %s',
    async (method) => {
      const { id, open, send, profile } = await startCodexProject();
      await profile(' -- "Welcome back"');
      await blockedRestart(id);
      const retry = () =>
        method === 'sessions.reopen'
          ? client.request(method, { sessionId: id })
          : client.request(method, {});
      await expect(retry()).rejects.toThrow(/profile.*assignment/i);
      expect(open).not.toHaveBeenCalled();
      expect(daemon.sessions.launchOf(id)).toBeUndefined();
      await profile();
      await retry();
      await waitFor(() => send.mock.calls.length > 0);
      expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Check the parser.'));
      expect(send.mock.calls[0]![0]).not.toContain('model = fast');
      expect(send.mock.calls[0]![0]).not.toContain(fakeAgent);
    },
  );

  it('blocks even a matching Codex task after an inbox submission', async () => {
    const { id, projectId, send, restart, profile } = await startCodexProject();
    await restart();
    await waitFor(() => send.mock.calls.length > 0);
    await profile(' -- "Check the parser."');
    await blockedRestart(id);
    propose(projectId, id);
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
    await profile();
    await client.request('sessions.reopen', { sessionId: id });
    await waitFor(() => daemon.sessions.queueOpen(id));
    await daemon.sessions.refreshAgents();
    expect(send).toHaveBeenCalledOnce();
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
  });

  it('checks ownership of the original steps again after a blocked restart', async () => {
    const { id, projectId, hook, view } = await launch();
    await hook('SessionStart');
    daemon.projects.setAutopilot({ projectId, enabled: false, prompt: null, limit: 1 });
    const command = fakeClaude(home);
    const profile = (task: string) =>
      setConfig({ agents: { fake: { command, resume: command + ' --resume {id}' + task } } });
    await profile(' "Welcome back"');
    await blockedRestart(id);
    const change = daemon.projects.changePlan({
      projectId,
      changes: [{ kind: 'assign', stepId: view().steps[0]!.id, sessionId: null }],
    });
    if (!change.applied) await daemon.projects.confirmChange(change.pending.id, 'Unassign Parser');
    await profile('');
    await expect(client.request('sessions.reopen', { sessionId: id })).rejects.toThrow(
      /assignment changed/i,
    );
    expect(daemon.sessions.launchOf(id)).toBeUndefined();
  });

  it('keeps the slot without repeating a Codex profile prompt supplied by the resume command', async () => {
    const { id, send, restart } = await startCodexProject();
    await restart(' -- "Check the parser."');
    const args = await waitForAgentArgs(() =>
      daemon.host.buffer(daemon.sessions.agentTerminal(id)!.id),
    );
    expect(args).toContain('Check the parser.');
    await daemon.sessions.refreshAgents();
    await setImmediate();
    expect(send).not.toHaveBeenCalled();
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
    const shown = () => daemon.sessions.asShown([daemon.sessions.get(id)])[0]!;
    await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
    expect(shown().attention ?? '').not.toMatch(/holds a project slot/i);
    await restart();
    await daemon.sessions.refreshAgents();
    await setImmediate();
    expect(send).not.toHaveBeenCalled();
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
    await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
    expect(shown().attention).toMatch(/holds a project slot/i);
  });

  it('blocks another task-bearing resume after the shell submitted a refused Codex assignment', async () => {
    const { id, send, restart } = await startCodexProject();
    send.mockResolvedValueOnce(false);
    await restart();
    await waitFor(() => send.mock.calls.length > 0 && !daemon.sessions.hasPendingPrompt(id));
    await restart(' -- "Check the parser."');
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
    await blockedRestart(id);
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
    expect(send).toHaveBeenCalledOnce();
  });

  it('releases a refused first assignment and retries it in a manual project', async () => {
    const { id, projectId, send, refuse } = await startCodexProject('Check the examples');
    await refuse(async () => {
      expect(daemon.sessions.queueOpen(id)).toBe(true);
      expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Check the examples'));
      expect(send.mock.calls[0]![0]).not.toContain('Check the parser.');
      expect(daemon.sessions.hasPendingPrompt(id)).toBe(false);
      expect(oneLine(daemon.host.buffer(daemon.sessions.agentTerminal(id)!.id))).not.toContain(
        'Check the examples',
      );
      daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'add', title: 'Docs', sessionId: null, after: null }],
      });
      await setImmediate();
      await setImmediate();
      expect(send).toHaveBeenCalledOnce();
    });
    await waitFor(() => send.mock.calls.length > 1);
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
  });

  it('backs off after an inbox fails to open and retries the original first assignment', async () => {
    const { id, open, send, restart } = await startCodexProject();
    const connection = Promise.withResolvers<never>();
    open.mockImplementationOnce(() => connection.promise);
    await restart();
    await waitFor(() => open.mock.calls.length > 0);
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      connection.reject(new Error('Inbox temporarily unavailable'));
      await setImmediate();
      expect(daemon.sessions.hasPendingPrompt(id, true)).toBe(true);
      expect(daemon.sessions.hasPendingPrompt(id)).toBe(false);
      daemon.notifier.changed('projects');
      await setImmediate();
      await setImmediate();
      expect(open).toHaveBeenCalledOnce();
      expect(send).not.toHaveBeenCalled();
      vi.advanceTimersByTime(60_000);
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => send.mock.calls.length > 0);
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Check the parser.'));
    expect(oneLine(daemon.host.buffer(daemon.sessions.agentTerminal(id)!.id))).not.toContain(
      '[sessionhub restart]',
    );
    await restart();
    await daemon.sessions.refreshAgents();
    expect(send).toHaveBeenCalledOnce();
  });

  const deferredProfile = async (
    block: 'pause' | 'late pause' | 'missing declaration' | 'pending proposal',
  ) => {
    const task = await launch();
    const { id, view, hook, projectId, assignment } = task;
    await hook('SessionStart');
    const stepId = view().steps[0]!.id;
    const on = view().steps[1]!.id;
    if (block !== 'missing declaration')
      daemon.projects.changePlan({ projectId, changes: [{ kind: 'remove', stepId: on }] });
    const command = slashed(join(home, 'claude'));
    writeFileSync(
      command,
      `#!/bin/sh\nprintf '%s\\0' "$@" >> "$0.args"\nexec ${fakeAgentCommand} "$@"\n`,
      { mode: 0o755 },
    );
    const argument = assignment.split('\n').map(shellQuote).join("$'\\n'");
    const restart = () => restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/bash' } });
    await setConfig({
      agents: {
        fake: { command, resume: command + ' --resume {id} -- ' + argument },
      },
    });
    const pause = () =>
      daemon.projects.setAutopilot({ projectId, enabled: false, prompt: null, limit: 1 });
    const duringLaunch = block !== 'pause';
    const output = TerminalHost.prototype.waitForOutput;
    const ready = vi.spyOn(TerminalHost.prototype, 'waitForOutput');
    const resume = vi.spyOn(SessionService.prototype, 'resumeAfterStart');
    const submittedAtWrite: boolean[] = [];
    const original = TerminalHost.prototype.write;
    const write = vi.spyOn(TerminalHost.prototype, 'write').mockImplementation(function (
      this: TerminalHost,
      ...args
    ) {
      if (args[1].includes('Original owner instructions'))
        submittedAtWrite.push(daemon.sessions.hasSubmittedPrompt(daemon.sessions.get(id)));
      return original.call(this, ...args);
    });
    onTestFinished(() => write.mockRestore());
    try {
      if (duringLaunch)
        ready.mockImplementationOnce(async function (this: TerminalHost, ...args) {
          await output.call(this, ...args);
          if (block === 'missing declaration')
            daemon.projects.changePlan({
              projectId,
              changes: [
                { kind: 'wait', stepId, on, reason: 'Check the documentation' },
                { kind: 'remove', stepId: on },
              ],
            });
          else if (block === 'pending proposal') propose(projectId, id);
          else pause();
        });
      else pause();
      await restart();
      await resume.mock.results[0]!.value;
      if (duringLaunch) expect(ready).toHaveBeenCalledOnce();
      else expect(ready).not.toHaveBeenCalled();
    } finally {
      ready.mockRestore();
      resume.mockRestore();
    }
    expect(submittedAtWrite).toHaveLength(0);
    expect(daemon.sessions.hasSubmittedPrompt(daemon.sessions.get(id))).toBe(false);
    expect(daemon.sessions.get(id)).toMatchObject({ state: 'idle', needsReopen: true });
    expect(daemon.sessions.launchOf(id)).toBeUndefined();
    return { ...task, submittedAtWrite, restart };
  };

  it.each(['pause', 'late pause', 'missing declaration', 'pending proposal'] as const)(
    'defers a matching automatic resume task until ready with a slot (%s)',
    async (block) => {
      const { id, projectId, view, enable, output, assignment, submittedAtWrite, hook } =
        await deferredProfile(block);
      const release = daemon.projects.reserveStart(projectId);
      const reopen = vi.spyOn(daemon.sessions, 'reopen');
      if (block === 'missing declaration')
        daemon.projects.changePlan({
          projectId,
          sessionId: id,
          changes: [
            { kind: 'declare', stepId: view().steps[0]!.id, waitsFor: [], repository: null },
          ],
        });
      else if (block === 'pending proposal') {
        daemon.store.deletePendingChange('change');
        daemon.notifier.changed('projects');
      } else enable('Changed instructions');
      await setImmediate();
      await setImmediate();
      expect(reopen).not.toHaveBeenCalled();
      release();
      await waitFor(() => !daemon.sessions.get(id).needsReopen);
      await waitForAgentOutput(output, 'fake agent ready');
      const args = readFileSync(join(home, 'claude.args'), 'utf8').split('\0').slice(0, -1);
      expect(args.slice(args.indexOf('--') + 1)).toEqual([assignment]);
      const send = vi.fn(async () => true);
      daemon.sessions.setInbox(id, { open: async () => ({ send, close: () => {} }) });
      await hook('SessionStart');
      await daemon.sessions.refreshAgents();
      await setImmediate();
      expect(reopen).toHaveBeenCalledOnce();
      expect(submittedAtWrite).toEqual([true]);
      expect(send).not.toHaveBeenCalled();
      expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
    },
  );

  it('drops a deferred automatic resume when the session loses its assignment', async () => {
    const { view, projectId, enable, submittedAtWrite, restart } = await deferredProfile('pause');
    const change = daemon.projects.changePlan({
      projectId,
      changes: [{ kind: 'remove', stepId: view().steps[0]!.id }],
    });
    if (!change.applied) await daemon.projects.confirmChange(change.pending.id, 'Remove Parser');
    const reopen = vi.spyOn(daemon.sessions, 'reopen');
    enable('Changed instructions');
    await setImmediate();
    await setImmediate();
    expect(reopen).not.toHaveBeenCalled();
    expect(submittedAtWrite).toHaveLength(0);
    const resume = vi.spyOn(SessionService.prototype, 'resumeAfterStart');
    try {
      await restart();
      await resume.mock.results[0]!.value;
    } finally {
      resume.mockRestore();
    }
    expect(submittedAtWrite).toHaveLength(0);
  });

  const finishDocsTurn = async (docs: string) => {
    await waitFor(() => !!daemon.sessions.agentTerminal(docs));
    await waitForAgentArgs(() => daemon.host.buffer(daemon.sessions.agentTerminal(docs)!.id));
    await daemon.sessions.refreshAgents();
    for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop'])
      await client.request(
        'hooks.event',
        hookEvent(event, { session_id: 'docs' }, { sessionEnv: docs, ...agentChain(docs) }),
      );
  };

  it.each(['before restart', 'while the inbox opens'])(
    'keeps the automatic assignment through a Git question asked %s',
    async (when) => {
      const { id, view, hook, assignment, restart } = await start();
      if (when === 'before restart') askOwner(id);
      const { send, settle } = await restart();
      const inbox = { send, close: () => {} };
      const open = vi.fn(async () => inbox);
      if (when === 'before restart') askOwner(id);
      else
        open.mockImplementationOnce(async () => {
          askOwner(id);
          return inbox;
        });
      daemon.sessions.setInbox(id, { open });
      await hook('SessionStart');
      await settle();
      expect(send).not.toHaveBeenCalled();
      expect(daemon.sessions.hasPendingPrompt(id, true)).toBe(true);
      expect(daemon.sessions.hasPendingPrompt(id)).toBe(false);
      if (when === 'before restart') {
        await client.request(
          'hooks.event',
          hookEvent(
            'Notification',
            { session_id: 'original', notification_type: 'idle_prompt' },
            { sessionEnv: id, ...agentChain(id) },
          ),
        );
        await settle();
        expect(daemon.sessions.hasPendingPrompt(id, true)).toBe(true);
      }
      await waitFor(() => !!view().steps[1]!.sessionId);
      await finishDocsTurn(view().steps[1]!.sessionId!);
      await settle();
      expect(send).not.toHaveBeenCalled();
      resolveQuestion(id);
      await waitFor(() => send.mock.calls.length > 0);
      await settle();
      expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(assignment));
    },
  );

  it('retries a manual Codex assignment on a reconnected queue after a pending proposal closes', async () => {
    const { id, projectId, send, restart } = await startCodexProject();
    propose(projectId, id);
    await restart();
    await daemon.sessions.refreshAgents();
    expect(send).not.toHaveBeenCalled();
    expect(daemon.sessions.hasPendingPrompt(id, true)).toBe(true);
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(false);
    daemon.store.deletePendingChange('change');
    daemon.notifier.changed('projects');
    await waitFor(() => send.mock.calls.length > 0);
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Check the parser.'));
  });

  it.each(['automatic', 'manual'])(
    'rechecks the limit only for automatic recovery when another session starts during inbox open (%s)',
    async (source) => {
      const { id, view, projectId, hook, assignment, restart } = await start(
        source === 'manual' ? 'Check the parser' : undefined,
      );
      const { send, settle } = await restart();
      const inbox = { send, close: () => {} };
      const open = vi
        .fn(async () => inbox)
        .mockImplementationOnce(async () => {
          await client.request('sessions.create', {
            cwd: repo,
            projectId,
            stepIds: [view().steps[1]!.id],
          });
          return inbox;
        });
      daemon.sessions.setInbox(id, { open });
      await hook('SessionStart');
      await settle();
      const docs = view().steps[1]!.sessionId!;
      expect(docs).toBeTruthy();
      expect(send).toHaveBeenCalledTimes(source === 'manual' ? 1 : 0);
      await finishDocsTurn(docs);
      await waitFor(() => send.mock.calls.length > 0);
      await settle();
      expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(assignment));
    },
  );

  it.each(['before restart', 'while the inbox opens'])(
    'defers an automatic assignment when a prerequisite is added %s',
    async (when) => {
      const { id, view, projectId, hook, assignment, restart } = await start();
      const stepId = view().steps[0]!.id;
      const on = view().steps[1]!.id;
      const block = () =>
        daemon.projects.changePlan({
          projectId,
          sessionId: id,
          changes: [
            { kind: 'wait', stepId, on, reason: 'Check the documentation' },
            { kind: 'declare', stepId, waitsFor: [on], repository: null },
          ],
        });
      if (when === 'before restart') block();
      const { send, settle } = await restart();
      if (when === 'while the inbox opens') {
        const inbox = { send, close: () => {} };
        const open = vi
          .fn(async () => inbox)
          .mockImplementationOnce(async () => {
            block();
            return inbox;
          });
        daemon.sessions.setInbox(id, { open });
      }
      await hook('SessionStart');
      await settle();
      expect(send).not.toHaveBeenCalled();
      await waitFor(() => !!view().steps[1]!.sessionId);
      const docs = view().steps[1]!.sessionId!;
      await finishDocsTurn(docs);
      await settle();
      expect(send).not.toHaveBeenCalled();
      daemon.projects.request(
        projectId,
        { kind: 'reportStep', stepId: on, state: 'done', links: [] },
        { sessionId: docs, confirmed: [] },
      );
      await waitFor(() => send.mock.calls.length > 0);
      await settle();
      expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(assignment));
    },
  );

  it.each(['before restart', 'while the inbox opens', 'after refusal'])(
    'keeps the original automatic assignment when paused %s',
    async (when) => {
      const { id, view, projectId, hook, assignment, enable, restart } = await start();
      daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'remove', stepId: view().steps[1]!.id }],
      });
      const pause = () =>
        daemon.projects.setAutopilot({ projectId, enabled: false, prompt: null, limit: 1 });
      if (when === 'before restart') pause();
      const { send, settle } = await restart();
      const opening = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const open = vi.fn(async () => {
        opening.resolve();
        if (when === 'while the inbox opens') await release.promise;
        return { send, close: () => {} };
      });
      daemon.sessions.setInbox(id, { open });
      if (when === 'after refusal') send.mockResolvedValueOnce(false);
      await hook('SessionStart');
      if (when === 'while the inbox opens') {
        await opening.promise;
        pause();
        release.resolve();
      }
      await settle();
      if (when === 'after refusal') {
        pause();
        expect(send).toHaveBeenCalledOnce();
        expect(oneLine(daemon.host.buffer(daemon.sessions.agentTerminal(id)!.id))).not.toContain(
          '[sessionhub restart]',
        );
        send.mockClear();
      }
      expect(send).not.toHaveBeenCalled();
      expect(daemon.sessions.hasPendingPrompt(id, true)).toBe(true);
      const next = await restart();
      await hook('SessionStart');
      await next.settle();
      expect(next.send).not.toHaveBeenCalled();
      enable('Different instructions');
      await waitFor(() => next.send.mock.calls.length > 0);
      expect(next.send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(assignment));
    },
  );

  it.each([
    [' -- "Check the parser."', 'Check the parser.'],
    [' summarize', 'summarize'],
  ])(
    'does not repeat a Claude profile task %s when the resume command stops supplying it',
    async (suffix, task) => {
      const program = fakeClaude(home);
      const profile = (resume: string) =>
        setConfig({
          agents: {
            fake: {
              command: program + suffix,
              resume: program + ' --resume {id}' + resume,
            },
          },
        });
      await profile(' "Welcome back"');
      const { id: projectId } = daemon.projects.create({ name: 'Parser' });
      const { id } = await client.request('sessions.create', { cwd: repo, projectId });
      const output = () => daemon.host.buffer(daemon.sessions.agentTerminal(id)!.id);
      const checkIn = () =>
        client.request(
          'hooks.event',
          hookEvent(
            'SessionStart',
            { session_id: 'original' },
            { sessionEnv: id, ...agentChain(id) },
          ),
        );
      expect(await waitForAgentArgs(output)).toContain(task);
      await checkIn();
      expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
      await blockedRestart(id);
      await profile(' "' + task + '"');
      const send = vi.fn(async (_text: string) => true);
      for (const supplied of [true, false]) {
        await restartDaemon();
        await waitFor(() => !daemon.sessions.get(id).needsReopen);
        const args = await waitForAgentArgs(output);
        expect(args.includes(task)).toBe(supplied);
        daemon.sessions.setInbox(id, { open: async () => ({ send, close: () => {} }) });
        const continuations = vi.spyOn(daemon.sessions, 'continueAfterRestart');
        await checkIn();
        await Promise.all(continuations.mock.results.map(({ value }) => value));
        expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
        expect(send).not.toHaveBeenCalled();
        await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
        if (supplied) expect(daemon.sessions.overdueStarts()).toEqual([]);
        else expect(daemon.sessions.overdueStarts()[0]?.attention).toContain('Check Claude');
        if (supplied) await profile('');
      }
    },
  );

  it('rechecks project capacity before retrying a refused first assignment after restart', async () => {
    const { id, projectId, send, open, restart } = await startCodexProject();
    daemon.projects.setAutopilot({ projectId, enabled: true, prompt: null, limit: 1 });
    send.mockResolvedValueOnce(false);
    await restart();
    await waitFor(() => send.mock.calls.length > 0 && !daemon.sessions.hasPendingPrompt(id));
    const release = Promise.withResolvers<void>();
    open.mockImplementationOnce(async () => {
      await release.promise;
      return { send, close: () => {} };
    });
    const delivery = vi.spyOn(SessionService.prototype, 'deliverToAgent');
    onTestFinished(() => delivery.mockRestore());
    await restart();
    await waitFor(() => open.mock.calls.length > 1);
    const started = daemon.projects.reserveStart(projectId);
    release.resolve();
    expect(await delivery.mock.results[0]!.value).toBe(false);
    expect(send).toHaveBeenCalledOnce();
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(false);
    send.mockRejectedValueOnce(new Error('Lost inbox reply'));
    started();
    await waitFor(() => send.mock.calls.length > 1);
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    await restart();
    await daemon.sessions.refreshAgents();
    await setImmediate();
    expect(send).toHaveBeenCalledTimes(2);
    expect(daemon.sessions.hasPendingPrompt(id)).toBe(true);
  });

  it('withdraws a refused first assignment on an owner interruption', async () => {
    const { id, send, refuse } = await startCodexProject();
    await refuse(async () => {
      await client.request(
        'hooks.event',
        hookEvent(
          'Interrupt',
          { session_id: 'original' },
          {
            sessionEnv: id,
            agent: 'codex',
            searchPath: process.env.PATH,
          },
        ),
      );
    });
    await setImmediate();
    await setImmediate();
    expect(send).toHaveBeenCalledOnce();
    expect(daemon.sessions.hasPendingPrompt(id, true)).toBe(false);
  });

  it.each(['accepted', 'uncertain'])(
    'holds the slot across restarts after one %s assignment',
    async (result) => {
      const { id, projectId, view, hook, assignment, restart } = await start();
      const first = await restart();
      await first.settle();
      expect(first.send).not.toHaveBeenCalled();
      expect(view().sessionIds).toEqual([id]);
      expect(view().starting).toBeUndefined();
      const second = await restart();
      if (result === 'uncertain') second.send.mockRejectedValueOnce(new Error('Lost inbox reply'));
      await hook('SessionStart');
      await hook('SessionStart');
      await second.settle();
      expect(second.send).toHaveBeenCalledOnce();
      const [message] = second.send.mock.calls[0]!;
      expect(message).toContain(assignment);
      expect(message).not.toContain('Updated owner instructions');
      expect(view().sessionIds).toEqual([id]);
      if (result === 'uncertain')
        daemon.projects.changePlan({
          projectId,
          sessionId: id,
          changes: [{ kind: 'remove', stepId: view().steps[0]!.id }],
        });
      const third = await restart();
      await hook('SessionStart');
      await third.settle();
      expect(third.send).not.toHaveBeenCalled();
      await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
      expect(daemon.sessions.overdueStarts()).toEqual([]);
      const terminal = daemon.sessions.agentTerminal(id)!;
      daemon.sessions.ownerTypes(terminal.id, 'owner input\r');
      await waitForAgentOutput(() => daemon.host.buffer(terminal.id), 'got: owner input');
      await third.settle();
      expect(view().sessionIds).toEqual([id]);
      expect(view().starting).toBeUndefined();
      await hook('Interrupt');
      await waitFor(() => !!view().steps.find((step) => step.title === 'Docs')?.sessionId);
    },
  );

  it('lets the reporting hook exit before choosing the terminal recipient', async () => {
    const { id, hook, restart } = await start();
    const { settle } = await restart();
    daemon.sessions.setInbox(id, null);
    vi.spyOn(daemon.sessions, 'refreshAgents').mockResolvedValue();
    const delivery = vi.spyOn(daemon.sessions, 'deliverToAgent');
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      await hook('SessionStart');
      await setImmediate();
      expect(delivery).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
    } finally {
      vi.useRealTimers();
    }
    await settle();
    expect(delivery).toHaveBeenCalledOnce();
    const terminal = daemon.sessions.agentTerminal(id)!;
    await waitForAgentOutput(() => daemon.host.buffer(terminal.id), 'got: [sessionhub restart]');
  });

  it('withdraws the assignment when the first user prompt arrives while the inbox opens', async () => {
    const { id, hook, restart, view } = await start();
    const { send, settle } = await restart();
    const opening = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    daemon.sessions.setInbox(id, {
      open: async () => {
        opening.resolve();
        await release.promise;
        return { send, close: () => {} };
      },
    });
    try {
      await hook('SessionStart');
      await opening.promise;
      await hook('UserPromptSubmit');
    } finally {
      release.resolve();
    }
    await settle();
    expect(send).not.toHaveBeenCalled();
    expect(view().sessionIds).toEqual([id]);
    await hook('Stop');
    await waitFor(() => !!view().steps[1]?.sessionId);
  });

  it.each(['new turn', 'other conversation', 'interrupted'])(
    'drops an obsolete assignment after %s',
    async (change) => {
      const { hook, restart, view } = await start();
      const { send, settle } = await restart();
      if (change === 'new turn') await hook('UserPromptSubmit');
      if (change === 'interrupted') await hook('Interrupt');
      await hook('SessionStart', change === 'other conversation' ? 'other' : 'original');
      await settle();
      expect(send).not.toHaveBeenCalled();
      if (change === 'new turn') await hook('Stop');
      await waitFor(() => !!view().steps[1]?.sessionId);
    },
  );
});

describe('project capacity during interrupted turn recovery', () => {
  useDaemon();

  it.each(['accepted', 'uncertain', 'refused', 'cancelled'])(
    'keeps one slot until the continuation ends or is cancelled (%s)',
    async (result) => {
      const command = result === 'cancelled' ? fakeAgentCommand : fakeCodexAgent(home);
      await setConfig({
        agents: {
          fake: { command, resume: `${command} --resume {id}` },
        },
        remindToReport: false,
      });
      const {
        session: { id },
      } = await startSession();
      const hook = (event: string) =>
        client.request(
          'hooks.event',
          hookEvent(
            event,
            { session_id: 'original' },
            {
              sessionEnv: id,
              agent: result === 'cancelled' ? 'claude' : 'codex',
              searchPath: process.env.PATH,
            },
          ),
        );
      await hook('SessionStart');
      await hook('UserPromptSubmit');
      expect(daemon.sessions.get(id).state).toBe('working');
      const { id: projectId } = daemon.projects.create({ name: 'Parser', fromSessionId: id });
      if (result === 'accepted' || result === 'uncertain')
        daemon.store.setHostQuestion('pr', 'thread', 'Keep the old parser?', Date.now(), {
          sessionId: id,
          commentId: 1,
        });
      const view = () => daemon.projects.get(projectId);
      daemon.projects.request(
        projectId,
        { kind: 'addRepository', path: repo, name: 'repo' },
        { sessionId: null, confirmed: [] },
      );
      daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'add', title: 'Docs', sessionId: null, after: null }],
      });
      daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'declare', stepId: view().steps[0]!.id, waitsFor: [], repository: null }],
      });
      daemon.projects.setAutopilot({ projectId, enabled: true, prompt: null, limit: 1 });
      const release = Promise.withResolvers<void>();
      const original = SessionService.prototype.reopen;
      const reopen = vi
        .spyOn(SessionService.prototype, 'reopen')
        .mockImplementationOnce(async function (this: SessionService, ...args) {
          await release.promise;
          return original.apply(this, args);
        });
      const starts = vi.spyOn(SessionService.prototype, 'create');
      onTestFinished(() => starts.mockRestore());
      const send = vi.fn(async () => {
        if (result === 'uncertain') throw new Error('Inbox acknowledgement lost');
        return result !== 'refused';
      });
      const open = vi
        .spyOn(CodexInbox.prototype, 'open')
        .mockResolvedValue({ send, close: () => {} });
      onTestFinished(() => open.mockRestore());
      const held = async () => {
        daemon.notifier.changed('sessions');
        await setImmediate();
        await setImmediate();
        expect(starts).not.toHaveBeenCalled();
      };
      try {
        await restartDaemon();
        expect(reopen).toHaveBeenCalledWith(id, 'original');
        await held();
      } finally {
        release.resolve();
        reopen.mockRestore();
      }
      await waitFor(() => !daemon.sessions.get(id).needsReopen);
      const terminal = daemon.sessions.agentTerminal(id)!;
      await waitForAgentOutput(() => daemon.host.buffer(terminal.id), 'fake agent ready');
      if (result === 'cancelled') {
        await held();
        daemon.sessions.ownerTypes(terminal.id, 'own prompt\r');
      } else {
        await waitFor(() => send.mock.calls.length > 0);
        expect(daemon.sessions.queueOpen(id)).toBe(true);
        expect(send).toHaveBeenCalledOnce();
        if (result !== 'refused') {
          const shown = async () =>
            (await client.request('sessions.list', {})).find((session) => session.id === id)!;
          await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
          expect((await shown()).state).toBe('idle');
          if (result === 'uncertain')
            daemon.store.updateSession(id, {
              state: 'needs_you',
              attentionKind: 'review',
              attention: 'Keep the old parser?',
            });
          await held();
          if (result === 'uncertain') {
            await hook('SessionStart');
            expect(daemon.sessions.get(id).attentionKind).toBe('review');
            await held();
          }
          await restartDaemon();
          await waitFor(() => daemon.sessions.queueOpen(id));
          expect(daemon.store.pendingQuestions(id)).toHaveLength(1);
          if (result === 'uncertain') await hook('SessionStart');
          await held();
          daemon.store.clearHostQuestion('pr', 'thread');
          const alerts: string[] = [];
          client.on('session.alert', (alert) => alerts.push(alert.body));
          expect((await shown()).state).toBe('idle');
          const job = result === 'uncertain' ? vi.spyOn(daemon.host, 'runsJob') : null;
          try {
            await daemon.sessions.expireStarts(Date.now());
            job?.mockReturnValue(false);
            await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
          } finally {
            job?.mockRestore();
          }
          const warning = await shown();
          expect(warning).toMatchObject({ state: 'needs_you', attentionKind: 'startup' });
          expect(warning.attention).toMatch(/holds a project slot/i);
          expect(warning.attention).toMatch(/check Codex in this terminal/i);
          expect(warning.attention).toMatch(
            /only if Codex is running, idle and has no queued work/i,
          );
          expect((await client.request('overview.get', { sessionId: id })).session.attention).toBe(
            warning.attention,
          );
          await vi.waitFor(() => expect(alerts).toEqual([warning.attention]));
          const stored = daemon.sessions.get(id);
          expect(stored).toMatchObject({ state: 'idle', attention: null });
          for (const attentionKind of ['question', 'permission'] as const) {
            const request = {
              ...stored,
              state: 'needs_you' as const,
              attentionKind,
              attention: 'Allow?',
            };
            expect(daemon.sessions.asShown([request])).toEqual([request]);
          }
          const terminalId = daemon.sessions.agentTerminal(id)!.id;
          const output = () => daemon.host.buffer(terminalId);
          await waitForAgentOutput(output, 'fake agent ready');
          await client.request('terminals.write', { terminalId, data: 'Continue\r' });
          await waitForAgentOutput(output, 'got: Continue');
          expect((await shown()).attention).toBe(warning.attention);
          await held();
          expect(send).toHaveBeenCalledOnce();
          await hook('UserPromptSubmit');
          expect(await shown()).toMatchObject({ state: 'working', attention: null });
          expect(daemon.sessions.overdueStarts()).toEqual([]);
          await held();
          await hook('Stop');
        }
      }
      await waitFor(() => !!view().steps[0]?.sessionId);
      expect(starts).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledTimes(result === 'cancelled' ? 0 : 1);
    },
  );
});
