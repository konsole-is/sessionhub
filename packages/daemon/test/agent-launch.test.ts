import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PROJECT_RULE, type Config, type Notifications } from '@sessionhub/protocol';
import { messageRule } from '../src/agents/message-label.ts';
import { PROJECT_LAUNCH_RULE } from '../src/agents/project-skill.ts';
import { slashed, windowsLacks } from '../../../test/platform.ts';
import { writeProgram } from './fake-program.ts';
import { fakeAgent, fakeAgentCommand, fakeCodex, oneLine } from './helpers.ts';
import { fakeClaude, waitFor, waitForAgentArgs } from './review-daemon.ts';
import { SUBMIT_DELAY_MS } from '../src/sessions/session-service.ts';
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

describe('starting agents and typing to them', () => {
  useDaemon();

  it('starts an agent in a terminal and streams its output to an attached client', async () => {
    const session = await client.request('sessions.create', { cwd: repo, title: 'Restore loop' });
    expect(session).toMatchObject({
      title: 'Restore loop',
      cwd: repo,
      agent: 'fake',
      outside: false,
    });

    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    // The client listens before it attaches, as the app does. The first output can come
    // before the attach reply is handled, and a listener added after it would miss that output.
    const events: Notifications['terminal.data'][] = [];
    client.on('terminal.data', (event) => {
      if (event.terminalId === terminal!.id) events.push(event);
    });
    const attached = await client.request('terminals.attach', { terminalId: terminal!.id });
    const output = () => attached.buffer + events.map(({ data }) => data).join('');
    await waitFor(() => output().includes('fake agent ready'));

    await client.request('terminals.write', { terminalId: terminal!.id, data: 'hello\r' });
    await waitFor(() => output().includes('got: hello'));
    // Each output starts where the buffer and the outputs before it end.
    let position = attached.end;
    expect(attached.generation).toBeTypeOf('number');
    for (const { data, start, generation } of events) {
      expect(generation).toBe(attached.generation);
      expect(start).toBe(position);
      position = start! + data.length;
    }
  });

  it('keeps an exec Codex profile visible to foreground checks and hooks', async () => {
    const command = fakeCodex(home);
    writeFileSync(join(home, '.bashrc'), 'CODEX_PROFILE=work\n');
    await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/bash' } });
    await setConfig({
      agents: {
        work: {
          command: `exec ${command} ${fakeAgent} --profile "$CODEX_PROFILE" # work profile`,
          resume: null,
        },
      },
      defaultAgent: 'work',
    });
    const { session, terminal } = await startSession();
    await waitForAgentArgs(() => daemon.host.buffer(terminal.id));
    expect(daemon.host.buffer(terminal.id)).toContain('args: ["--profile","work","--no-daemon"]');
    await client.request(
      'hooks.event',
      hookEvent(
        'SessionStart',
        { session_id: 'native' },
        { agent: 'codex', sessionEnv: session.id },
      ),
    );
    expect(daemon.sessions.tracksTurns(session.id)).toBe(true);
  });

  it('discovers the expanded Codex home and leaves permission answers to the terminal', async () => {
    const command = fakeCodex(home);
    await setConfig({
      agents: {
        work: { command: `CODEX_HOME="$HOME/.work" ${command} ${fakeAgent}`, resume: null },
      },
      defaultAgent: 'work',
    });
    const { session } = await startSession();
    const profile = join(home, '.work');
    const env = { agent: 'codex', sessionEnv: session.id, configDir: profile };
    const transcript = join(home, 'rollout.jsonl');
    writeFileSync(
      transcript,
      JSON.stringify({
        timestamp: new Date().toISOString(),
        type: 'event_msg',
        payload: { type: 'agent_message', message: 'Ready to build' },
      }),
    );
    await client.request(
      'hooks.event',
      hookEvent('SessionStart', { session_id: 'main', transcript_path: transcript }, env),
    );
    await setConfig({
      agents: { claude: { command: 'claude', resume: null } },
      defaultAgent: 'claude',
    });
    await client.request(
      'hooks.event',
      hookEvent('PermissionRequest', { session_id: 'main', tool_name: 'Bash' }, env),
    );
    const overview = await client.request('overview.get', { sessionId: session.id });
    expect.soft(overview).toMatchObject({
      canAnswerPermission: false,
      lastMessage: 'Ready to build',
      session: { state: 'needs_you' },
    });
    expect.soft(daemon.sessions.tracksTurns(session.id)).toBe(true);
    expect.soft(daemon.sessions.hookNotes(session.id)).toBe(true);
    const homes = await client.request('install.status', { agent: 'codex' });
    expect(homes.map((item) => item.configDir)).toContain(profile);
    await client.request('sessions.stop', { sessionId: session.id });
    await expect(client.request('sessions.reopen', { sessionId: session.id })).rejects.toThrow(
      'Restore the original work profile',
    );
  });

  it('routes Codex instructions, hooks and MCP reports by session in a shared folder', async () => {
    const command = fakeCodex(home);
    await setConfig({
      agents: { work: { command: `${command} ${fakeAgent}`, resume: null } },
      defaultAgent: 'work',
    });
    const sessions = [await startSession(), await startSession()];
    const ids = sessions.map(({ session }) => session.id);
    for (const id of ids) {
      const env = { agent: 'codex', sessionEnv: id };
      const answer = await client.request(
        'hooks.event',
        hookEvent('SessionStart', { session_id: id }, env),
      );
      expect(JSON.parse(answer!.stdout!).hookSpecificOutput).toMatchObject({
        hookEventName: 'SessionStart',
        additionalContext: expect.stringContaining('sessionhub'),
      });
      expect(daemon.sessions.tracksTurns(id)).toBe(true);
      await client.request(
        'hooks.event',
        hookEvent('UserPromptSubmit', { prompt: id, session_id: id }, env),
      );
      const caller = { sessionEnv: id, parentPid: 0 };
      await client.request('mcp.call', { caller, tool: 'report_status', args: { summary: id } });
    }
    for (const id of ids) {
      const caller = { sessionEnv: id, parentPid: 0 };
      const result = await client.request('mcp.call', { caller, tool: 'read_status', args: {} });
      expect(JSON.parse(result.text).summary).toBe(id);
      expect(daemon.sessions.get(id).state).toBe('working');
    }
  });

  it.each([
    'codex',
    'env CODEX_HOME=/tmp/profile codex',
    'env -u OPENAI_API_KEY codex',
    'export CODEX_HOME=/tmp/profile && codex',
    'claude && codex',
    'claude --settings .claude/settings.json',
    'claude --mcp-config=.mcp.json',
    './claude',
    '"./my tools/claude"',
    '"/opt/my tools/claude" --settings .claude/settings.json',
    '"/opt/my tools/claude"&& codex',
    'wrapper',
  ])('refuses %s in untrusted reviews before creating a worktree', async (command) => {
    await setConfig({
      agents: { work: { command, resume: null } },
      defaultAgent: 'work',
    });
    await expect(
      daemon.sessions.create({ cwd: repo }, 'owner', { untrustedCode: true }),
    ).rejects.toThrow(/untrusted/);
  });

  it('refuses settings in the model arguments of an untrusted review', async () => {
    await setConfig({
      agents: {
        work: {
          command: 'claude',
          resume: null,
          model: '--settings .claude/settings.json --model {model}',
        },
      },
      defaultAgent: 'work',
    });
    await expect(
      daemon.sessions.create({ cwd: repo, model: 'test' }, 'owner', { untrustedCode: true }),
    ).rejects.toThrow(/untrusted/);
  });

  it('uses the default home when env unsets CODEX_HOME', async () => {
    await restartDaemon(undefined, { env: { ...daemonEnv(), CODEX_HOME: join(home, 'other') } });
    await setConfig({
      agents: { work: { command: 'env -u CODEX_HOME codex', resume: null } },
      defaultAgent: 'work',
    });
    expect(daemon.sessions.codexHome('work')).toBe(join(home, '.codex'));
  });

  it.each([false, true])(
    'preserves Codex launch context with hooks installed: %s',
    async (installed) => {
      await client.request('install.run', { agent: 'codex', configDir: join(home, '.codex') });
      const command = fakeCodex(home);
      const profile = join(home, 'work profile');
      if (installed) await client.request('install.run', { agent: 'codex', configDir: profile });
      await setConfig({
        agents: {
          work: { command: `env CODEX_HOME="${profile}" ${command} ${fakeAgent}`, resume: null },
        },
        defaultAgent: 'work',
        agentInstructions: '- Always test.',
      });
      const session = await client.request('sessions.create', { cwd: repo, prompt: 'Fix this.' });
      const [terminal] = await client.request('terminals.list', { sessionId: session.id });
      await waitFor(() => daemon.host.buffer(terminal!.id).includes('Fix this.'));
      expect(daemon.host.buffer(terminal!.id)).toContain('- Always test.');
      expect(daemon.sessions.get(session.id).configDir).toBe(profile);
      const homes = await client.request('install.status', { agent: 'codex' });
      expect(homes.map((item) => item.configDir)).toEqual([join(home, '.codex'), profile]);
    },
  );

  it('checks the complete Codex fallback prompt before starting a session', async () => {
    await setConfig({
      agents: { codex: { command: 'codex', resume: null } },
      defaultAgent: 'codex',
      agentInstructions: '- Always test.\0',
    });
    await expect(daemon.sessions.create({ cwd: repo, prompt: 'Fix this.' })).rejects.toThrow(/NUL/);
    expect(daemon.store.listSessions()).toHaveLength(0);
  });

  it('keeps the identity of a running Claude terminal after a profile edit', async () => {
    const { agents } = await client.request('config.get', {});
    const command = fakeClaude(home);
    await setConfig({ agents: { ...agents, fake: { ...agents.fake!, command } } });
    const { id: sessionId } = await client.request('sessions.create', { cwd: repo });
    await setConfig({ agents });
    const [agent] = await client.request('terminals.list', { sessionId });
    expect(agent?.usesClaude).toBe(true);
  });

  it('tells how to move through the history of an agent that it knows, and not of a shell', async () => {
    const marks = async (sessionId: string) =>
      (await client.request('terminals.list', { sessionId })).map(({ kind, history }) => [
        kind,
        history?.messageMark,
      ]);
    const useCommand = async (command: string) => {
      const { agents } = await client.request('config.get', {});
      await setConfig({ agents: { ...agents, fake: { ...agents.fake!, command } } });
    };
    const other = await client.request('sessions.create', { cwd: repo });
    const claude = slashed(join(home, 'claude'));
    writeFileSync(claude, `#!/bin/sh\nexec ${fakeAgentCommand}\n`);
    chmodSync(claude, 0o755);
    await useCommand(`${claude} --model opus`);
    const known = await client.request('sessions.create', { cwd: repo });
    await client.request('terminals.openShell', { sessionId: known.id });
    const expected = [
      ['agent', '❯ '],
      ['shell', undefined],
    ];
    expect(await marks(known.id)).toEqual(expected);
    // A new command in the settings does not change the agents that run.
    expect(await marks(other.id)).toEqual([['agent', undefined]]);
    await useCommand('another-agent');
    expect(await marks(known.id)).toEqual(expected);
  });

  it('rejects an agent name that is not in the configuration, also a name of Object', async () => {
    for (const agent of ['nope', 'toString', '__proto__']) {
      await expect(client.request('sessions.create', { cwd: repo, agent })).rejects.toMatchObject({
        code: 'invalid',
      });
    }
  });

  it('quotes the agent session id in the resume command', async () => {
    await setConfig({
      agents: {
        fake: {
          command: fakeAgentCommand,
          resume: `${fakeAgentCommand} --resume {id} "{id}"`,
        },
      },
    });
    const marker = join(home, 'marker');
    const id = `abc; touch ${marker} $&`;
    const session = await client.request('sessions.create', { cwd: repo });
    await client.request('sessions.stop', { sessionId: session.id });
    daemon.store.updateSession(session.id, { agentSessionId: id });
    await client.request('sessions.reopen', { sessionId: session.id });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitForAgentArgs(() => daemon.host.buffer(terminal!.id));
    expect(daemon.host.buffer(terminal!.id)).toContain(
      `args: ${JSON.stringify(['--resume', id, id])}`,
    );
    expect(existsSync(marker)).toBe(false);
  });

  describe('the model of a session', () => {
    it('queries the configured CLI with lookup arguments only', async () => {
      const bin = join(home, 'work tools');
      mkdirSync(bin);
      writeProgram(
        bin,
        'claude',
        `read -r init
        test -z "$CLAUDECODE" || exit 1
        case "$*" in *--dangerously-skip-permissions*) exit 1 ;; esac
        echo '{"type":"control_response","response":{"request_id":"models","response":{"models":[{"value":"work","displayName":"Work"}]}}}'`,
      );
      writeProgram(home, 'claude', 'exit 1');
      await restartDaemon(undefined, {
        env: { ...daemonEnv(), PATH: home + delimiter + process.env.PATH },
      });
      const program = slashed(join(bin, process.platform === 'win32' ? 'claude.cmd' : 'claude'));
      await setConfig({
        agents: {
          claude: { command: `"${program}" --dangerously-skip-permissions`, resume: null },
        },
      });
      expect(await client.request('agents.models', { agent: 'claude' })).toEqual([
        { value: 'work', label: 'Work' },
      ]);
      await setConfig({ agents: { claude: { command: './claude', resume: null } } });
      await expect(client.request('agents.models', { agent: 'claude' })).rejects.toMatchObject({
        code: 'unavailable',
      });
    });

    it('looks up models in each configured agent folder', async () => {
      const bin = join(home, 'bin');
      mkdirSync(bin);
      writeProgram(
        bin,
        'claude',
        `read -r init
        case "$CLAUDE_CONFIG_DIR" in *work-claude) ;; *) exit 1 ;; esac
        echo '{"type":"control_response","response":{"request_id":"models","response":{"models":[{"value":"opus","displayName":"Opus"}]}}}'`,
      );
      writeProgram(
        bin,
        'codex',
        `read -r init
        case "$CODEX_HOME" in *work-codex) model=work ;; "") model=first ;; *) exit 1 ;; esac
        echo '{"id":1,"result":{}}'
        read -r ready
        read -r list
        printf '{"id":2,"result":{"data":[{"model":"%s","displayName":"Codex"}]}}\\n' "$model"`,
      );
      await restartDaemon(undefined, {
        env: { ...daemonEnv(), PATH: bin + delimiter + process.env.PATH },
      });
      await setConfig({
        agents: {
          claude: { command: 'CLAUDE_CONFIG_DIR=~/work-claude claude', resume: null },
          codex: { command: 'CODEX_HOME=~/work-codex codex --no-daemon', resume: null },
        },
      });
      expect(await client.request('agents.models', { agent: 'claude' })).toEqual([
        { value: 'opus', label: 'Opus' },
      ]);
      expect(await client.request('agents.models', { agent: 'codex' })).toEqual([
        { value: 'work', label: 'Codex' },
      ]);
      await setConfig({ agents: { codex: { command: 'codex', resume: null } } });
      expect(await client.request('agents.models', { agent: 'codex' })).toEqual([
        { value: 'first', label: 'Codex' },
      ]);
    });

    const fakeWithModel = (resume: string | null = null) => ({
      fake: {
        command: fakeAgentCommand,
        resume,
        model: '--model {model}',
      },
    });
    const agentArgs = async (sessionId: string) => {
      const [terminal] = await client.request('terminals.list', { sessionId });
      await waitForAgentArgs(() => daemon.host.buffer(terminal!.id));
      return daemon.host.buffer(terminal!.id);
    };

    it('keeps one scrollback flag from the Codex model on start and resume', async () => {
      const command = `${fakeCodex(home)} ${fakeAgent}`;
      await setConfig({
        agents: {
          codex: {
            command,
            resume: `${command} resume {id}`,
            model: '--no-alt-screen --model {model}',
          },
        },
      });
      const session = await client.request('sessions.create', {
        cwd: repo,
        agent: 'codex',
        model: 'test',
      });
      expect(await agentArgs(session.id)).toContain(
        'args: ["--no-alt-screen","--model","test","--no-daemon"]',
      );
      await client.request('sessions.stop', { sessionId: session.id });
      daemon.store.updateSession(session.id, { agentSessionId: 'native' });
      await client.request('sessions.reopen', { sessionId: session.id });
      expect(oneLine(await agentArgs(session.id))).toContain(
        'args: ["resume","native","--no-alt-screen","--model","test","--no-daemon"]',
      );
    });

    it('keeps one scrollback flag from the Codex prompt before the quoted separator', async () => {
      const command = `${fakeCodex(home)} ${fakeAgent}`;
      await setConfig({
        agents: { codex: { command, resume: null, prompt: '--no-alt-screen "--" {prompt}' } },
      });
      const session = await client.request('sessions.create', {
        cwd: repo,
        agent: 'codex',
        prompt: 'Hello there.',
      });
      const output = oneLine(await agentArgs(session.id));
      expect(output).toContain('args: ["--no-alt-screen","--no-daemon","--","');
      expect(output).toContain('Hello there."]');
    });

    it.each(['sonnet', undefined])(
      'keeps the original choice %s on reopen after the default changes',
      async (defaultModel) => {
        const { fake } = fakeWithModel(`${fakeAgentCommand} --resume {id}`);
        await setConfig({ agents: { fake: { ...fake, defaultModel } } });
        const session = await client.request('sessions.create', { cwd: repo });
        expect(session.model).toBe(defaultModel ?? null);
        const args = defaultModel ? ['--model', defaultModel] : [];
        expect(await agentArgs(session.id)).toContain(`args: ${JSON.stringify(args)}`);
        await client.request('sessions.stop', { sessionId: session.id });
        daemon.store.updateSession(session.id, { agentSessionId: 'abc' });
        await setConfig({ agents: { fake: { ...fake, defaultModel: 'opus' } } });
        await client.request('sessions.reopen', { sessionId: session.id });
        expect(await agentArgs(session.id)).toContain(
          `args: ${JSON.stringify(['--resume', 'abc', ...args])}`,
        );
      },
    );

    it('starts the child of spawn_session with the model that the parent chose', async () => {
      await setConfig({ agents: { fake: { ...fakeWithModel().fake, defaultModel: 'opus' } } });
      const parent = await client.request('sessions.create', { cwd: repo });
      expect(parent.model).toBe('opus');
      const { text } = await client.request('mcp.call', {
        caller: { sessionEnv: parent.id, parentPid: 0 },
        tool: 'spawn_session',
        args: { cwd: repo, prompt: 'Build the page.', model: 'sonnet' },
      });
      const child = daemon.store.childrenOf(parent.id)[0]!;
      expect(child.model).toBe('sonnet');
      expect(text).toContain('sonnet');
      expect(await agentArgs(child.id)).toContain(
        `args: ${JSON.stringify(['--model', 'sonnet', 'Build the page.'])}`,
      );
    });

    it('starts the child with the default of its agent when the parent chose no model', async () => {
      await setConfig({ agents: fakeWithModel() });
      const parent = await client.request('sessions.create', { cwd: repo });
      await client.request('mcp.call', {
        caller: { sessionEnv: parent.id, parentPid: 0 },
        tool: 'spawn_session',
        args: { cwd: repo, prompt: 'Build the page.' },
      });
      const child = daemon.store.childrenOf(parent.id)[0]!;
      expect(child.model).toBeNull();
      expect(await agentArgs(child.id)).toContain(`args: ${JSON.stringify(['Build the page.'])}`);
    });

    describe('the agent of a session that another agent starts', () => {
      const agents = () => ({
        ...fakeWithModel(),
        other: { ...fakeWithModel().fake, defaultModel: 'sonnet' },
        third: fakeWithModel().fake,
      });
      const spawn = (caller: string, args: object, tool = 'spawn_session') =>
        client.request('mcp.call', {
          caller: { sessionEnv: caller, parentPid: 0 },
          tool,
          args: { cwd: repo, prompt: 'Build the page.', ...args },
        });
      const started = (text: string) =>
        daemon.store.getSession(/Started session (\S+) /.exec(text)![1]!)!;

      it('is the agent of the caller, not the default agent', async () => {
        await setConfig({ agents: agents() });
        const parent = await client.request('sessions.create', { cwd: repo, agent: 'other' });
        const { text } = await spawn(parent.id, {});
        expect(started(text)).toMatchObject({ agent: 'other', model: 'sonnet' });
        expect(text).toContain('with other');
      });

      it.each(['parent', 'root'])(
        'is the agent of the caller for a %s sibling',
        async (placement) => {
          await setConfig({ agents: agents() });
          const parent = await client.request('sessions.create', { cwd: repo });
          const caller = await client.request('sessions.create', {
            cwd: repo,
            agent: 'other',
            parentId: parent.id,
          });
          const { text } = await spawn(caller.id, { placement }, 'spawn_sibling_session');
          expect(started(text).agent).toBe('other');
        },
      );

      it('is the agent that the caller names', async () => {
        await setConfig({ agents: agents() });
        const parent = await client.request('sessions.create', { cwd: repo, agent: 'other' });
        const { text } = await spawn(parent.id, { agent: 'third' });
        expect(started(text)).toMatchObject({ agent: 'third', model: null });
      });

      it('is the default agent when the configuration no longer has that of the caller', async () => {
        await setConfig({ agents: agents() });
        const parent = await client.request('sessions.create', { cwd: repo, agent: 'other' });
        await setConfig({ agents: fakeWithModel() });
        const { text } = await spawn(parent.id, {});
        expect(started(text).agent).toBe('fake');
      });

      it('names the configured agents when the caller asks for an unknown one', async () => {
        await setConfig({ agents: agents() });
        const parent = await client.request('sessions.create', { cwd: repo });
        await expect(spawn(parent.id, { agent: 'missing' })).rejects.toThrow(
          /missing.*fake, other, third/,
        );
        expect(daemon.store.childrenOf(parent.id)).toEqual([]);
      });
    });

    it('passes the model as one argument that the shell never reads', async () => {
      await setConfig({ agents: fakeWithModel() });
      const marker = join(home, 'marker');
      const model = `x; touch ${marker} $HOME'"`;
      const session = await client.request('sessions.create', { cwd: repo, model });
      expect(await agentArgs(session.id)).toContain(`args: ${JSON.stringify(['--model', model])}`);
      expect(existsSync(marker)).toBe(false);
    });

    it('keeps the model when the session reopens', async () => {
      await setConfig({ agents: fakeWithModel(`${fakeAgentCommand} --resume {id}`) });
      const session = await client.request('sessions.create', { cwd: repo, model: 'opus' });
      await client.request('sessions.stop', { sessionId: session.id });
      daemon.store.updateSession(session.id, { agentSessionId: 'abc' });
      await client.request('sessions.reopen', { sessionId: session.id });
      expect(await agentArgs(session.id)).toContain(
        `args: ${JSON.stringify(['--resume', 'abc', '--model', 'opus'])}`,
      );
    });

    it('refuses to reopen a session whose model the agent can no longer take', async () => {
      await setConfig({ agents: fakeWithModel(`${fakeAgentCommand} --resume {id}`) });
      const session = await client.request('sessions.create', { cwd: repo, model: 'opus' });
      await client.request('sessions.stop', { sessionId: session.id });
      await setConfig({
        agents: { fake: { command: fakeAgentCommand, resume: null } },
      });
      const before = await client.request('terminals.list', { sessionId: session.id });
      await expect(
        client.request('sessions.reopen', { sessionId: session.id }),
      ).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('opus') });
      expect(await client.request('terminals.list', { sessionId: session.id })).toEqual(before);
    });

    it('refuses a model for an agent whose configuration takes none', async () => {
      await expect(
        client.request('sessions.create', { cwd: repo, model: 'sonnet' }),
      ).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('"model"') });
      expect(await client.request('sessions.list', {})).toEqual([]);
    });

    it('refuses a model that the agent could read as an option', async () => {
      await setConfig({ agents: fakeWithModel() });
      for (const model of ['--settings=x', '  ', 'a\nb'])
        await expect(client.request('sessions.create', { cwd: repo, model })).rejects.toMatchObject(
          { code: 'invalid' },
        );
      expect(await client.request('sessions.list', {})).toEqual([]);
    });
  });

  it('leaves no comment thread when the comment cannot reach the agent', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    await client.request('sessions.stop', { sessionId: session.id });
    await expect(
      client.request('threads.create', {
        sessionId: session.id,
        root: repo,
        path: 'restore.go',
        fromLine: 3,
        toLine: 4,
        body: 'Return the error here.',
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(daemon.store.threadsOf(session.id)).toEqual([]);
  });

  it('answers a permission prompt only while it is on the screen', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    const show = async (line: string) => {
      await client.request('terminals.write', { terminalId: terminal!.id, data: `${line}\r` });
      await waitFor(() => daemon.host.buffer(terminal!.id).includes(`got: ${line}`));
    };
    const answer = () => client.request('sessions.answer', { sessionId: session.id, allow: true });
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));

    const waitOnPermission = () =>
      daemon.store.updateSession(session.id, {
        state: 'needs_you',
        attention: 'Wants to run ls',
        attentionKind: 'permission',
      });
    waitOnPermission();
    await show('Do you want to make this edit?');
    expect(await answer()).toBe(false);

    await show('1. Yes');
    daemon.store.updateSession(session.id, { state: 'working', attention: null });
    expect(await answer()).toBe(false);
    // A GitHub event wants a look, not an answer.
    daemon.store.updateSession(session.id, {
      state: 'needs_you',
      attention: 'Changes requested',
      attentionKind: 'review',
    });
    expect(await answer()).toBe(false);
    waitOnPermission();
    expect(await answer()).toBe(true);
    expect(daemon.sessions.get(session.id)).toMatchObject({
      state: 'working',
      attention: null,
      attentionKind: null,
    });
    expect(await answer()).toBe(false);

    waitOnPermission();
    expect(await client.request('sessions.answer', { sessionId: session.id, allow: false })).toBe(
      true,
    );
    expect(daemon.sessions.get(session.id)).toMatchObject({ state: 'idle', attention: null });
  });

  it('types the answer option that the owner picked into the agent, once', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));
    const choose = (option: number) =>
      client.request('sessions.choose', { sessionId: session.id, option });
    const ask = (attentionKind: 'question' | 'review') =>
      daemon.store.updateSession(session.id, {
        state: 'needs_you',
        attention: 'Merge it?',
        attentionKind,
        attentionOptions: ['Approve', 'Deny'],
      });

    // A GitHub event wants a look, not an answer.
    ask('review');
    expect(await choose(0)).toBe(false);
    ask('question');
    expect(await choose(2)).toBe(false);
    expect(await choose(-1)).toBe(false);
    expect(await choose(1)).toBe(true);
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('got: Deny'));
    expect(daemon.sessions.get(session.id)).toMatchObject({
      state: 'working',
      attention: null,
      attentionOptions: null,
    });
    expect(await choose(0)).toBe(false);

    // A question without options takes no button answer.
    daemon.store.updateSession(session.id, {
      state: 'needs_you',
      attention: 'What next?',
      attentionKind: 'question',
    });
    expect(await choose(0)).toBe(false);
  });

  it('types a saved prompt into the agent, and presses Enter only when asked to', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));
    const send = (text: string, submit: boolean) =>
      client.request('sessions.sendPrompt', { sessionId: session.id, text, submit });

    daemon.store.updateSession(session.id, {
      state: 'needs_you',
      attention: 'What next?',
      attentionKind: 'question',
    });
    expect(await send('draft order', false)).toBe(true);
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('draft order'));
    await new Promise((resolve) => setTimeout(resolve, 3 * SUBMIT_DELAY_MS));
    expect(daemon.host.buffer(terminal!.id)).not.toContain('got: draft order');
    expect(daemon.sessions.get(session.id)).toMatchObject({ state: 'needs_you' });

    // The Enter submits what the input holds: the draft and the prompt.
    expect(await send(' and ship it', true)).toBe(true);
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('got: draft order and ship it'));
    expect(daemon.sessions.get(session.id)).toMatchObject({ state: 'working', attention: null });

    await daemon.sessions.stop(session.id);
    expect(await send('run the review loop', true)).toBe(false);
  });

  it('answers a saved prompt only after the message queued before it and the prompt are typed', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));

    const writes: string[] = [];
    const write = daemon.host.write.bind(daemon.host);
    vi.spyOn(daemon.host, 'write').mockImplementation((id, data) => {
      writes.push(data);
      write(id, data);
    });
    // sendToAgent reads the agent state that refreshAgents keeps, as its callers do.
    await daemon.sessions.refreshAgents();
    expect(
      daemon.sessions.sendToAgent(session.id, 'queued comment', {
        label: { from: 'sessionhub', purpose: 'test' },
      }),
    ).toBe(true);
    expect(
      await client.request('sessions.sendPrompt', {
        sessionId: session.id,
        text: 'draft order',
        submit: false,
      }),
    ).toBe(true);
    expect(writes).toEqual(['queued comment', '\r', 'draft order']);
    vi.restoreAllMocks();
  });

  it('keeps a question that comes while a submitted saved prompt is still typing', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));

    const sent = daemon.sessions.sendPrompt(session.id, 'ship it', true);
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('ship it'));
    daemon.store.updateSession(session.id, {
      state: 'needs_you',
      attention: 'Which branch?',
      attentionKind: 'question',
    });
    expect(await sent).toBe(true);
    expect(daemon.sessions.get(session.id)).toMatchObject({ state: 'needs_you' });
  });

  it('answers a permission prompt whose choices stand inside a box', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitFor(() => daemon.host.buffer(terminal!.id).includes('fake agent ready'));
    for (const line of ['│ Do you want to proceed? │', '│ ❯ 1. Yes │']) {
      await client.request('terminals.write', { terminalId: terminal!.id, data: `${line}\r` });
      await waitFor(() => daemon.host.buffer(terminal!.id).includes(`got: ${line}`));
    }
    daemon.store.updateSession(session.id, {
      state: 'needs_you',
      attention: 'Wants to run ls',
      attentionKind: 'permission',
    });
    expect(await client.request('sessions.answer', { sessionId: session.id, allow: true })).toBe(
      true,
    );
  });

  it('types no comment into the shell that stays after the agent exits', async () => {
    const { session, terminal } = await startSession();
    await client.request('terminals.write', { terminalId: terminal.id, data: 'quit\r' });
    await waitFor(() => !daemon.sessions.agentRunning(session.id));
    const marker = join(home, 'marker');
    await expect(
      client.request('threads.create', {
        sessionId: session.id,
        root: repo,
        path: 'restore.go',
        fromLine: 3,
        toLine: 4,
        body: `touch ${marker}`,
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(daemon.host.isAlive(terminal.id)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(existsSync(marker)).toBe(false);
  });

  it('types no queued saved prompt into the shell when the agent exits before its turn', async () => {
    const { session, terminal } = await startSession();
    const marker = join(home, 'prompt-marker');
    await daemon.sessions.refreshAgents();
    expect(
      daemon.sessions.sendToAgent(session.id, 'quit', {
        label: { from: 'sessionhub', purpose: 'test' },
      }),
    ).toBe(true);
    expect(await daemon.sessions.sendPrompt(session.id, `touch ${marker}`, true)).toBe(false);
    expect(daemon.host.isAlive(terminal.id)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(existsSync(marker)).toBe(false);
  });

  it('counts an agent that a wrapper script starts as running, and the bare shell not', async () => {
    const wrapper = join(home, 'agent-wrapper.sh');
    // No exec: the script stays in the foreground, and the agent runs below it.
    writeFileSync(wrapper, `export WIDGETS=1\n${fakeAgentCommand} "$@"\n`);
    await setConfig({ agents: { fake: { command: `/bin/sh ${slashed(wrapper)}`, resume: null } } });
    const { session, terminal } = await startSession();
    expect(daemon.sessions.agentRunning(session.id)).toBe(true);
    await client.request('terminals.write', { terminalId: terminal.id, data: 'quit\r' });
    await waitFor(() => !daemon.sessions.agentRunning(session.id));
  });

  it('sends a message to Codex through its queue, also while the owner has a draft', async () => {
    const codex = fakeCodex(home);
    const log = join(home, 'queue.json');
    writeFileSync(
      join(repo, 'queue'),
      `require('node:fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));`,
    );
    await setConfig({ agents: { codex: { command: `${codex} ${fakeAgent}`, resume: null } } });
    const session = await client.request('sessions.create', { cwd: repo, agent: 'codex' });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    expect(await waitForAgentArgs(() => daemon.host.buffer(terminal!.id))).toEqual(['--no-daemon']);

    const threadId = '01a289eb-65e1-7433-8a5f-46b2d51483c5';
    await client.request('hooks.event', {
      agent: 'codex',
      event: 'SessionStart',
      payload: { session_id: threadId },
      sessionEnv: session.id,
      configDir: null,
      ancestors: [],
      searchPath: process.env.PATH!,
      at: Date.now(),
    });
    await client.request('terminals.write', { terminalId: terminal!.id, data: 'half a thought' });
    await daemon.sessions.refreshAgents();
    const label = { from: 'sessionhub', purpose: 'test' } as const;
    expect(await daemon.sessions.deliverToAgent(session.id, '-- Fix it', { label })).toBe(true);
    expect(JSON.parse(readFileSync(log, 'utf8'))).toEqual([
      `--thread=${threadId}`,
      expect.stringMatching(/^--message=-- Fix it\n/),
    ]);
    expect(daemon.host.buffer(terminal!.id)).not.toContain('Fix it');
  });

  // Codex runs its first hook when a turn starts, so these resumed agents never check in alone.
  describe('a resumed Codex before its first hook', () => {
    const threadId = '01a289eb-65e1-7433-8a5f-46b2d51483c5';
    const label = { from: 'sessionhub', purpose: 'test' } as const;
    const checkIn = (sessionId: string, searchPath?: string, event = 'SessionStart') =>
      client.request('hooks.event', {
        ...hookEvent(
          event,
          { session_id: threadId, source: 'resume' },
          { agent: 'codex', sessionEnv: sessionId, ...agentChain(sessionId) },
        ),
        ...(searchPath ? { searchPath } : {}),
      });
    const queued = () => {
      const log = join(home, 'queue.log');
      return existsSync(log) ? readFileSync(log, 'utf8') : '';
    };
    const output = (sessionId: string) =>
      daemon.host.buffer(daemon.sessions.agentTerminal(sessionId)!.id);
    const deliver = async (sessionId: string, text: string) => {
      await daemon.sessions.refreshAgents();
      return daemon.sessions.deliverToAgent(sessionId, text, { label });
    };
    const start = async ({ searchPath = process.env.PATH } = {}) => {
      writeFileSync(
        join(repo, 'queue'),
        `const fs = require('node:fs');
        if (fs.existsSync(${JSON.stringify(join(home, 'queue-fails'))})) process.exit(1);
        fs.appendFileSync(${JSON.stringify(join(home, 'queue.log'))}, process.argv.slice(2).join(' ') + '\\n');`,
      );
      const command = `${fakeCodex(home)} ${fakeAgent}`;
      await setConfig({
        agents: { codex: { command, resume: `${command} --resume {id} --edit-input` } },
      });
      const session = await client.request('sessions.create', { cwd: repo, agent: 'codex' });
      await waitFor(() => output(session.id).includes('fake agent ready'));
      await checkIn(session.id, searchPath);
      return session.id;
    };
    const restart = async (id: string, state: 'waiting' | 'working') => {
      daemon.store.updateSession(id, {
        state,
        ...(state === 'waiting' ? { attention: 'CI on #5', waitingSince: Date.now() } : {}),
      });
      await restartDaemon();
      await waitFor(() => output(id).includes('fake agent ready'));
    };

    it('takes a message in its queue after a restart, and keeps its wait', async () => {
      const id = await start();
      await restart(id, 'waiting');
      await waitFor(() => daemon.sessions.tracksTurns(id));
      expect(daemon.sessions.get(id)).toMatchObject({ state: 'waiting', hooksSeen: false });
      expect(await deliver(id, 'Rename it.')).toBe(true);
      expect(queued()).toContain(`--thread=${threadId} --message=Rename it.`);
      expect(output(id)).not.toContain('Rename it.');
    });

    it('continues an interrupted turn once', async () => {
      const id = await start();
      await restart(id, 'working');
      await waitFor(() => queued().includes('[sessionhub restart]'));
      await checkIn(id, process.env.PATH);
      expect(await deliver(id, 'marker')).toBe(true);
      expect(queued().match(/\[sessionhub restart\]/g)).toHaveLength(1);
      expect(output(id)).not.toContain('[sessionhub restart]');
    });

    it('is idle and takes messages when the owner reopens it', async () => {
      const id = await start();
      await client.request('sessions.stop', { sessionId: id });
      await client.request('sessions.reopen', { sessionId: id });
      await waitFor(() => daemon.sessions.get(id).state === 'idle');
      expect(await deliver(id, 'Rename it.')).toBe(true);
      expect(queued()).toContain('--message=Rename it.');
    });

    it('tracks the turns of the new process after the owner reopens it', async () => {
      const id = await start();
      await client.request('sessions.stop', { sessionId: id });
      await client.request('sessions.reopen', { sessionId: id });
      // On Windows the session can turn idle before the process that agentChain looks for exists.
      await waitFor(() => output(id).includes('fake agent ready'));
      await waitFor(() => daemon.sessions.get(id).state === 'idle');
      await checkIn(id, process.env.PATH);
      expect(daemon.sessions.get(id).hooksSeen).toBe(true);
      await checkIn(id, process.env.PATH, 'UserPromptSubmit');
      expect(daemon.sessions.get(id).state).toBe('working');
    });

    it('never gets a message as typed text when its queue fails', async () => {
      const id = await start();
      await restart(id, 'waiting');
      await waitFor(() => daemon.sessions.tracksTurns(id));
      writeFileSync(join(home, 'queue-fails'), '');
      const errors = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      const sent = deliver(id, 'Rename it.');
      await waitFor(() => errors.mock.calls.some(([text]) => String(text).includes('codex queue')));
      errors.mockRestore();
      rmSync(join(home, 'queue-fails'));
      expect(output(id)).not.toContain('Rename it.');
      await checkIn(id, process.env.PATH);
      expect(await sent).toBe(true);
      expect(queued()).toContain('--message=Rename it.');
      expect(output(id)).not.toContain('Rename it.');
    });

    it('stays out of reach when no earlier hook gave its PATH', async () => {
      const id = await start({ searchPath: '' });
      await restart(id, 'waiting');
      await waitFor(() => daemon.sessions.agentRunning(id));
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(daemon.sessions.tracksTurns(id)).toBe(false);
    });
  });

  describe('agent instructions', () => {
    let claude: string;
    const instructionsFile = (sessionId: string) =>
      join(paths.stateDir, 'agent-instructions', `${sessionId}.md`);
    const argsOf = async (sessionId: string) => {
      const [terminal] = await client.request('terminals.list', { sessionId });
      return waitForAgentArgs(() => daemon.host.buffer(terminal!.id));
    };
    /** The instructions of the session without the rule about messages, and that rule. */
    const instructionsOf = (sessionId: string) => {
      const text = readFileSync(instructionsFile(sessionId), 'utf8').trimEnd();
      const code = text.match(/Sent through sessionhub, code (\w+)\./)?.[1];
      const rule = messageRule(code!);
      expect(text).toContain(rule);
      return text.replace(rule, '').trim();
    };
    const setReviews = async (patch: Partial<Config['reviews']>) => {
      const config = await client.request('config.get', {});
      await client.request('config.set', {
        config: { ...config, reviews: { ...config.reviews, ...patch } },
      });
    };

    beforeEach(async () => {
      // A program named claude that is the fake agent, so that the Claude side is used.
      claude = slashed(join(home, 'bin', 'claude'));
      mkdirSync(join(home, 'bin'));
      writeFileSync(claude, `#!/bin/sh\nexec ${fakeAgentCommand} "$@"\n`, {
        mode: 0o755,
      });
      await setConfig({
        agents: {
          claude: { command: claude, resume: `${claude} --resume {id}`, prompt: '-- {prompt}' },
          fake: { command: fakeAgentCommand, resume: null },
        },
        agentInstructions: 'Report to the hub.',
      });
    });

    it('hands Claude a file with the general text, and leaves the auto-fix rule out while auto-fix is off', async () => {
      await setReviews({ autoFix: false, autoFixRule: 'No review loops.', ciResults: false });
      const session = await client.request('sessions.create', { cwd: repo, agent: 'claude' });
      const file = instructionsFile(session.id);
      expect(await argsOf(session.id)).toEqual(['--append-system-prompt-file', file]);
      expect(instructionsOf(session.id)).toBe('Report to the hub.');
      if (!windowsLacks('file modes')) expect(statSync(file).mode & 0o777).toBe(0o600);
    });

    it('puts the file before the prompt arguments', async () => {
      const session = await client.request('sessions.create', {
        cwd: repo,
        agent: 'claude',
        prompt: 'Say hello.',
      });
      expect(await argsOf(session.id)).toEqual([
        '--append-system-prompt-file',
        instructionsFile(session.id),
        '--',
        'Say hello.',
      ]);
    });

    it('writes the settings of the moment again when the session reopens, with the rule while auto-fix is on', async () => {
      const session = await client.request('sessions.create', { cwd: repo, agent: 'claude' });
      await argsOf(session.id);
      await client.request('sessions.stop', { sessionId: session.id });
      await setConfig({
        hosts: { github: { enabled: true, liveIntervalMinutes: 2, idleIntervalMinutes: 15 } },
      });
      await setReviews({ autoFix: true, autoFixRule: 'No review loops.', ciRule: 'Wait for CI.' });
      daemon.store.updateSession(session.id, { agentSessionId: 'abc' });
      await client.request('sessions.reopen', { sessionId: session.id });
      const file = instructionsFile(session.id);
      expect(await argsOf(session.id)).toEqual([
        '--resume',
        'abc',
        '--append-system-prompt-file',
        file,
      ]);
      expect(instructionsOf(session.id)).toBe(
        'Report to the hub.\n\nNo review loops.\n\nWait for CI.',
      );
    });

    it('leaves out the CI rule while sessionhub does not read GitHub', async () => {
      await setReviews({ autoFix: false, ciResults: true, ciRule: 'Wait for CI.' });
      const session = await client.request('sessions.create', { cwd: repo, agent: 'claude' });
      await argsOf(session.id);
      expect(readFileSync(instructionsFile(session.id), 'utf8')).not.toContain('Wait for CI.');
    });

    it('tells Claude only how sessionhub sends messages when the instructions are empty', async () => {
      await setConfig({ agentInstructions: '  ' });
      await setReviews({ autoFix: false, ciResults: false });
      const session = await client.request('sessions.create', { cwd: repo, agent: 'claude' });
      await argsOf(session.id);
      expect(instructionsOf(session.id)).toBe('');
    });

    it('adds nothing for an agent that takes no instructions', async () => {
      const session = await client.request('sessions.create', { cwd: repo, agent: 'fake' });
      expect(await argsOf(session.id)).toEqual([]);
      expect(existsSync(instructionsFile(session.id))).toBe(false);
    });

    it('ends the instructions of a project session with the project rule, and only there', async () => {
      const { id: projectId } = await client.request('projects.create', { name: 'Export' });
      const inProject = await client.request('sessions.create', {
        cwd: repo,
        agent: 'claude',
        projectId,
      });
      const outside = await client.request('sessions.create', { cwd: repo, agent: 'claude' });
      await argsOf(inProject.id);
      await argsOf(outside.id);
      const text = readFileSync(instructionsFile(inProject.id), 'utf8');
      expect(text).toContain('Report to the hub.\n\n');
      expect(text.endsWith(`\n\n${PROJECT_LAUNCH_RULE}\n`)).toBe(true);
      expect(PROJECT_LAUNCH_RULE.endsWith(PROJECT_RULE)).toBe(true);
      expect(readFileSync(instructionsFile(outside.id), 'utf8')).not.toContain(PROJECT_RULE);
    });

    it('gives a project session the project rule when its other instructions are empty', async () => {
      await setConfig({ agentInstructions: '  ' });
      await setReviews({ autoFix: false, ciResults: false });
      const { id: projectId } = await client.request('projects.create', { name: 'Export' });
      const session = await client.request('sessions.create', {
        cwd: repo,
        agent: 'claude',
        projectId,
      });
      await argsOf(session.id);
      expect(instructionsOf(session.id)).toBe(PROJECT_LAUNCH_RULE);
    });

    it('deletes the file when the session is archived', async () => {
      const session = await client.request('sessions.create', { cwd: repo, agent: 'claude' });
      await argsOf(session.id);
      expect(existsSync(instructionsFile(session.id))).toBe(true);
      await client.request('sessions.archive', {
        sessionId: session.id,
        running: 'archive',
      });
      expect(existsSync(instructionsFile(session.id))).toBe(false);
    });
  });

  it('puts the prompt after the arguments of the agent prompt template', async () => {
    await setConfig({
      agents: {
        fake: { command: fakeAgentCommand, resume: null, prompt: '-- {prompt}' },
      },
    });
    const session = await client.request('sessions.create', { cwd: repo, prompt: '--version' });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitForAgentArgs(() => daemon.host.buffer(terminal!.id));
    expect(daemon.host.buffer(terminal!.id)).toContain(
      `args: ${JSON.stringify(['--', '--version'])}`,
    );
    // A parser such as commander runs a subcommand that comes after `--`.
    await expect(
      client.request('sessions.create', { cwd: repo, prompt: 'logout' }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('refuses an option as the prompt when `--` is not right before it in the template', async () => {
    for (const prompt of ['-- --model x {prompt}', '{prompt} --', '-- "x" {prompt}']) {
      await setConfig({ agents: { fake: { command: 'agent', resume: null, prompt } } });
      await expect(
        client.request('sessions.create', { cwd: repo, prompt: '--version' }),
      ).rejects.toMatchObject({ code: 'invalid' });
    }
    await setConfig({
      agents: { fake: { command: 'agent', resume: null, prompt: "-- '{prompt}'" } },
    });
    await expect(
      client.request('sessions.create', { cwd: repo, prompt: '--version' }),
    ).resolves.toHaveProperty('id');
  });
});
