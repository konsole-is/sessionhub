import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { ciDelivery } from '../src/review/ci-sender.ts';
import { fakeAgent, fakeAgentCommand, fakeCodex, oneLine } from './helpers.ts';
import { waitFor, waitForAgentOutput } from './review-daemon.ts';
import {
  agentChain,
  client,
  daemon,
  home,
  hookEvent,
  paths,
  restartDaemon,
  setConfig,
  startSession,
  useDaemon,
} from './daemon-suite.ts';

describe('session recovery after a restart', () => {
  useDaemon();

  describe('recovering an interrupted turn', () => {
    it('clears a draft when the terminal passes Ctrl+U through to the fake agent', () => {
      const output = execFileSync(process.execPath, [fakeAgent, '--edit-input'], {
        input: 'my draft\x15marker\rquit\r',
        encoding: 'utf8',
      });
      expect(output).toContain('got: marker');
      expect(output).not.toContain('my draft');
    });

    const recover = async (
      state: 'idle' | 'working' | 'waiting' | 'needs_you',
      agent: 'claude' | 'codex' | null = 'claude',
      spooled: (string | { event: string; toolId?: string; toolName?: string; at?: number })[] = [],
      payload = {},
      live: {
        event: string;
        at: number;
        toolId?: string;
        toolName?: string;
        notice?: string;
      }[] = [],
      beforeRestart?: (sessionId: string, terminalId: string) => Promise<void>,
    ) => {
      const command = agent === 'codex' ? `${fakeCodex(home)} ${fakeAgent}` : fakeAgentCommand;
      if (agent)
        await setConfig({
          remindToReport: !live.some(({ event }) => event === 'Stop'),
          agents: {
            fake: { command, resume: `${command} --resume {id} --edit-input` },
          },
        });
      const { session, terminal: original } = await startSession();
      daemon.store.updateSession(session.id, { state, agentSessionId: 'original' });
      for (const { event, at, toolId, toolName, notice } of live) {
        const answer = await client.request(
          'hooks.event',
          hookEvent(
            event,
            {
              session_id: 'original',
              tool_use_id: toolId,
              tool_name: toolName,
              notification_type: notice,
            },
            { sessionEnv: session.id, at },
          ),
        );
        if (event === 'Stop') expect(answer).toBeNull();
      }
      await beforeRestart?.(session.id, original.id);
      await restartDaemon(
        () => {
          if (!spooled.length) return;
          const events = spooled.map((entry) => {
            const { event, toolId, toolName, at } =
              typeof entry === 'string' ? { event: entry } : entry;
            return JSON.stringify(
              hookEvent(
                event,
                { session_id: 'original', tool_use_id: toolId, tool_name: toolName, ...payload },
                { sessionEnv: session.id, agent: agent ?? 'claude', at: at ?? Date.now() },
              ),
            );
          });
          writeFileSync(paths.spool, events.join('\n') + '\n');
        },
        { spoolDrainMs: 100 },
      );
      await waitFor(() => daemon.sessions.agentRunning(session.id));
      const terminal = daemon.sessions.agentTerminal(session.id)!;
      const output = () => daemon.host.buffer(terminal.id);
      await waitForAgentOutput(output, 'fake agent ready');
      const continuations = vi.spyOn(daemon.sessions, 'continueAfterRestart');
      onTestFinished(() => continuations.mockRestore());
      const hook = (event: string, id: string | undefined, payload = {}) =>
        client.request(
          'hooks.event',
          hookEvent(
            event,
            { session_id: id, ...payload },
            { sessionEnv: session.id, agent: agent ?? 'claude' },
          ),
        );
      const messages = async () => {
        // The hook can return while the restart message still waits for a foreground check.
        await Promise.all(continuations.mock.results.map(({ value }) => value));
        await daemon.sessions.refreshAgents();
        const sent = await daemon.sessions.deliverToAgent(session.id, 'marker', {
          label: { from: 'sessionhub', purpose: 'test' },
        });
        expect(sent).toBe(true);
        await waitForAgentOutput(output, 'got: marker');
        return oneLine(output()).match(/got: \[sessionhub restart\]/g) ?? [];
      };
      const write = (data: string) =>
        client.request('terminals.write', { terminalId: terminal.id, data });
      return { hook, messages, write, output, session };
    };

    it.each(['claude', 'codex'] as const)(
      'sends one continuation after the original %s conversation starts',
      async (agent) => {
        const { hook, messages } = await recover('working', agent);
        await hook('SessionStart', 'original');
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(1);
      },
    );

    it.each(['idle', 'waiting', 'needs_you'] as const)(
      'leaves a %s session alone',
      async (state) => {
        const { hook, messages } = await recover(state);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each(['different', undefined])('skips an unconfirmed conversation (%s)', async (id) => {
      const { hook, messages } = await recover('working');
      await hook('SessionStart', id);
      expect(await messages()).toHaveLength(0);
    });

    it.each([
      ['claude', true],
      ['claude', false],
      ['codex', true],
      ['codex', false],
    ] as const)(
      'checks a saved partial %s check-in against the current shell (current: %s)',
      async (agent, current) => {
        const { session } = await recover('idle', agent);
        const pid = current ? agentChain(session.id).ancestors[1]! : process.pid;
        const event = hookEvent(
          'SessionStart',
          { session_id: 'original', source: 'resume' },
          {
            agent,
            sessionEnv: session.id,
            ancestors: [pid],
            ancestorNames: [''],
          },
        );
        writeFileSync(paths.spool, JSON.stringify(event) + '\n');
        await waitFor(() => !existsSync(paths.spool) && !existsSync(paths.spool + '.reading'));
        const resumed = daemon.sessions.get(session.id);
        expect(resumed.hooksSeen).toBe(current);
        expect(ciDelivery(resumed, 'idle')).toBe(current ? 'send' : 'keep');
      },
    );

    it('keeps the Claude identity when a resumed conversation changes ID with partial ancestry', async () => {
      const { session } = await recover('idle');
      const chain = agentChain(session.id);
      const start = (id: string, source: string, ancestry: typeof chain) =>
        client.request(
          'hooks.event',
          hookEvent(
            'SessionStart',
            { session_id: id, source },
            { sessionEnv: session.id, ...ancestry },
          ),
        );
      await start('resumed', 'resume', {
        ancestors: chain.ancestors.slice(0, 2),
        ancestorNames: ['sh', ''],
      });
      expect(daemon.sessions.get(session.id)).toMatchObject({
        agentSessionId: 'resumed',
        hooksSeen: true,
      });
      await start('nested', 'clear', {
        ancestors: [901, 902, ...chain.ancestors],
        ancestorNames: ['sh', 'claude', ...chain.ancestorNames],
      });
      expect(daemon.sessions.get(session.id).agentSessionId).toBe('resumed');
      await start('cleared', 'clear', chain);
      expect(daemon.sessions.get(session.id).agentSessionId).toBe('cleared');
    });

    it('skips a fresh launch without a resume command', async () => {
      const { hook, messages } = await recover('working', null);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it('cancels a queued continuation when the owner submits a draft', async () => {
      const { hook, messages, write, output } = await recover('working');
      await write('my draft');
      await hook('SessionStart', 'original');
      await write('\r');
      await waitFor(() => output().includes('got: my draft'));
      await hook('UserPromptSubmit', 'original');
      await hook('Stop', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it('keeps the message through an idle notice until the owner clears a draft', async () => {
      const { hook, write, output } = await recover('working');
      await write('my draft');
      await hook('SessionStart', 'original');
      await hook('Notification', 'original', { notification_type: 'idle_prompt' });
      await write('\x15');
      await waitFor(() => oneLine(output()).includes('got: [sessionhub restart]'));
    });

    it('keeps the message when the owner presses Enter on an empty line', async () => {
      const { hook, messages, write } = await recover('working');
      await write('\r');
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it('withdraws the typed message if a new turn starts before Enter', async () => {
      const { hook, messages, session } = await recover('working');
      const write = daemon.host.write.bind(daemon.host);
      const spy = vi.spyOn(daemon.host, 'write').mockImplementation((id, data) => {
        write(id, data);
        if (data.startsWith('[sessionhub restart]'))
          daemon.store.updateSession(session.id, { state: 'working' });
      });
      try {
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
        expect(spy).toHaveBeenCalledWith(expect.any(String), '\x15');
      } finally {
        spy.mockRestore();
      }
    });

    it('cancels the message when another turn runs first', async () => {
      const { hook, messages } = await recover('working');
      await hook('UserPromptSubmit', 'original');
      await hook('Stop', 'original');
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it('keeps the message through an authentication notice before startup', async () => {
      const { hook, messages } = await recover('working');
      await hook('Notification', 'original', { notification_type: 'auth_success' });
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([true, false])(
      'checks a spooled start against the resumed terminal (current: %s)',
      async (current) => {
        const { session, messages } = await recover('working');
        const chain = current ? agentChain(session.id) : { ancestors: [12345678] };
        const event = hookEvent(
          'SessionStart',
          { session_id: 'original' },
          { sessionEnv: session.id, ...chain },
        );
        writeFileSync(paths.spool, JSON.stringify(event) + '\n');
        await waitFor(() => !existsSync(paths.spool));
        expect(await messages()).toHaveLength(current ? 1 : 0);
      },
    );

    it('rejects a foreign spooled start before it changes the resumed conversation', async () => {
      const { session, messages } = await recover('working');
      const env = { sessionEnv: session.id };
      const other = hookEvent(
        'SessionStart',
        { session_id: 'other' },
        {
          ...env,
          ancestors: [900, 12345678, 12345679],
          ancestorNames: ['sh', 'claude', 'bash'],
        },
      );
      writeFileSync(paths.spool, JSON.stringify(other) + '\n');
      await waitFor(() => !existsSync(paths.spool));
      expect(daemon.sessions.get(session.id).agentSessionId).toBe('original');
      const chain = agentChain(session.id);
      await client.request(
        'hooks.event',
        hookEvent('SessionStart', { session_id: 'original' }, { ...env, ...chain }),
      );
      expect(await messages()).toHaveLength(1);
    });

    it('ignores a spooled interrupt older than the live start', async () => {
      const { hook, write, session, output } = await recover('working');
      await write('my draft');
      const at = Date.now();
      await waitFor(() => Date.now() > at);
      await hook('SessionStart', 'original');
      const event = hookEvent(
        'Interrupt',
        { session_id: 'original' },
        { sessionEnv: session.id, at },
      );
      writeFileSync(paths.spool, JSON.stringify(event) + '\n');
      await waitFor(() => !existsSync(paths.spool));
      await write('\x15');
      await waitFor(() => oneLine(output()).includes('got: [sessionhub restart]'));
    });

    it.each([
      ['a turn', ['UserPromptSubmit', 'Stop']],
      ['an interrupt', ['Interrupt']],
    ] as const)(
      'cancels the message when the daemon replays %s behind a draft',
      async (_, names) => {
        const { hook, messages, write, session } = await recover('working');
        await write('my draft');
        await hook('SessionStart', 'original');
        const events = names.map((event) =>
          JSON.stringify(hookEvent(event, { session_id: 'original' }, { sessionEnv: session.id })),
        );
        writeFileSync(paths.spool, events.join('\n') + '\n');
        await waitFor(() => !existsSync(paths.spool));
        await write('\x15');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each(['Stop', 'Interrupt', 'PermissionRequest'])(
      'skips a continuation when startup replays %s',
      async (event) => {
        const { hook, messages } = await recover('working', 'claude', [event]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it('continues a later turn when startup replays its prompt after a stop', async () => {
      const { hook, messages } = await recover('working', 'claude', ['Stop', 'UserPromptSubmit']);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([
      ['claude', 'Notification', { notification_type: 'permission_prompt' }],
      ['claude', 'PreToolUse', { tool_name: 'AskUserQuestion' }],
      ['codex', 'PreToolUse', { tool_name: 'request_user_input' }],
    ] as const)(
      'leaves a pending %s decision alone on startup (%s)',
      async (agent, event, payload) => {
        const { hook, messages } = await recover('working', agent, [event], payload);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each(['\x1b[A', '\x1b[A\x15'])(
      'protects a recalled prompt after %j until submission',
      async (keys) => {
        const { hook, messages, write, session, output } = await recover('working');
        await write(keys);
        await hook('SessionStart', 'original');
        await waitFor(
          () =>
            output().includes('[sessionhub restart]') ||
            daemon.store
              .activityOf([session.id])
              .some((entry) => entry.text.includes('draft: resume interrupted work')),
        );
        expect(output()).not.toContain('[sessionhub restart]');
        await write('\r');
        expect(await messages()).toHaveLength(0);
      },
    );

    it('keeps the message after Left Arrow and Enter on an empty line', async () => {
      const { hook, messages, write } = await recover('working');
      await write('\x1b[D\r');
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([false, true])(
      'refreshes a stale foreground group before accepting a Claude start (spooled: %s)',
      async (spooled) => {
        const { hook, messages, session } = await recover('working');
        const chain = agentChain(session.id);
        const job = vi.spyOn(daemon.host, 'runsJob').mockReturnValue(false);
        const refresh = vi.spyOn(daemon.host, 'refreshForeground').mockImplementation(async () => {
          job.mockReturnValue(true);
        });
        try {
          if (spooled) {
            const event = hookEvent(
              'SessionStart',
              { session_id: 'original' },
              { sessionEnv: session.id, ...chain },
            );
            writeFileSync(paths.spool, JSON.stringify(event) + '\n');
            await waitFor(() => !existsSync(paths.spool));
          } else await hook('SessionStart', 'original');
          expect(daemon.sessions.get(session.id).state).toBe('idle');
          expect(await messages()).toHaveLength(1);
        } finally {
          refresh.mockRestore();
          job.mockRestore();
        }
      },
    );

    it('recovers a saved idle session when startup replays a new prompt', async () => {
      const { hook, messages } = await recover('idle', 'claude', ['UserPromptSubmit']);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([
      ['requested', 1],
      ['unrelated', 0],
    ] as const)(
      'reconciles a replayed permission with the %s tool result',
      async (toolId, count) => {
        const { hook, messages } = await recover('working', 'claude', [
          { event: 'PermissionRequest', toolId: 'requested' },
          { event: 'PostToolUse', toolId },
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [['second'], 0],
      [['second', 'first'], 1],
    ] as const)(
      'waits for all replayed permissions when results arrive for %j',
      async (ids, count) => {
        const { hook, messages } = await recover('working', 'claude', [
          { event: 'PermissionRequest', toolId: 'first' },
          { event: 'PermissionRequest', toolId: 'second' },
          ...ids.map((toolId) => ({ event: 'PostToolUse' as const, toolId })),
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [['second'], 0],
      [['first'], 0],
      [['second', 'first'], 1],
    ] as const)(
      'waits for all live permissions when startup replays results for %j',
      async (ids, count) => {
        const at = Date.now() - 1000;
        const { hook, messages } = await recover(
          'working',
          'claude',
          ids.map((toolId) => ({ event: 'PostToolUse', toolId })),
          {},
          [
            { event: 'PermissionRequest', at, toolId: 'first' },
            { event: 'PermissionRequest', at: at + 1, toolId: 'second' },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [1, 'first', 1],
      [-1, 'first', 0],
      [1, 'unrelated', 0],
    ] as const)(
      'checks a delayed result at offset %i for %s against its own request',
      async (offset, toolId, count) => {
        const at = Date.now() - 1000;
        const { hook, messages } = await recover(
          'working',
          'claude',
          [
            { event: 'PostToolUse', at: at + offset, toolId },
            { event: 'PostToolUse', at: at + 3, toolId: 'second' },
          ],
          {},
          [
            { event: 'PermissionRequest', at, toolId: 'first' },
            { event: 'PermissionRequest', at: at + 2, toolId: 'second' },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it('resumes when a delayed result finishes the last saved request', async () => {
      const at = Date.now() - 1000;
      const { hook, messages } = await recover(
        'working',
        'claude',
        [{ event: 'PostToolUse', at: at + 1, toolId: 'first' }],
        {},
        [
          { event: 'PermissionRequest', at, toolId: 'first' },
          { event: 'PermissionRequest', at: at + 2, toolId: 'second' },
          { event: 'PostToolUse', at: at + 3, toolId: 'second' },
        ],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([false, true])(
      'waits for permission after a live question is answered (approval replayed: %s)',
      async (approved) => {
        const at = Date.now() - 1000;
        const question = { toolId: 'q', toolName: 'AskUserQuestion' };
        const { hook, messages } = await recover(
          'working',
          'claude',
          approved ? [{ event: 'PostToolUse', toolId: 'p' }] : [],
          {},
          [
            { event: 'PermissionRequest', at, toolId: 'p' },
            { event: 'PreToolUse', at: at + 1, ...question },
            { event: 'PostToolUse', at: at + 2, ...question },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(approved ? 1 : 0);
      },
    );

    it.each([
      ['Bash', 'Bash', 1],
      [undefined, undefined, 1],
      ['Bash', 'Write', 0],
    ] as const)(
      'matches a saved anonymous %s permission with a replayed %s result',
      async (request, result, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          ['PostToolUse'],
          { tool_name: result },
          [{ event: 'PermissionRequest', at: Date.now() - 1000, toolName: request }],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it('does not resume when an anonymous result could match two permissions', async () => {
      const at = Date.now() - 1000;
      const { hook, messages } = await recover(
        'working',
        'claude',
        ['PostToolUse'],
        { tool_name: 'Bash' },
        [
          { event: 'PermissionRequest', at, toolName: 'Bash' },
          { event: 'PermissionRequest', at: at + 1, toolName: 'Bash' },
        ],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it.each([
      ['Stop', 200, 0],
      ['Interrupt', 200, 0],
      ['Stop', 50, 1],
    ] as const)(
      'orders a spooled %s at %i against the prompt despite a later tool result',
      async (event, at, count) => {
        const { hook, messages } = await recover('idle', 'claude', [{ event, at }], {}, [
          { event: 'UserPromptSubmit', at: 100 },
          { event: 'PostToolUse', at: 300, toolId: 'background' },
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it('remembers an anonymous approval when an unnamed tool start resumes work', async () => {
      const request = { event: 'PermissionRequest', at: 100, toolName: 'Bash' };
      const { hook, messages } = await recover('working', 'claude', [request], {}, [
        request,
        { event: 'PreToolUse', at: 200 },
        { event: 'PostToolUse', at: 300, toolName: 'Bash' },
      ]);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it('recognizes a completed permission across intervening turns and clock rollback', async () => {
      const request = { event: 'PermissionRequest', at: 400, toolId: 'original' };
      const { hook, messages } = await recover('working', 'claude', [request], {}, [
        request,
        { event: 'PostToolUse', at: 500, toolId: 'original' },
        { event: 'UserPromptSubmit', at: 600 },
        { event: 'UserPromptSubmit', at: 100 },
      ]);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([
      ['Interrupt', true],
      ['Interrupt', false],
      ['Stop', true],
      ['Stop', false],
    ] as const)(
      'keeps a turn closed after a late permission finishes following %s (live: %s)',
      async (event, live) => {
        const ending = { event, at: 200 };
        const { hook, messages } = await recover(
          'working',
          'claude',
          [...(live ? [] : [ending]), { event: 'PostToolUse', at: 400, toolId: 'background' }],
          {},
          [
            { event: 'UserPromptSubmit', at: 100 },
            ...(live ? [ending] : []),
            { event: 'PermissionRequest', at: 300, toolId: 'background' },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each(['Stop', 'Interrupt'])(
      'allows a new prompt between a replayed %s and a pending permission',
      async (event) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [
            { event, at: 200 },
            { event: 'UserPromptSubmit', at: 250 },
            { event: 'PostToolUse', at: 400, toolId: 'foreground' },
          ],
          {},
          [
            { event: 'UserPromptSubmit', at: 100 },
            { event: 'PermissionRequest', at: 300, toolId: 'foreground' },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(1);
      },
    );

    it.each(['Stop', 'Interrupt'])(
      'honors a spooled %s before a resolved permission notice',
      async (event) => {
        const { hook, messages } = await recover('working', 'claude', [{ event, at: 200 }], {}, [
          { event: 'UserPromptSubmit', at: 100 },
          { event: 'Notification', notice: 'permission_prompt', at: 300, toolId: 'late' },
          { event: 'PostToolUse', at: 400, toolId: 'late' },
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each(['Stop', 'Interrupt'])('checks a replayed tool start after %s', async (event) => {
      const { hook, messages } = await recover(
        'working',
        'claude',
        [
          { event: 'PreToolUse', at: 200, toolId: 'new' },
          { event: 'PermissionRequest', at: 300, toolId: 'new' },
          { event: 'PostToolUse', at: 400, toolId: 'new' },
        ],
        {},
        [{ event, at: 100 }],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(event === 'Stop' ? 1 : 0);
    });

    it('replays a tool start before its saved permission after Stop', async () => {
      const { hook, messages } = await recover(
        'working',
        'claude',
        [
          { event: 'PreToolUse', at: 200, toolId: 'new' },
          { event: 'PostToolUse', at: 400, toolId: 'new' },
        ],
        {},
        [
          { event: 'Stop', at: 100 },
          { event: 'PermissionRequest', at: 300, toolId: 'new' },
        ],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it('resumes after a blocked Stop and an answered question', async () => {
      const { hook, messages } = await recover(
        'working',
        'claude',
        [],
        {},
        [],
        async (sessionEnv) => {
          const send = (event: string, at: number, payload = {}) =>
            client.request(
              'hooks.event',
              hookEvent(event, { session_id: 'original', ...payload }, { sessionEnv, at }),
            );
          await send('UserPromptSubmit', 100, { prompt: 'Fix it' });
          const stop = await send('Stop', 200);
          expect(JSON.parse(stop!.stdout).decision).toBe('block');
          const question = { tool_name: 'AskUserQuestion', tool_use_id: 'q' };
          await send('PreToolUse', 300, question);
          await send('PostToolUse', 400, question);
          expect(daemon.store.getSession(sessionEnv)?.state).toBe('working');
        },
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it('resumes a tool that started live after Stop and finished during replay', async () => {
      const { hook, messages } = await recover(
        'working',
        'claude',
        [{ event: 'PostToolUse', at: 400, toolId: 'new' }],
        {},
        [
          { event: 'Stop', at: 100 },
          { event: 'PreToolUse', at: 200, toolId: 'new' },
          { event: 'PermissionRequest', at: 300, toolId: 'new' },
        ],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it('does not resume an owner-interrupted turn after a late tool starts', async () => {
      const { hook, messages } = await recover('working', 'claude', [], {}, [
        { event: 'UserPromptSubmit', at: 100 },
        { event: 'Interrupt', at: 200 },
        { event: 'PreToolUse', at: 300, toolId: 'late' },
      ]);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it.each(['Stop', 'Interrupt'])(
      'keeps a live %s closed after a background result and restart',
      async (event) => {
        const { hook, messages } = await recover('working', 'claude', [], {}, [
          { event: 'UserPromptSubmit', at: 100 },
          { event, at: 200 },
          { event: 'PostToolUse', at: 300, toolId: 'background' },
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each([
      [500, 1],
      [550, 0],
    ] as const)(
      'checks a Stop at %i from an earlier turn after clock rollback',
      async (at, count) => {
        const { hook, messages } = await recover('idle', 'claude', [{ event: 'Stop', at }], {}, [
          { event: 'Stop', at: 500 },
          { event: 'UserPromptSubmit', at: 600 },
          { event: 'Stop', at: 700 },
          { event: 'UserPromptSubmit', at: 100 },
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      ['Stop', 500, false, 1],
      ['Stop', 500, true, 1],
      ['Stop', 450, true, 0],
      ['PermissionRequest', 300, false, 1],
      ['PermissionRequest', 300, true, 1],
      ['PermissionRequest', 250, true, 0],
    ] as const)(
      'checks a replayed %s at %i after a Stop, background result and clock rollback (caught up: %s)',
      async (event, at, caughtUp, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [{ event, at, toolId: event === 'PermissionRequest' ? 'edit' : undefined }],
          {},
          [
            { event: 'PermissionRequest', at: 300, toolId: 'edit' },
            { event: 'PostToolUse', at: 400, toolId: 'edit' },
            { event: 'Stop', at: 500 },
            { event: 'PostToolUse', at: 600, toolId: 'background' },
            { event: 'UserPromptSubmit', at: 100 },
            ...(caughtUp ? [{ event: 'PostToolUse', at: 700, toolId: 'new' }] : []),
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      ['edit', 400, 1],
      [undefined, 400, 1],
      ['edit', 200, 0],
      [undefined, 200, 0],
    ] as const)(
      'checks permission %s at %i against completed requests after clock rollback',
      async (toolId, at, count) => {
        const request = { event: 'PermissionRequest', at: 400, toolId, toolName: 'Edit' };
        const result = { event: 'PostToolUse', at: 500, toolId, toolName: 'Edit' };
        const { hook, messages } = await recover(
          'working',
          'claude',
          [{ ...request, at }, result],
          {},
          [
            request,
            result,
            ...(toolId ? [{ event: 'PostToolUse', at: 600, toolId: 'background' }] : []),
            { event: 'UserPromptSubmit', at: 100 },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [50, 1],
      [200, 0],
      [500, 1],
    ] as const)('orders a spooled Stop at %i after a live clock rollback', async (at, count) => {
      const { hook, messages } = await recover('idle', 'claude', [{ event: 'Stop', at }], {}, [
        { event: 'Stop', at: 500 },
        { event: 'UserPromptSubmit', at: 100 },
      ]);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(count);
    });

    it.each([
      [['first'], 600, 0],
      [['second'], 200, 0],
      [['first', 'second'], 200, 1],
    ] as const)(
      'restores approvals across a clock rollback when results arrive for %j at %i',
      async (ids, at, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          ids.map((toolId, index) => ({ event: 'PostToolUse', at: at + index, toolId })),
          {},
          [
            { event: 'PermissionRequest', at: 500, toolId: 'first' },
            { event: 'PermissionRequest', at: 100, toolId: 'second' },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [150, 0],
      [300, 1],
    ] as const)(
      'orders a delayed prompt at %i against a spooled Stop before later tool activity',
      async (at, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [
            { event: 'Stop', at: 200 },
            { event: 'UserPromptSubmit', at },
          ],
          {},
          [
            { event: 'UserPromptSubmit', at: 100 },
            { event: 'PostToolUse', at: 400, toolId: 'background' },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([false, true])(
      'preserves a newer approval when replaying a delayed prompt (resolved: %s)',
      async (resolved) => {
        const request = { event: 'PermissionRequest', at: 300, toolId: 'Edit' };
        const { hook, messages } = await recover(
          'working',
          'claude',
          [{ event: 'UserPromptSubmit', at: 200 }, request],
          {},
          [
            { event: 'UserPromptSubmit', at: 100 },
            request,
            ...(resolved ? [{ event: 'PostToolUse', at: 400, toolId: 'Edit' }] : []),
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(resolved ? 1 : 0);
      },
    );

    it('honors an unseen Stop before a live authentication notice', async () => {
      const at = Date.now() - 1000;
      const { hook, messages } = await recover(
        'idle',
        'claude',
        [{ event: 'Stop', at: at + 1 }],
        {},
        [
          { event: 'UserPromptSubmit', at },
          { event: 'Notification', at: at + 2, notice: 'auth_success' },
        ],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it.each([
      [-1, 1],
      [1, 0],
    ] as const)(
      'orders a saved stop at offset %i against the persisted prompt',
      async (offset, count) => {
        const at = Date.now() - 1000;
        const { hook, messages } = await recover(
          'idle',
          'claude',
          [{ event: 'Stop', at: at + offset }],
          {},
          [{ event: 'UserPromptSubmit', at }],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it('keeps a saved permission pending when replay duplicates the prompt', async () => {
      const at = Date.now() - 1000;
      const prompt = { event: 'UserPromptSubmit', at };
      const { hook, messages } = await recover('idle', 'claude', [prompt], {}, [
        prompt,
        { event: 'PermissionRequest', at, toolId: 'pending' },
      ]);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it('matches a replayed result even when the saved request is a duplicate', async () => {
      const at = Date.now() - 1000;
      const request = { event: 'PermissionRequest', at, toolId: 'done' };
      const { hook, messages } = await recover(
        'working',
        'claude',
        [request, { event: 'PostToolUse', at: at + 1, toolId: 'done' }],
        {},
        [request],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([
      ['PermissionRequest', 'Bash'],
      ['PreToolUse', 'AskUserQuestion'],
    ])('keeps an unseen %s pending after unrelated live activity', async (event, tool_name) => {
      const { hook, messages } = await recover(
        'working',
        'claude',
        [{ event, at: 200, toolId: 'second' }],
        { tool_name },
        [
          { event: 'PermissionRequest', at: 100, toolId: 'first' },
          { event: 'PostToolUse', at: 300, toolId: 'first' },
        ],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(0);
    });

    it.each([
      ['Read', 0],
      ['Edit', 1],
    ] as const)(
      'tracks a standalone permission notice for Edit when replay finishes %s',
      async (toolId, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [
            ...(toolId === 'Read' ? [{ event: 'PermissionRequest', at: 100, toolId }] : []),
            { event: 'Notification', at: 200, toolId: 'Edit' },
            { event: 'PostToolUse', at: 300, toolId },
          ],
          { notification_type: 'permission_prompt' },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [200, undefined, 0],
      [200, 'other', 0],
      [200, 'finished', 1],
      [50, undefined, 1],
    ] as const)(
      'checks a delayed permission notice at %i for %s against the turn and result',
      async (at, toolId, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [{ event: 'Notification', at, toolId }],
          { notification_type: 'permission_prompt' },
          [
            { event: 'UserPromptSubmit', at: 100 },
            { event: 'PostToolUse', at: 300, toolId: 'finished' },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      { event: 'PreToolUse', toolName: 'Read', count: 0 },
      { event: 'PreToolUse', toolName: 'Bash', toolId: 'other', count: 0 },
      { event: 'PostToolUse', toolName: 'Read', toolId: 'other', count: 0 },
      { event: 'PostToolUse', toolName: 'Bash', toolId: 'other', count: 0 },
      { event: 'PostToolUse', toolName: 'Bash', count: 1 },
    ])(
      'sends $count continuations for a single anonymous Bash approval after $event $toolName $toolId',
      async ({ count, ...activity }) => {
        const { hook, messages } = await recover('working', 'claude', [], {}, [
          { event: 'PermissionRequest', at: 100, toolName: 'Bash' },
          { ...activity, at: 200 },
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each(['PreToolUse', 'PostToolUse'])(
      'keeps ambiguous approvals pending after unrelated %s',
      async (event) => {
        const { hook, messages } = await recover('working', 'claude', [], {}, [
          { event: 'PermissionRequest', at: 100, toolName: 'Bash' },
          { event: 'PermissionRequest', at: 200, toolName: 'Bash' },
          { event, at: 300, toolId: 'unrelated' },
        ]);
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each([
      ['Bash', 200, 0],
      ['Read', 300, 1],
    ] as const)(
      'checks a replayed anonymous %s at %i against a saved Read request',
      async (toolName, at, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [
            { event: 'PermissionRequest', at, toolName },
            { event: 'PostToolUse', at: 400, toolName: 'Read' },
          ],
          {},
          [{ event: 'PermissionRequest', at: 300, toolName: 'Read' }],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    const showPermission = async (terminalId: string) => {
      await client.request('terminals.write', {
        terminalId,
        data: 'Do you want to make this edit?\r1. Yes\r',
      });
      await waitFor(() => daemon.host.buffer(terminalId).includes('got: 1. Yes'));
    };

    it.each([true, false])(
      'keeps a pending question visible after answering Edit (allow: %s)',
      async (allow) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [],
          {},
          [
            { event: 'PreToolUse', at: 100, toolName: 'AskUserQuestion', toolId: 'q' },
            { event: 'PermissionRequest', at: 200, toolName: 'Edit', toolId: 'edit' },
          ],
          async (sessionId, terminalId) => {
            await showPermission(terminalId);
            expect(await client.request('sessions.answer', { sessionId, allow })).toBe(true);
            expect(daemon.sessions.get(sessionId)).toMatchObject({
              state: 'needs_you',
              attention: 'Asks: a question',
            });
            expect(await client.request('sessions.answer', { sessionId, allow })).toBe(false);
          },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each(['Stop', 'Interrupt'])(
      'keeps a turn closed after desktop Allow following %s',
      async (event) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [],
          {},
          [
            { event: 'UserPromptSubmit', at: 100 },
            { event, at: 200 },
            { event: 'PermissionRequest', at: 300, toolId: 'late' },
          ],
          async (sessionId, terminalId) => {
            await showPermission(terminalId);
            expect(await client.request('sessions.answer', { sessionId, allow: true })).toBe(true);
          },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(0);
      },
    );

    it.each([
      ['Edit', 150, 1],
      ['Edit', 250, 0],
      ['other', 150, 0],
    ] as const)(
      'orders a permission notice for %s at %i against desktop Deny',
      async (toolId, at, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [{ event: 'Notification', at, toolId }],
          { notification_type: 'permission_prompt' },
          [
            { event: 'PermissionRequest', at: 80, toolId: 'Read', toolName: 'Read' },
            { event: 'PermissionRequest', at: 100, toolId: 'Edit', toolName: 'Edit' },
          ],
          async (sessionId, terminalId) => {
            await showPermission(terminalId);
            const clock = vi.spyOn(Date, 'now').mockReturnValue(200);
            try {
              expect(await client.request('sessions.answer', { sessionId, allow: false })).toBe(
                true,
              );
            } finally {
              clock.mockRestore();
            }
            await client.request(
              'hooks.event',
              hookEvent(
                'PostToolUse',
                { session_id: 'original', tool_use_id: 'Read' },
                { sessionEnv: sessionId, at: 300 },
              ),
            );
          },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [100, 1],
      [150, 0],
    ] as const)(
      'checks a replayed anonymous request at %i after desktop Allow and tool completion',
      async (at, count) => {
        const request = { event: 'PermissionRequest', at: 100, toolName: 'Edit' };
        const { hook, messages } = await recover(
          'working',
          'claude',
          [{ ...request, at }],
          {},
          [request],
          async (sessionId, terminalId) => {
            await showPermission(terminalId);
            expect(await client.request('sessions.answer', { sessionId, allow: true })).toBe(true);
            await client.request(
              'hooks.event',
              hookEvent(
                'PostToolUse',
                { session_id: 'original', tool_name: 'Edit' },
                { sessionEnv: sessionId, at: 200 },
              ),
            );
          },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it.each([
      [undefined, 'idle'],
      ['Edit', 'idle'],
      ['other', 'needs_you'],
    ] as const)(
      'matches a permission notice for %s to the denied request before restart',
      async (toolId, state) => {
        const denied = { event: 'PermissionRequest', at: 100, toolId: 'Edit', toolName: 'Edit' };
        const { hook, messages } = await recover(
          'working',
          'claude',
          [denied],
          {},
          [
            denied,
            ...(toolId === 'other'
              ? [{ event: 'Notification', at: 150, notice: 'permission_prompt', toolId: 'Edit' }]
              : []),
            { event: 'Notification', at: 200, notice: 'permission_prompt', toolId },
          ],
          async (sessionId, terminalId) => {
            expect(daemon.sessions.get(sessionId).attention).toBe('Asks for permission');
            await showPermission(terminalId);
            expect(await client.request('sessions.answer', { sessionId, allow: false })).toBe(true);
            expect(daemon.sessions.get(sessionId).state).toBe(state);
            await client.request(
              'hooks.event',
              hookEvent(
                'PostToolUse',
                { session_id: 'original', tool_use_id: 'background' },
                { sessionEnv: sessionId, at: 300 },
              ),
            );
          },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(state === 'idle' ? 1 : 0);
      },
    );

    it.each([false, true])(
      'keeps a denied request closed when restart replays it and the other result (notice: %s)',
      async (notice) => {
        const denied = { event: 'PermissionRequest', at: 200, toolId: 'Edit', toolName: 'Edit' };
        const read = {
          event: 'PermissionRequest',
          at: notice ? 220 : 100,
          toolId: 'Read',
          toolName: 'Read',
        };
        const { hook, messages } = await recover(
          'working',
          'claude',
          [denied, { event: 'PostToolUse', at: 300, toolId: 'Read' }],
          {},
          notice
            ? [
                denied,
                read,
                { event: 'Notification', at: 250, notice: 'permission_prompt', toolId: 'Edit' },
              ]
            : [read, denied],
          async (sessionId, terminalId) => {
            await showPermission(terminalId);
            expect(await client.request('sessions.answer', { sessionId, allow: false })).toBe(true);
          },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(1);
      },
    );

    it.each([
      [true, true, 'Edit'],
      [false, true, 'Edit'],
      [false, true, 'Read'],
      [false, false, 'Read'],
    ] as const)(
      'keeps the other approval pending after a desktop answer (anonymous: %s, allow: %s, first result: %s)',
      async (anonymous, allow, firstResult) => {
        const { session, terminal } = await startSession();
        const send = (event: string, tool_use_id: string) =>
          client.request(
            'hooks.event',
            hookEvent(
              event,
              {
                session_id: 'original',
                tool_use_id: anonymous ? undefined : tool_use_id,
                tool_name: tool_use_id,
              },
              { sessionEnv: session.id },
            ),
          );
        await showPermission(terminal.id);
        await send('PermissionRequest', 'Read');
        await send('PermissionRequest', 'Edit');
        const answer = () => client.request('sessions.answer', { sessionId: session.id, allow });
        expect(await answer()).toBe(true);
        expect(await answer()).toBe(false);
        expect(daemon.sessions.get(session.id).state).toBe('needs_you');
        await send('PostToolUse', firstResult);
        if (firstResult === 'Read') {
          expect(await answer()).toBe(false);
          expect(daemon.sessions.get(session.id).state).toBe('working');
          return;
        }
        if (anonymous) {
          expect(daemon.sessions.get(session.id).state).toBe('needs_you');
          await send('UserPromptSubmit', 'next');
          expect(daemon.sessions.get(session.id).state).toBe('working');
          return;
        }
        expect(await answer()).toBe(false);
        expect(daemon.sessions.get(session.id)).toMatchObject({
          state: 'needs_you',
          attention: 'Wants to run Read',
        });
        await send('PermissionRequest', 'Read');
        expect(await answer()).toBe(true);
        await send('PostToolUse', 'Read');
        expect(daemon.sessions.get(session.id).state).toBe('working');
      },
    );

    it('ignores a delayed approval from before the current turn', async () => {
      const { hook, messages } = await recover(
        'working',
        'claude',
        [{ event: 'PermissionRequest', at: 100, toolId: 'old' }],
        {},
        [
          { event: 'UserPromptSubmit', at: 150 },
          { event: 'PostToolUse', at: 200, toolId: 'new' },
        ],
      );
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([
      ['PermissionRequest', 'Bash', undefined, 100, 1],
      ['PermissionRequest', 'Bash', undefined, 150, 0],
      ['PreToolUse', 'AskUserQuestion', 'question', 100, 1],
      ['PreToolUse', 'AskUserQuestion', undefined, 100, 1],
      ['PreToolUse', 'AskUserQuestion', undefined, 150, 0],
    ] as const)(
      'checks %s for %s (%s) at %i against the request an ID-less result completed',
      async (event, toolName, toolId, at, count) => {
        const { hook, messages } = await recover(
          'working',
          'claude',
          [{ event, at, toolId }],
          { tool_name: toolName },
          [
            { event, at: 100, toolId, toolName },
            { event: 'PostToolUse', at: 200, toolName },
          ],
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );

    it('ignores a replayed request older than the saved tool result', async () => {
      const at = Date.now() - 1000;
      const request = { event: 'PermissionRequest', at, toolId: 'done' };
      const { hook, messages } = await recover('working', 'claude', [request], {}, [
        request,
        { event: 'PostToolUse', at: at + 1, toolId: 'done' },
      ]);
      await hook('SessionStart', 'original');
      expect(await messages()).toHaveLength(1);
    });

    it.each([
      ['claude', 'AskUserQuestion', 'question', 'question', 1],
      ['codex', 'request_user_input', undefined, undefined, 1],
      ['claude', 'AskUserQuestion', 'question', 'other', 0],
    ] as const)(
      'matches %s %s request %s against result %s',
      async (agent, tool_name, question, result, count) => {
        const { hook, messages } = await recover(
          'working',
          agent,
          [
            { event: 'PreToolUse', toolId: question },
            { event: 'PostToolUse', toolId: result },
          ],
          { tool_name },
        );
        await hook('SessionStart', 'original');
        expect(await messages()).toHaveLength(count);
      },
    );
  });

  it('resumes a live session on its own after a restart, and does not end it', async () => {
    const { session } = await startSession();
    await restartDaemon();
    await waitFor(() => !daemon.sessions.get(session.id).needsReopen);
    const terminals = await client.request('terminals.list', { sessionId: session.id });
    const agent = terminals.find((terminal) => terminal.kind === 'agent')!;
    expect(agent.alive).toBe(true);
    await waitFor(() => daemon.host.buffer(agent.id).includes('fake agent ready'));
    expect(daemon.sessions.get(session.id).state).not.toBe('ended');
    const activity = daemon.store.activityOf([session.id]).map((entry) => entry.text);
    expect(activity).toContain('Reopened');
    expect(activity).not.toContain('Ended');
  });

  it.each(['idle', 'starting', 'working'] as const)(
    'keeps a completed %s session in Done without relaunching it after a restart',
    async (state) => {
      const { session } = await startSession();
      const done = {
        delivered: [],
        leftOut: [],
        summary: 'Finished.',
        at: Date.now(),
        clearedAt: null,
      };
      daemon.store.updateSession(session.id, { state, done, agentSessionId: 'original' });
      await restartDaemon();
      expect(daemon.sessions.get(session.id)).toMatchObject({
        state: 'ended',
        needsReopen: false,
        done,
      });
      expect(daemon.sessions.agentRunning(session.id)).toBe(false);
      await client.request('sessions.reopen', { sessionId: session.id });
      await waitFor(() => daemon.sessions.agentRunning(session.id));
    },
  );
});
