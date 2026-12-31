import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as afterScheduling } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateSessionParams, RpcClient } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { Daemon } from '../daemon.ts';
import { START_REPORT_MS } from '../sessions/session-service.ts';
import { fakeAgentCommand } from '../../test/helpers.ts';
import { fakeClaude, fakeCodexAgent, waitFor, waitForAgentArgs } from '../../test/review-daemon.ts';
import { gitTestEnv } from '../worktrees/test-repo.ts';

describe('a session that starts on steps of a project', () => {
  let home: string;
  let folder: string;
  let daemon: Daemon;
  let client: RpcClient;
  let projectId: string;
  let parser: string;
  let docs: string;

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'sessionhub-steps-'));
    folder = join(realpathSync(home), 'widgets');
    mkdirSync(folder);
    const paths = resolvePaths({
      HOME: realpathSync(home),
      SESSIONHUB_RUNTIME_DIR: join(home, 'run'),
    });
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(
      paths.config,
      JSON.stringify({
        agents: { fake: { command: fakeAgentCommand, resume: null } },
        defaultAgent: 'fake',
        hosts: { github: { enabled: false } },
        worktrees: { startSessionsInWorktree: false },
      }),
    );
    daemon = new Daemon({
      paths,
      env: { PATH: process.env.PATH, HOME: home, SHELL: '/bin/sh' },
      pollHosts: false,
    });
    await daemon.start();
    client = await connectToDaemon(paths, 2000);
    projectId = (await client.request('projects.create', { name: 'Export' })).id;
    await client.request('projects.changePlan', {
      projectId,
      changes: ['Docs', 'Parser'].map((title) => ({
        kind: 'add' as const,
        title,
        after: null,
        sessionId: null,
      })),
    });
    const id = (title: string) => steps().find((step) => step.title === title)!.id;
    [parser, docs] = [id('Parser'), id('Docs')];
  });

  afterEach(async () => {
    client.close();
    await daemon.stop();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const view = () => daemon.projects.get(projectId);
  const steps = () => view().steps;
  const holders = () => Object.fromEntries(steps().map((step) => [step.title, step.sessionId]));
  const start = (stepIds: string[], more: Partial<CreateSessionParams> = {}) =>
    client.request('sessions.create', { cwd: folder, projectId, stepIds, ...more });
  const docsWaits = () =>
    daemon.projects.changePlan({
      projectId,
      changes: [{ kind: 'wait', stepId: docs, on: parser, reason: 'Names the formats' }],
    });

  describe('automatic starts', () => {
    const set = (enabled: boolean, prompt: string | null = null, limit = 2) =>
      daemon.projects.setAutopilot({ projectId, enabled, prompt, limit });
    const register = (path: string) =>
      daemon.projects.request(
        projectId,
        { kind: 'addRepository', path, name: 'widgets' },
        { sessionId: null, confirmed: [] },
      );
    const declare = (...ids: string[]) =>
      daemon.projects.changePlan({
        projectId,
        changes: ids.map((stepId) => ({ kind: 'declare', stepId, waitsFor: [], repository: null })),
      });
    const initialize = () => {
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: folder, env: gitTestEnv });
      git('init', '-q', '-b', 'main');
      git('commit', '-q', '--allow-empty', '-m', 'Initial commit');
    };
    const promptFor = async (title: string) => {
      await waitFor(() => !!holders()[title] && !!daemon.sessions.agentTerminal(holders()[title]!));
      const terminal = daemon.sessions.agentTerminal(holders()[title]!)!;
      return (await waitForAgentArgs(() => daemon.host.buffer(terminal.id))).join(' ');
    };
    const failures = () => view().autopilot!.failures;

    it.each([
      ['automatic', 'claude', 'Stop'],
      ['automatic', 'claude', 'waiting'],
      ['manual steps', 'codex', 'Stop'],
      ['profile prompt', 'codex', 'Stop'],
      ['profile prompt', 'claude', 'Stop'],
      ['positional prompt', 'claude', 'Stop'],
      ['option only', 'claude', 'SessionStart'],
      ['no prompt', 'codex', 'SessionStart'],
      ['manual prompt', 'claude', 'Interrupt'],
      ['manual prompt', 'claude', 'idle_prompt'],
      ['manual prompt', 'claude', 'reopen'],
      ['no prompt', 'claude', 'SessionStart'],
    ] as const)(
      'counts the first prompt against the limit until work ends (%s, %s, %s)',
      async (kind, agent, end) => {
        initialize();
        register(folder);
        const suffix: Record<string, string> = {
          'profile prompt': ' -- "Check the parser."',
          'positional prompt': ' --model opus "Check the parser."',
          'option only': ' --append-system-prompt "Check the parser."',
        };
        if (agent === 'codex' || suffix[kind]) {
          const config = await client.request('config.get', {});
          const program = agent === 'codex' ? fakeCodexAgent(home) : fakeClaude(home);
          const command = program + (suffix[kind] ?? '');
          await client.request('config.set', {
            config: { ...config, agents: { ...config.agents, manual: { command, resume: null } } },
          });
        }
        let id: string;
        if (kind === 'automatic') {
          declare(parser);
          set(true, null, 1);
          await promptFor('Parser');
          id = holders().Parser!;
        } else {
          const session =
            kind === 'manual steps'
              ? await start([parser], { agent: 'manual' })
              : await client.request('sessions.create', {
                  cwd: folder,
                  projectId,
                  ...(agent === 'codex' || suffix[kind] ? { agent: 'manual' } : {}),
                  ...(kind === 'manual prompt' && { prompt: 'Check the parser.' }),
                });
          id = session.id;
          const terminal = daemon.sessions.agentTerminal(id)!;
          await waitForAgentArgs(() => daemon.host.buffer(terminal.id));
          set(true, null, 1);
        }
        const hook = (event: string, patch = {}) =>
          client.request('hooks.event', {
            agent,
            event,
            sessionEnv: id,
            ancestors: [],
            configDir: null,
            at: Date.now(),
            payload: { session_id: 'first', ...patch },
          });
        const starts = vi.spyOn(daemon.sessions, 'create');
        declare(docs);
        await hook('SessionStart');
        expect(daemon.sessions.get(id).state).toBe('idle');
        await afterScheduling();
        await afterScheduling();
        if (end !== 'SessionStart') {
          expect(starts).not.toHaveBeenCalled();
          if (end === 'Stop' || end === 'waiting') {
            await hook('UserPromptSubmit');
            expect(daemon.sessions.get(id).state).toBe('working');
            await afterScheduling();
            expect(starts).not.toHaveBeenCalled();
            if (end === 'waiting')
              await client.request('mcp.call', {
                caller: { sessionEnv: id, parentPid: 0 },
                tool: 'end_turn',
                args: { waiting_for: 'external', waiting_on: 'CI' },
              });
            await hook('Stop', { stop_hook_active: true });
            expect(daemon.sessions.get(id).state).toBe(end === 'waiting' ? 'waiting' : 'idle');
          } else if (end === 'idle_prompt') {
            await hook('Notification', { notification_type: 'idle_prompt' });
          } else if (end === 'reopen') {
            set(false);
            await daemon.sessions.stop(id);
            await daemon.sessions.reopen(id);
            const terminal = daemon.sessions.agentTerminal(id)!;
            await waitForAgentArgs(() => daemon.host.buffer(terminal.id));
            await hook('SessionStart');
            set(true, null, 1);
          } else await hook('Interrupt');
        }
        expect(await promptFor('Docs')).toContain(docs);
        expect(view().sessionIds).toHaveLength(2);
      },
    );

    it('uses separate worktrees and the effective prompt at each start, including a blank override', async () => {
      initialize();
      register(folder);
      const config = await client.request('config.get', {});
      await client.request('config.set', { config: { ...config, autopilotPrompt: 'Run lint' } });
      declare(parser);
      set(true);
      const parserPrompt = await promptFor('Parser');
      expect(parserPrompt).toContain(parser);
      expect(parserPrompt).toContain('Run lint');
      expect(parserPrompt).not.toContain(docs);
      const first = daemon.sessions.get(holders().Parser!);
      expect(first.agent).toBe('fake');
      expect(first.cwd).not.toBe(folder);
      expect(first.createdWorktree?.path).toBe(first.cwd);
      set(true, '');
      declare(docs);
      const docsPrompt = await promptFor('Docs');
      expect(docsPrompt).toContain(docs);
      expect(docsPrompt).not.toContain('Run lint');
      expect(daemon.sessions.get(holders().Docs!).cwd).not.toBe(first.cwd);
      expect(failures()).toEqual([]);
    });

    it('leaves room for manual reservations, even across repeated changes', async () => {
      initialize();
      register(folder);
      declare(parser, docs);
      const manual = daemon.projects.reserveSteps(projectId, [docs], false);
      set(true, 'Follow the guide', 1);
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      expect(view().starting).toEqual([docs]);
      manual.cancel();
      expect(await promptFor('Parser')).toContain('Follow the guide');
      expect(holders().Docs).toBeNull();
      expect(view().starting).toBeUndefined();
    });

    it('counts a manual session without steps from placement through startup', async () => {
      initialize();
      register(folder);
      declare(parser);
      const manual = daemon.sessions.create({ projectId, cwd: folder });
      set(true, null, 1);
      const session = await manual;
      expect(view().starting).toBeUndefined();
      expect(view().sessionIds).toEqual([session.id]);
      daemon.store.updateSession(session.id, { state: 'waiting' });
      daemon.notifier.changed('sessions');
      await promptFor('Parser');
      expect(view().sessionIds).toHaveLength(2);
    });

    it('starts independent groups in parallel without duplicating a manual or automatic start', async () => {
      initialize();
      register(folder);
      declare(parser, docs);
      const release = Promise.withResolvers<void>();
      const opened = new Set<string>();
      const delay = async (id: string) => {
        opened.add(id);
        await release.promise;
      };
      vi.spyOn(daemon.host, 'waitForOutput')
        .mockImplementationOnce(delay)
        .mockImplementationOnce(delay);
      set(true);
      try {
        await waitFor(() => opened.size === 2);
        await expect(start([parser])).rejects.toMatchObject({ code: 'step_taken' });
        expect(view().sessionIds).toHaveLength(2);
        expect(holders().Parser).not.toBe(holders().Docs);
      } finally {
        release.resolve();
      }
      await Promise.all(['Parser', 'Docs'].map(promptFor));
      expect(view().sessionIds).toHaveLength(2);
    });

    it('prevents a paused launch even after the shell opens', async () => {
      initialize();
      register(folder);
      declare(parser);
      const opened = Promise.withResolvers<void>();
      vi.spyOn(daemon.host, 'waitForOutput').mockImplementationOnce(async () => {
        set(false);
        opened.resolve();
      });
      const writes = vi.spyOn(daemon.host, 'write');
      set(true);
      await opened.promise;
      await waitFor(() => !holders().Parser && !view().starting);
      expect(writes).not.toHaveBeenCalled();
      expect(failures()).toEqual([]);
    });

    it('cancels a start when another step becomes a prerequisite before launch', async () => {
      initialize();
      register(folder);
      declare(docs);
      const writes = vi.spyOn(daemon.host, 'write');
      vi.spyOn(daemon.host, 'waitForOutput').mockImplementationOnce(async () => {
        docsWaits();
      });
      set(true);
      await waitFor(() => !!steps()[1]?.waits && !holders().Docs && !view().starting);
      expect(writes).not.toHaveBeenCalled();
      expect(failures()).toEqual([]);
    });

    it('archives an automatic start that fails in the shell and holds the steps for an explicit retry', async () => {
      initialize();
      register(folder);
      declare(parser, docs);
      daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'recommend', stepIds: [docs, parser], reason: 'One feature' }],
      });
      const config = await client.request('config.get', {});
      await client.request('config.set', {
        config: {
          ...config,
          agents: { fake: { command: 'node --sessionhub-invalid-option', resume: null } },
        },
      });
      const starts = vi.spyOn(daemon.sessions, 'create');
      set(true);
      await waitFor(() => starts.mock.results.length > 0);
      const { id } = await starts.mock.results[0]!.value;
      const terminal = daemon.sessions.agentTerminal(id)!;
      await waitFor(() => daemon.host.buffer(terminal.id).includes('bad option'));
      await vi.waitFor(async () => {
        await daemon.host.refreshForeground();
        expect(daemon.host.runsJob(terminal.id)).toBe(false);
      }, 5000);
      await Promise.all(
        [1, 2].map(() => daemon.sessions.expireStarts(Date.now() + START_REPORT_MS)),
      );
      expect(daemon.sessions.get(id).state).toBe('archived');
      expect(view().sessionIds).toEqual([]);
      expect(holders()).toEqual({ Parser: null, Docs: null });
      expect(failures()).toEqual([
        { stepIds: [parser, docs], message: expect.stringMatching(/fake.*command/i) },
      ]);
      await client.request('config.set', { config });
      await afterScheduling();
      await afterScheduling();
      expect(starts).toHaveBeenCalledOnce();
      set(true);
      expect(await promptFor('Docs')).toContain(parser);
      expect(failures()).toEqual([]);
    });

    it('tracks an automatic launch across foreground jobs until the last command exits', async () => {
      initialize();
      register(folder);
      declare(parser);
      const config = await client.request('config.get', {});
      const command = `${fakeAgentCommand} --preflight && ${fakeAgentCommand}`;
      await client.request('config.set', {
        config: { ...config, agents: { fake: { command, resume: null } } },
      });
      set(true);
      await promptFor('Parser');
      const id = holders().Parser!;
      const terminal = daemon.sessions.agentTerminal(id)!;
      await daemon.sessions.expireStarts(Date.now());
      daemon.host.write(terminal.id, 'quit\r');
      await waitFor(() => daemon.host.buffer(terminal.id).split('fake agent ready').length === 3);
      await daemon.sessions.expireStarts(Date.now());
      expect(holders().Parser).toBe(id);
      expect(daemon.host.runsJob(terminal.id)).toBe(true);
      daemon.host.write(terminal.id, 'quit\r');
      await vi.waitFor(async () => {
        await daemon.host.refreshForeground();
        if (daemon.host.isAlive(terminal.id)) expect(daemon.host.runsJob(terminal.id)).toBe(false);
      }, 5000);
      await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
      await daemon.sessions.settleStops();
      expect(holders().Parser).toBeNull();
      expect(failures()).toMatchObject([{ stepIds: [parser] }]);
      await client.request('config.set', { config });
      set(true);
      expect(await promptFor('Parser')).toContain(parser);
    });

    it('does not archive a quiet automatic agent that replaced its shell', async () => {
      initialize();
      register(folder);
      declare(parser);
      const config = await client.request('config.get', {});
      await client.request('config.set', {
        config: {
          ...config,
          agents: { fake: { command: `exec ${fakeAgentCommand}`, resume: null } },
        },
      });
      set(true);
      await promptFor('Parser');
      const id = holders().Parser!;
      const terminal = daemon.sessions.agentTerminal(id)!;
      await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
      expect(daemon.host.isAlive(terminal.id)).toBe(true);
      expect(holders().Parser).toBe(id);
      expect(failures()).toEqual([]);
    });

    it.each(['exit', 'over limit', 'stop', 'hook', 'manual'])(
      'leaves a quiet agent alone until its terminal exits before a hook (%s)',
      async (end) => {
        initialize();
        register(folder);
        declare(parser);
        if (end === 'manual') await start([parser]);
        set(true);
        await promptFor('Parser');
        const id = holders().Parser!;
        const terminal = daemon.sessions.agentTerminal(id)!;
        await daemon.sessions.expireStarts(Date.now() + START_REPORT_MS);
        expect(daemon.sessions.get(id).state).toBe('starting');
        expect(failures()).toEqual([]);
        if (end === 'over limit') {
          await daemon.sessions.create({ cwd: folder, projectId });
          await daemon.sessions.create({ cwd: folder, projectId });
          set(true, null, 1);
        }
        if (end === 'hook') {
          await client.request('hooks.event', {
            agent: 'claude',
            event: 'SessionStart',
            sessionEnv: id,
            ancestors: [],
            configDir: null,
            at: Date.now(),
            payload: { session_id: 'started' },
          });
        }
        if (end === 'stop') await daemon.sessions.stop(id);
        else {
          daemon.host.kill(terminal.id);
          await daemon.host.waitForExit(terminal.id, 5000);
          await daemon.sessions.settleStops();
        }
        if (end === 'exit' || end === 'over limit') {
          expect(daemon.sessions.get(id).state).toBe('archived');
          expect(holders().Parser).toBeNull();
          expect(failures()).toHaveLength(1);
        } else {
          expect(daemon.sessions.get(id).state).toBe('ended');
          expect(holders().Parser).toBe(id);
          expect(failures()).toEqual([]);
        }
      },
    );

    it('keeps a failed launch visible until the owner retries it', async () => {
      register(folder);
      declare(parser);
      set(true);
      await waitFor(() => failures().length === 1);
      expect(failures()[0]).toMatchObject({
        stepIds: [parser],
        message: expect.stringContaining(folder),
      });
      expect(view().starting).toBeUndefined();
      expect(holders().Parser).toBeNull();
      expect(view().sessionIds).toEqual([]);
      initialize();
      daemon.projects.rebuild(projectId);
      declare(docs);
      await promptFor('Docs');
      expect(holders().Parser).toBeNull();
      expect(failures()).toHaveLength(1);
      set(true);
      await promptFor('Parser');
      expect(failures()).toEqual([]);
    });

    it('refuses a stale path that now points inside a different checkout', async () => {
      initialize();
      const nested = join(folder, 'nested');
      mkdirSync(nested);
      register(nested);
      declare(parser);
      set(true);
      await waitFor(() => failures().length === 1);
      expect(holders().Parser).toBeNull();
      expect(view().sessionIds).toEqual([]);
    });

    it('frees every step in a group after the terminal fails', async () => {
      initialize();
      register(folder);
      declare(parser, docs);
      daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'recommend', stepIds: [docs, parser], reason: 'One feature' }],
      });
      vi.spyOn(daemon.host, 'spawn').mockImplementationOnce(() => {
        throw new Error('No terminal');
      });
      set(true);
      await waitFor(() => failures().length === 1);
      expect(failures()[0]).toMatchObject({
        stepIds: [parser, docs],
        message: expect.stringContaining('No terminal'),
      });
      expect(holders()).toEqual({ Parser: null, Docs: null });
      set(true);
      await promptFor('Docs');
      expect(holders().Docs).toBe(holders().Parser);
    });
  });

  it('gives the steps to the session, with a title and a prompt that names them', async () => {
    const session = await start([parser]);
    expect(session).toMatchObject({ projectId, title: 'Parser' });
    expect(holders()).toEqual({ Parser: session.id, Docs: null });
    expect(view().starting).toBeUndefined();
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitFor(() => daemon.host.buffer(terminal!.id).replaceAll(/\s/g, '').includes(parser));
  });

  it('keeps a title that the owner gives', async () => {
    expect((await start([parser], { title: 'My parser' })).title).toBe('My parser');
  });

  it('lets one of two starts at the same moment take a step', async () => {
    const both = await Promise.allSettled([start([parser]), start([docs, parser])]);
    const won = both.filter((one) => one.status === 'fulfilled');
    expect(won).toHaveLength(1);
    expect(both.find((one) => one.status === 'rejected')?.reason).toMatchObject({
      code: 'step_taken',
    });
    expect(steps().find((step) => step.id === parser)?.sessionId).toBe(won[0]!.value.id);
    expect(await client.request('sessions.list', {})).toHaveLength(1);
  });

  it('lets two sessions start at the same moment in one phase', async () => {
    const [a, b] = await Promise.all([start([parser]), start([docs])]);
    expect(holders()).toEqual({ Parser: a.id, Docs: b.id });
  });

  it('holds the steps from the request on, also against another session', async () => {
    const member = await client.request('sessions.create', { cwd: folder, projectId });
    const other = daemon.projects.reserveSteps(projectId, [parser], false);
    expect(view().starting).toEqual([parser]);
    expect(() =>
      daemon.projects.changePlan({
        projectId,
        changes: [{ kind: 'assign', stepId: parser, sessionId: member.id }],
      }),
    ).toThrow(expect.objectContaining({ code: 'held' }));
    expect(holders()).toEqual({ Parser: null, Docs: null });
    other.cancel();
    expect(view().starting).toBeUndefined();
  });

  it('refuses a step that waits, and starts on it when the owner says so', async () => {
    docsWaits();
    await expect(start([docs])).rejects.toMatchObject({ code: 'step_waits' });
    expect(view().starting).toBeUndefined();
    expect(await client.request('sessions.list', {})).toEqual([]);
    const session = await start([docs], { ignoreWaits: true });
    expect(holders()).toEqual({ Parser: null, Docs: session.id });
    expect(steps().find((step) => step.id === docs)?.waits).toHaveLength(1);
  });

  it('frees the steps and stores no session when the folder is gone', async () => {
    await expect(start([parser], { cwd: join(folder, 'gone') })).rejects.toMatchObject({
      code: 'invalid',
    });
    expect(view().starting).toBeUndefined();
    expect(holders()).toEqual({ Parser: null, Docs: null });
    expect(await client.request('sessions.list', {})).toEqual([]);
  });

  it('stores no session when a step leaves the plan during the start', async () => {
    const starting = daemon.sessions.create({ cwd: folder, projectId, stepIds: [parser, docs] });
    daemon.projects.changePlan({ projectId, changes: [{ kind: 'remove', stepId: docs }] });
    await expect(starting).rejects.toMatchObject({ code: 'unknown_step' });
    expect(view().starting).toBeUndefined();
    expect(holders()).toEqual({ Parser: null });
    expect(await client.request('sessions.list', {})).toEqual([]);
  });

  it('starts on no step that began to wait during the start, unless the owner knew the wait', async () => {
    const starting = daemon.sessions.create({ cwd: folder, projectId, stepIds: [docs] });
    daemon.projects.changePlan({
      projectId,
      changes: [{ kind: 'add', title: 'Tour', after: docs, sessionId: null }],
    });
    docsWaits();
    await expect(starting).rejects.toMatchObject({
      code: 'step_waits',
      message: '"Docs" waits for "Parser".',
    });
    expect(view().starting).toBeUndefined();
    expect(await client.request('sessions.list', {})).toEqual([]);

    // The wait is in the plan now, so the owner can skip it, but not one that comes later.
    const again = { cwd: folder, projectId, stepIds: [docs], ignoreWaits: true };
    const [tour] = steps().filter((step) => step.title === 'Tour');
    const second = daemon.sessions.create(again);
    daemon.projects.changePlan({
      projectId,
      changes: [{ kind: 'wait', stepId: docs, on: tour!.id, reason: 'Links to it' }],
    });
    await expect(second).rejects.toMatchObject({ message: '"Docs" waits for "Tour".' });
    expect((await daemon.sessions.create(again)).projectId).toBe(projectId);
  });

  it('frees the steps when the agent cannot start, so that the next start takes them', async () => {
    vi.spyOn(daemon.host, 'spawn').mockImplementationOnce(() => {
      throw new Error('no terminal');
    });
    await expect(start([parser])).rejects.toThrow('no terminal');
    expect(holders()).toEqual({ Parser: null, Docs: null });
    const session = await start([parser]);
    expect(holders()).toEqual({ Parser: session.id, Docs: null });
  });

  it('frees the steps when the shell ends before the agent starts', async () => {
    vi.spyOn(daemon.host, 'waitForOutput').mockImplementationOnce(async (id) => {
      daemon.host.kill(id);
      await daemon.host.waitForExit(id, 5000);
    });
    await expect(start([parser])).rejects.toThrow('The session ended before its agent started.');
    expect(holders()).toEqual({ Parser: null, Docs: null });
    const session = await start([parser]);
    expect(holders()).toEqual({ Parser: session.id, Docs: null });
  });

  it('needs a project, and no prompt', async () => {
    await expect(
      client.request('sessions.create', { cwd: folder, stepIds: [parser] }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(start([parser], { prompt: 'Do it.' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(start([])).rejects.toMatchObject({ code: 'invalid' });
    expect(holders()).toEqual({ Parser: null, Docs: null });
  });
});
