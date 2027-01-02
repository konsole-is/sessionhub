import { spawn as spawnProcess, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  renameSync,
} from 'node:fs';
import { delimiter, join } from 'node:path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  DEFAULT_AGENTS,
  PROJECT_RULE,
  type Config,
  type Notifications,
} from '@sessionhub/protocol';
import { windowsProcessEnvironment } from '@sessionhub/protocol/windows';
import * as geminiExit from '../src/agents/gemini-exit.ts';
import { messageRule } from '../src/agents/message-label.ts';
import { git } from '../src/git/git.ts';
import * as gitCommands from '../src/git/git.ts';
import { HostRegistry } from '../src/hosts/registry.ts';
import { PROJECT_LAUNCH_RULE } from '../src/agents/project-skill.ts';
import { readProcesses } from '../src/pty/background-commands.ts';
import { TerminalHost } from '../src/pty/terminal-host.ts';
import * as folderUse from '../src/worktrees/folders-in-use.ts';
import { slashed, windowsLacks } from '../../../test/platform.ts';
import { manyGitCommands } from '../../../test/timeouts.ts';
import { writeProgram } from './fake-program.ts';
import { FakeCodeHost, prRead } from './fake-code-host.ts';
import { fakeAgent, fakeAgentCommand, fakeCodex, oneLine, sessionRecord } from './helpers.ts';
import { fakeClaude, waitFor, waitForAgentArgs, waitForAgentOutput } from './review-daemon.ts';
import {
  agentChain,
  client,
  daemon,
  daemonEnv,
  home,
  hookEvent,
  linkedWorktree,
  paths,
  replacePaths,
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
    await waitForAgentOutput(output, 'fake agent ready');

    await client.request('terminals.write', { terminalId: terminal!.id, data: 'hello\r' });
    await waitForAgentOutput(output, 'got: hello');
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

    describe('Gemini in Antigravity', () => {
      const launchArgs = async (sessionId: string) => {
        const [terminal] = await client.request('terminals.list', { sessionId });
        const args = await waitForAgentArgs(() => daemon.host.buffer(terminal!.id));
        const settings = args.indexOf('--settings');
        if (settings !== -1) args.splice(settings, 2);
        return args;
      };
      const useGemini = async (defaultModel?: string, shell = '/bin/sh') => {
        writeProgram(
          home,
          'agy',
          `
          case "$*" in
            --version) echo 1.6.3 ;;
            "server status")
              if test -f "$HOME/hold" && { test ! -f "$HOME/late" || test -f "$HOME/conversation.command"; }; then
                touch "$HOME/checking"
                while test -f "$HOME/hold"; do sleep 0.02; done
              fi
              if test -f "$HOME/status"; then cat "$HOME/status"; else echo 'Status: inactive'; fi ;;
            "server restart"|"server restart --force")
              echo "$*" >> "$HOME/restarts"
              if test -f "$HOME/restart-fail"; then echo 'could not stop' >&2; exit 1; fi
              if test "$*" = 'server restart' && test -f "$HOME/late-turn"; then
                cp "$HOME/late-turn" "$HOME/status"; echo 'turns are active' >&2; exit 1
              fi
              printf 'Status: running\\nMode: local\\nVersion: 1.6.3\\nAuth: ok\\n' > "$HOME/status" ;;
            "server start")
              test -z "$SESSIONHUB_SESSION$SESSIONHUB_PROCESS_OWNER$SESSIONHUB_MCP_TOKEN" || exit 1
              echo start >> "$HOME/starts"
              printf 'Status: running\\nMode: local\\nVersion: 1.6.3\\nAuth: ok\\n' > "$HOME/status"
              if test -f "$HOME/race"; then exit 1; fi ;;
            models) printf 'gemini-pro\\tPro\\n' ;;
            "--server --conversation original --settings "*|"--server --conversation second --settings "*)
              if test -n "$SESSIONHUB_SESSION"; then exec ${fakeAgentCommand} "$@"; fi
              test "$#" = 5 && test -f "$HOME/conversation" || exit 1
              exec node -e '
                const fs = require("node:fs");
                const file = process.env.HOME + "/conversation" + (process.argv[2] === "second" ? ".second" : "");
                fs.appendFileSync(file + ".folders", fs.realpathSync(".") + "\\n");
                const trusted = file + ".trusted";
                let input = fs.readFileSync(file);
                if (fs.existsSync(trusted) && fs.realpathSync(fs.readFileSync(trusted, "utf8")) !== fs.realpathSync("."))
                  input = JSON.stringify({ ...JSON.parse(input), agent_state: "initializing" });
                if (fs.existsSync(file + ".next")) fs.renameSync(file + ".next", file);
                process.stdin.setRawMode?.(true);
                process.stdin.on("data", () => fs.writeFileSync(file + ".input", ""));
                console.log("esc to cancel");
                const { command } = JSON.parse(process.argv[1]).statusLine;
                const send = input => require("node:child_process").execSync(command, { input });
                send(JSON.stringify({ conversation_id: "", session_id: "", agent_state: "authenticating" }));
                send(JSON.stringify({ conversation_id: "", agent_state: "initializing" }));
                const count = fs.existsSync(file + ".count") ? Number(fs.readFileSync(file + ".count")) : 2;
                if (count > 0) send(input);
                fs.writeFileSync(file + ".command", command);
                if (count > 1) send(input);
              ' "$5" "$3" ;;
            *--server*)
              if test -f "$HOME/attach-fail"; then echo 'connection refused' >&2; exit 1; fi
              exec ${fakeAgentCommand} "$@" ;;
            *) echo "$*" >> "$HOME/unexpected"; exit 1 ;;
          esac
        `,
        );
        await restartDaemon(undefined, {
          hosts: new HostRegistry([new FakeCodeHost()]),
          env: {
            ...daemonEnv(),
            SHELL: shell,
            PATH: home + delimiter + process.env.PATH,
            SESSIONHUB_SESSION: 'other',
            SESSIONHUB_MCP_TOKEN: 'other',
            SESSIONHUB_PROCESS_OWNER: 'other',
          },
        });
        await setConfig({
          agents: { gemini: { ...DEFAULT_AGENTS.gemini!, defaultModel } },
          defaultAgent: 'gemini',
        });
      };

      it('shares one local start and passes each prompt and requested model as a single argument', async () => {
        await useGemini('gemini-fast');
        const prompt = "Check '$HOME'\nand $(echo hello).";
        const [first, second] = await Promise.all([
          daemon.sessions.create({ cwd: repo, prompt, model: 'gemini-pro' }),
          daemon.sessions.create({ cwd: repo }),
        ]);
        expect(await launchArgs(first.id)).toEqual([
          '--server',
          '--model',
          'gemini-pro',
          '--prompt-interactive',
          prompt,
        ]);
        expect(await launchArgs(second.id)).toEqual(['--server', '--model', 'gemini-fast']);
        expect(readFileSync(join(home, 'starts'), 'utf8').trim()).toBe('start');
        expect(await client.request('agents.models', { agent: 'gemini' })).toEqual([
          { value: 'gemini-pro', label: 'Pro' },
        ]);
      });

      const useGeminiWorktree = async () => {
        await useGemini();
        await setConfig({
          worktrees: {
            ...(await client.request('config.get', {})).worktrees,
            startSessionsInWorktree: true,
          },
        });
      };

      const reportIdle = (
        id: string,
        taskCount: number,
        transcriptPath: string | null,
        conversationId = 'original',
      ) =>
        client.request('gemini.status', {
          sessionId: id,
          launchId: daemon.sessions.agentTerminal(id)!.id,
          conversationId,
          agentState: 'idle',
          taskCount,
          toolConfirmationPending: false,
          transcriptPath,
          searchPath: home + delimiter + process.env.PATH,
        });

      const geminiWorktree = async () => {
        await useGeminiWorktree();
        conversation();
        const { id, cwd } = await daemon.sessions.create({ cwd: repo });
        expect(cwd).not.toBe(repo);
        await launchArgs(id);
        const status = (
          taskCount: number,
          transcriptPath: string | null = join(home, 'original.jsonl'),
        ) => reportIdle(id, taskCount, transcriptPath);
        return { id, cwd, status };
      };

      const conversation = (patch = {}, suffix = '') =>
        writeFileSync(
          join(home, 'conversation' + suffix),
          JSON.stringify({
            conversation_id: 'original',
            agent_state: 'idle',
            transcript_path: join(home, 'original.jsonl'),
            ...patch,
          }),
        );

      const archivedWorktree = async () => {
        await useGemini();
        await setConfig({ agents: { ...fakeWithModel(), gemini: DEFAULT_AGENTS.gemini! } });
        const parent = await daemon.sessions.create({ cwd: repo, agent: 'fake' });
        const path = linkedWorktree();
        const { id } = await daemon.sessions.create({
          cwd: path,
          parentId: parent.id,
          agent: 'gemini',
        });
        await launchArgs(id);
        await reportIdle(id, 0, join(home, 'original.jsonl'));
        await daemon.sessions.archive(id, 'archive');
        const pr = daemon.store.addArtifact(parent.id, {
          kind: 'pr',
          title: '#5',
          url: 'https://github.com/acme/widgets/pull/5',
        });
        const headRefOid = (await git(path, ['rev-parse', 'HEAD'])).trim();
        daemon.store.setPullRequest(
          pr.id,
          'Export',
          prRead({
            state: 'MERGED',
            headRefName: 'session/wt',
            headRefOid,
          }).status,
        );
        return {
          id,
          path,
          list: () => client.request('worktrees.list', { sessionId: parent.id }),
          remove: () => client.request('worktrees.remove', { sessionId: parent.id, path }),
        };
      };

      it('lists an archived Gemini worktree as safe only while the original conversation is idle', async () => {
        const { id, list } = await archivedWorktree();
        conversation();
        expect(await list()).toMatchObject([{ state: 'safe' }]);
        expect(daemon.sessions.isGeminiSession(daemon.sessions.get(id))).toBe(true);
        expect(daemon.sessions.geminiStatus(id)).toBeUndefined();
        conversation({ task_count: 1 });
        expect(await list()).toMatchObject([{ state: 'in_use' }]);
      });

      it('keeps an archived Gemini worktree with only one idle report on reconnect', async () => {
        const { list } = await archivedWorktree();
        conversation({ subagents: [{ status: 'completed' }] });
        writeFileSync(join(home, 'conversation.count'), '1');
        expect(await list()).toMatchObject([{ state: 'in_use' }]);
      }, 15_000);

      it('removes a clean archived Gemini worktree after confirming idle again', async () => {
        const { path, remove } = await archivedWorktree();
        conversation();
        await remove();
        expect(existsSync(path)).toBe(false);
      });

      it('keeps an archived Gemini worktree if another client resumes during removal', async () => {
        const { path, remove } = await archivedWorktree();
        conversation();
        conversation({ agent_state: 'working' }, '.next');
        await expect(remove()).rejects.toThrow(/Antigravity/);
        expect(existsSync(join(path, '.git'))).toBe(true);
        expect(existsSync(join(home, 'conversation.input'))).toBe(false);
      });

      const sendConversationStatus = () => {
        const command = readFileSync(join(home, 'conversation.command'), 'utf8');
        return (
          spawnSync(command, {
            shell: true,
            input: readFileSync(join(home, 'conversation')),
          }).status === 0
        );
      };

      const pauseReport = async () => {
        const ready = join(home, 'reading');
        const preload = join(home, 'preload.cjs');
        writeFileSync(preload, `require('node:fs').writeFileSync(${JSON.stringify(ready)}, '')`);
        const command = readFileSync(join(home, 'conversation.command'), 'utf8');
        const child = spawnProcess(command, {
          shell: true,
          env: { ...process.env, NODE_OPTIONS: '--require=' + JSON.stringify(preload) },
        });
        const closed = once(child, 'close');
        onTestFinished(async () => {
          if (!child.stdin.writableEnded) child.stdin.end();
          await closed;
        });
        await waitFor(() => existsSync(ready));
        const sendIdle = () => expect(sendConversationStatus()).toBe(true);
        return { sendIdle, child, closed };
      };

      it.each([
        ['after an earlier idle report', 1, {}, 'safe'],
        ['without an earlier idle report', 0, {}, 'in_use'],
        ['with a late approval', 1, { tool_confirmation_pending: true }, 'in_use'],
        ['with a late subagent', 1, { subagents: [{ status: 'running' }] }, 'in_use'],
      ] as const)(
        'checks overlapping Gemini reports %s before releasing an archived worktree',
        async (_, count, late, state) => {
          const { list } = await archivedWorktree();
          conversation();
          writeFileSync(join(home, 'conversation.count'), String(count));
          const listing = list();
          await waitFor(() => existsSync(join(home, 'conversation.command')));
          const { sendIdle, child, closed } = await pauseReport();
          sendIdle();
          conversation(late);
          child.stdin.end(readFileSync(join(home, 'conversation')));
          await closed;
          expect(await listing).toMatchObject([{ state }]);
        },
        15_000,
      );

      it.each(['alone', 'overlapping another idle report'])(
        'keeps an archived Gemini worktree while a new report is still being written (%s)',
        async (mode) => {
          const scan = vi.spyOn(folderUse, 'processFolders').mockResolvedValue([]);
          onTestFinished(() => {
            scan.mockRestore();
          });
          const { path, remove } = await archivedWorktree();
          conversation();
          scan.mockResolvedValueOnce([]).mockImplementationOnce(async () => {
            const { sendIdle } = await pauseReport();
            if (mode === 'overlapping another idle report') sendIdle();
            return [];
          });
          await expect(remove()).rejects.toThrow(/Antigravity/);
          expect(existsSync(path)).toBe(true);
        },
      );

      it.each([
        ['manual', 'work resumes', { task_count: 1 }],
        ['automatic', 'work resumes', { task_count: 1 }],
        [
          'manual',
          'authentication restarts',
          { conversation_id: '', session_id: '', agent_state: 'authenticating' },
        ],
      ] as const)(
        'keeps an archived Gemini worktree during the %s process scan if %s',
        async (mode, _, update) => {
          const scan = vi.spyOn(folderUse, 'processFolders').mockResolvedValue([]);
          onTestFinished(() => {
            scan.mockRestore();
          });
          const report = async () => {
            conversation(update);
            reported = sendConversationStatus();
            return [];
          };
          let reported = false;
          if (mode === 'manual') {
            const { path, remove } = await archivedWorktree();
            conversation();
            scan.mockResolvedValueOnce([]).mockImplementationOnce(report);
            await expect(remove()).rejects.toThrow(/Antigravity/);
            expect(existsSync(path)).toBe(true);
          } else {
            const { id, cwd, status } = await geminiWorktree();
            await status(0);
            scan.mockImplementationOnce(report);
            await daemon.sessions.archive(id, 'archive');
            expect(existsSync(cwd)).toBe(true);
          }
          expect(reported).toBe(true);
        },
      );

      it.each([
        ['manual', 'approval', { tool_confirmation_pending: true }],
        ['automatic', 'approval', { tool_confirmation_pending: true }],
        ['manual', 'subagent', { subagents: [{ status: 'running' }] }],
        ['automatic', 'subagent', { subagents: [{ status: 'running' }] }],
      ] as const)(
        'keeps the checkout during %s cleanup when a late %s arrives in the final folder check',
        async (mode, _, update) => {
          const held = vi.spyOn(folderUse, 'isHeldOpen').mockReturnValue(false);
          onTestFinished(() => held.mockRestore());
          let reported = false;
          if (mode === 'automatic') held.mockReturnValueOnce(false);
          held.mockImplementationOnce(() => {
            conversation(update);
            reported = sendConversationStatus();
            return false;
          });
          if (mode === 'manual') {
            const { path, remove } = await archivedWorktree();
            conversation();
            await expect(remove()).rejects.toThrow(/Antigravity/);
            expect(existsSync(join(path, '.git'))).toBe(true);
          } else {
            const { id, cwd, status } = await geminiWorktree();
            await status(0);
            await daemon.sessions.archive(id, 'archive');
            expect(existsSync(join(cwd, '.git'))).toBe(true);
          }
          expect(reported).toBe(true);
        },
      );

      it.each([
        ['a fork', { conversation_id: 'fork' }],
        ['a known conversation still authenticating', { agent_state: 'authenticating' }],
        ['a workspace waiting for trust', { agent_state: 'initializing' }],
        ['a conflicting session ID', { session_id: 'other' }],
        ['a different transcript', { transcript_path: '/another.jsonl' }],
        ['a pending approval', { tool_confirmation_pending: true }],
        ['an unknown task count', { task_count: null }],
        ['an unknown approval state', { tool_confirmation_pending: null }],
        ['an unknown state', { agent_state: 'unknown' }],
        ['queued input', { pending_input_count: 1 }],
        ['a running subagent', { subagents: [{ status: 'running' }] }],
      ] as const)('protects an archived Gemini worktree with %s', async (_, patch) => {
        const { list, remove, path } = await archivedWorktree();
        conversation(patch);
        expect(await list()).toMatchObject([{ state: 'in_use' }]);
        await expect(remove()).rejects.toThrow(/Antigravity/);
        expect(existsSync(join(path, '.git'))).toBe(true);
        expect(existsSync(join(home, 'conversation.input'))).toBe(false);
        expect(existsSync(join(home, 'unexpected'))).toBe(false);
      });

      it('keeps an archived Gemini worktree offline even after a safe listing', async () => {
        const { list, remove, path } = await archivedWorktree();
        conversation();
        expect(await list()).toMatchObject([{ state: 'safe' }]);
        rmSync(join(home, 'status'));
        await expect(remove()).rejects.toThrow(/Antigravity/);
        expect(existsSync(path)).toBe(true);
        expect(existsSync(join(home, 'status'))).toBe(false);
      });

      it('keeps an archived Gemini worktree when another client claims the same conversation', async () => {
        const { list, path } = await archivedWorktree();
        conversation();
        const { id } = await daemon.sessions.create({ cwd: repo });
        await launchArgs(id);
        await reportIdle(id, 0, null);
        expect(await list()).toMatchObject([{ state: 'in_use' }]);
        expect(daemon.sessions.get(id).agentSessionId).toBeNull();
        expect(existsSync(path)).toBe(true);
      });

      it.each(['the identity changes', 'another session declares the folder'])(
        'keeps an archived Gemini worktree if %s during the server check',
        async (change) => {
          const { id, path, list } = await archivedWorktree();
          conversation();
          const other = await daemon.sessions.create({ cwd: repo, agent: 'gemini' });
          await launchArgs(other.id);
          writeFileSync(join(home, 'hold'), '');
          const pending = list();
          try {
            await waitFor(() => existsSync(join(home, 'checking')));
            if (change === 'the identity changes')
              daemon.store.updateSession(id, { agentSessionId: 'other' });
            else daemon.store.updateSession(other.id, { workspaces: [path] });
          } finally {
            rmSync(join(home, 'hold'));
          }
          expect(await pending).toMatchObject([{ state: 'in_use' }]);
        },
      );

      it('still protects uncommitted changes in an idle archived Gemini worktree', async () => {
        const { path, list, remove } = await archivedWorktree();
        conversation();
        writeFileSync(join(path, 'draft'), 'keep');
        expect(await list()).toMatchObject([{ state: 'unsaved' }]);
        await expect(remove()).rejects.toThrow(/uncommitted/);
        expect(readFileSync(join(path, 'draft'), 'utf8')).toBe('keep');
      });

      it(
        'keeps a merged Gemini worktree when tasks resume after a bulk scan',
        manyGitCommands,
        async () => {
          const { id, cwd, status } = await geminiWorktree();
          await status(0);
          await git(repo, ['remote', 'add', 'origin', 'https://github.com/acme/widgets.git']);
          const url = 'https://github.com/acme/widgets/pull/5';
          const pr = daemon.store.addArtifact(id, { kind: 'pr', title: 'Export', url });
          const headRefName = (await git(cwd, ['branch', '--show-current'])).trim();
          const headRefOid = (await git(cwd, ['rev-parse', 'HEAD'])).trim();
          daemon.store.setPullRequest(
            pr.id,
            'Export',
            prRead({ state: 'MERGED', headRefName, headRefOid }).status,
          );
          conversation({ agent_state: 'working' });
          await daemon.sessions.archive(id, 'archive');
          expect(existsSync(join(cwd, '.git'))).toBe(true);

          conversation();
          const selection = await client.request('worktrees.checkArchived', { sessionId: id });
          expect(selection).toMatchObject({ eligible: true, pullRequest: url });
          conversation({ task_count: 1 });
          const result = await client.request('worktrees.removeArchived', { selection });
          expect(result).toMatchObject({
            removed: false,
            reason: 'A session or program uses this folder.',
          });
          expect(existsSync(join(cwd, '.git'))).toBe(true);
        },
      );

      it('keeps a Gemini worktree if work resumes between Stop and automatic removal', async () => {
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        conversation({ agent_state: 'working' });
        await daemon.sessions.archive(id, 'archive');
        expect(existsSync(join(cwd, '.git'))).toBe(true);
        expect(existsSync(join(home, 'conversation.input'))).toBe(false);
      });

      it.each([
        'offline',
        'running',
        'archived',
        'idle',
        'verified after archive',
        'parent first',
        'independent session last',
        'non-Gemini sibling last',
        'new process',
        'late process',
      ])(
        'removes a shared Gemini worktree only with fresh confirmation from the child (%s)',
        async (mode) => {
          await useGeminiWorktree();
          await setConfig({ agents: { ...fakeWithModel(), gemini: DEFAULT_AGENTS.gemini! } });
          const parent = await daemon.sessions.create({ cwd: repo, agent: 'fake' });
          expect(parent.cwd).not.toBe(repo);
          const child = await daemon.sessions.create({
            cwd: mode === 'independent session last' ? parent.cwd : '.',
            agent: 'gemini',
            parentId: mode === 'independent session last' ? undefined : parent.id,
          });
          expect(child.cwd).toBe(parent.cwd);
          expect(daemon.store.getSession(child.id)?.createdWorktree).toBeNull();
          await launchArgs(child.id);
          await reportIdle(child.id, 0, null);
          if (
            mode === 'parent first' ||
            mode === 'non-Gemini sibling last' ||
            mode === 'independent session last'
          ) {
            const sibling =
              mode === 'non-Gemini sibling last'
                ? await daemon.sessions.create({ cwd: '.', agent: 'fake', parentId: parent.id })
                : null;
            await daemon.sessions.archive(parent.id, 'keep');
            expect(existsSync(parent.cwd)).toBe(true);
            conversation();
            await daemon.sessions.archive(child.id, 'archive');
            if (sibling) {
              expect(existsSync(parent.cwd)).toBe(true);
              await daemon.sessions.archive(sibling.id, 'archive');
            }
            expect(existsSync(parent.cwd)).toBe(false);
            return;
          }
          if (mode === 'new process' || mode === 'late process') {
            await daemon.sessions.archive(child.id, 'archive');
            conversation();
            if (mode === 'late process') writeFileSync(join(home, 'late'), '');
            writeFileSync(join(home, 'hold'), '');
            const archiving = daemon.sessions.archive(parent.id, 'archive');
            await waitFor(() => existsSync(join(home, 'checking')));
            const shell = spawnProcess(process.execPath, ['-e', 'process.stdin.resume()'], {
              cwd: parent.cwd,
            });
            try {
              await once(shell, 'spawn');
              rmSync(join(home, 'hold'));
              await archiving;
              expect(existsSync(join(parent.cwd, '.git'))).toBe(true);
            } finally {
              shell.kill();
            }
            return;
          }
          if (mode === 'idle' || mode === 'verified after archive') {
            if (mode === 'verified after archive')
              await daemon.sessions.archive(child.id, 'archive');
            conversation();
            await daemon.sessions.archive(parent.id, 'archive');
            expect(existsSync(parent.cwd)).toBe(false);
            return;
          }
          if (mode === 'archived') {
            await daemon.sessions.archive(child.id, 'archive');
            await daemon.sessions.archive(parent.id, 'archive');
          } else {
            await daemon.sessions.stop(child.id);
            if (mode === 'offline') rmSync(join(home, 'status'));
            await expect(daemon.sessions.archive(parent.id, 'archive')).rejects.toThrow(
              /Antigravity/,
            );
            expect(daemon.store.getSession(child.id)?.state).toBe('ended');
          }
          expect(existsSync(join(parent.cwd, '.git'))).toBe(true);
        },
      );

      it.each(['idle', 'another transcript'])(
        'checks a second shared Gemini worktree after removing the original folder (%s)',
        async (mode) => {
          const { id, cwd, status } = await geminiWorktree();
          await status(0);
          await setConfig({ agents: { ...fakeWithModel(), gemini: DEFAULT_AGENTS.gemini! } });
          const other = await daemon.sessions.create({ cwd: repo, agent: 'fake' });
          expect(other.cwd).not.toBe(cwd);
          expect(other.cwd).not.toBe(repo);
          daemon.store.updateSession(id, { workspaces: [other.cwd] });
          await daemon.sessions.archive(other.id, 'archive');
          expect(existsSync(other.cwd)).toBe(true);
          if (mode === 'another transcript')
            conversation({ transcript_path: '/another.jsonl' }, '.next');
          await daemon.sessions.archive(id, 'archive');
          expect(existsSync(cwd)).toBe(false);
          expect(existsSync(other.cwd)).toBe(mode !== 'idle');
        },
      );

      const addNestedCheckout = async (path: string, independent = false) => {
        const nested = join(path, 'ignored', 'nested');
        mkdirSync(join(repo, '.git', 'info'), { recursive: true });
        writeFileSync(join(repo, '.git', 'info', 'exclude'), 'ignored/\n');
        if (independent) await git(repo, ['init', '-q', nested]);
        else await git(repo, ['worktree', 'add', '-q', '-b', 'nested', nested, 'main']);
        writeFileSync(join(nested, 'draft'), 'keep');
      };

      it.each(['before listing', 'on the first scan', 'during removal', 'in another repository'])(
        'protects an ignored nested checkout in an archived Gemini worktree created %s',
        async (when) => {
          const scan = vi.spyOn(folderUse, 'processFolders').mockResolvedValue([]);
          onTestFinished(() => {
            scan.mockRestore();
          });
          const { path, list, remove } = await archivedWorktree();
          conversation();
          if (when === 'before listing') {
            await addNestedCheckout(path);
            expect(await list()).toMatchObject([{ state: 'in_use' }]);
          } else {
            scan.mockResolvedValueOnce([]);
            if (when !== 'on the first scan') scan.mockResolvedValueOnce([]);
            scan.mockImplementationOnce(async () => {
              await addNestedCheckout(path, when === 'in another repository');
              return [];
            });
          }
          await expect(remove()).rejects.toThrow(/checkout/);
          expect(readFileSync(join(path, 'ignored', 'nested', 'draft'), 'utf8')).toBe('keep');
        },
      );

      it.each([
        ['manual', 1],
        ['manual', 2],
        ['automatic', 1],
        ['automatic', 2],
      ] as const)(
        'keeps the archived Gemini worktree if the server goes offline during %s process scan %i',
        async (mode, when) => {
          const scan = vi.spyOn(folderUse, 'processFolders').mockResolvedValue([]);
          onTestFinished(() => {
            scan.mockRestore();
          });
          const offline = async () => {
            rmSync(join(home, 'status'));
            return [];
          };
          if (mode === 'manual') {
            const { path, remove } = await archivedWorktree();
            conversation();
            scan.mockResolvedValueOnce([]);
            if (when === 2) scan.mockResolvedValueOnce([]);
            scan.mockImplementationOnce(offline);
            await expect(remove()).rejects.toThrow(/Antigravity/);
            expect(existsSync(path)).toBe(true);
          } else {
            const { id, cwd, status } = await geminiWorktree();
            await status(0);
            if (when === 2) scan.mockResolvedValueOnce([]);
            scan.mockImplementationOnce(offline);
            await daemon.sessions.archive(id, 'archive');
            expect(existsSync(cwd)).toBe(true);
          }
          expect(existsSync(join(home, 'status'))).toBe(false);
        },
      );

      it.each(['branch', 'nested checkout', 'nested repository'])(
        'keeps an archived Gemini worktree after a change to the %s during the last process scan',
        async (mode) => {
          const scan = vi.spyOn(folderUse, 'processFolders').mockResolvedValue([]);
          onTestFinished(() => {
            scan.mockRestore();
          });
          const { id, cwd, status } = await geminiWorktree();
          await status(0);
          const nested = join(cwd, 'ignored', 'nested');
          scan.mockResolvedValueOnce([]).mockImplementationOnce(async () => {
            if (mode === 'branch') await git(cwd, ['switch', '-c', 'other']);
            else await addNestedCheckout(cwd, mode === 'nested repository');
            return [];
          });
          await daemon.sessions.archive(id, 'archive');
          expect(existsSync(join(cwd, '.git'))).toBe(true);
          if (mode === 'branch')
            expect((await git(cwd, ['branch', '--show-current'])).trim()).toBe('other');
          else expect(readFileSync(join(nested, 'draft'), 'utf8')).toBe('keep');
        },
      );

      it('stops listing an archived Gemini worktree as safe if a commit lands while connecting', async () => {
        const { path, list } = await archivedWorktree();
        conversation();
        writeFileSync(join(home, 'hold'), '');
        const listing = list();
        try {
          await waitFor(() => existsSync(join(home, 'checking')));
          await git(path, ['commit', '--allow-empty', '-m', 'local work']);
        } finally {
          rmSync(join(home, 'hold'));
        }
        expect(await listing).toMatchObject([{ state: 'in_use' }]);
      });

      it.each([
        ['listing', 'offline'],
        ['listing', 'process'],
        ['listing', 'edit'],
        ['manual', 'offline'],
        ['manual', 'process'],
        ['automatic', 'offline'],
        ['automatic', 'process'],
      ])(
        'keeps an archived Gemini worktree if something changes during the %s Git checks (%s)',
        async (mode, change) => {
          let entered: string | undefined;
          const scan = vi
            .spyOn(folderUse, 'processFolders')
            .mockImplementation(async () => (entered ? [entered] : []));
          const tryGit = gitCommands.tryGit;
          let checks = 0;
          const check = vi
            .spyOn(gitCommands, 'tryGit')
            .mockImplementation(async (dir, args, ...rest) => {
              if (
                args[0] === 'worktree' &&
                args[1] === 'list' &&
                ++checks === (mode === 'manual' ? 2 : 1)
              ) {
                if (change === 'offline') rmSync(join(home, 'status'));
                else if (change === 'edit') writeFileSync(join(dir, 'draft'), 'keep');
                else entered = dir;
              }
              return tryGit(dir, args, ...rest);
            });
          onTestFinished(() => {
            scan.mockRestore();
            check.mockRestore();
          });
          if (mode === 'listing') {
            const { list } = await archivedWorktree();
            conversation();
            expect(await list()).toMatchObject([
              { state: change === 'edit' ? 'unsaved' : 'in_use' },
            ]);
          } else if (mode === 'manual') {
            const { path, remove } = await archivedWorktree();
            conversation();
            await expect(remove()).rejects.toThrow(
              change === 'offline' ? /Antigravity/ : /program/,
            );
            expect(existsSync(path)).toBe(true);
          } else {
            const { id, cwd, status } = await geminiWorktree();
            await status(0);
            await daemon.sessions.archive(id, 'archive');
            expect(existsSync(cwd)).toBe(true);
          }
        },
      );

      it('keeps an archived Gemini worktree while an editor reserves its folder', async () => {
        const { path, list, remove } = await archivedWorktree();
        conversation();
        await daemon.sessions.withFolderInUse(path, async () => {
          await expect(remove()).rejects.toThrow(/in use/);
          expect(existsSync(path)).toBe(true);
          expect(await list()).toMatchObject([{ state: 'in_use' }]);
        });
        await remove();
        expect(existsSync(path)).toBe(false);
      });

      it('waits to open an archived Gemini worktree until manual removal finishes', async () => {
        const { path, remove } = await archivedWorktree();
        conversation();
        writeFileSync(join(home, 'hold'), '');
        const removing = remove();
        await waitFor(() => existsSync(join(home, 'checking')));
        const open = vi.fn();
        const opening = expect(daemon.sessions.withFolderInUse(path, open)).rejects.toThrow(
          /not a folder/,
        );
        rmSync(join(home, 'hold'));
        await Promise.all([removing, opening]);
        expect(open).not.toHaveBeenCalled();
      });

      it('keeps an archived Gemini worktree if the final checks outlast the observation', async () => {
        const scan = vi.spyOn(folderUse, 'processFolders').mockResolvedValue([]);
        const now = performance.now.bind(performance);
        const clock = vi.spyOn(performance, 'now');
        onTestFinished(() => {
          clock.mockRestore();
          scan.mockRestore();
        });
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        scan.mockResolvedValueOnce([]).mockImplementationOnce(async () => {
          clock.mockImplementation(() => now() + 10_000);
          return [];
        });
        await daemon.sessions.archive(id, 'archive');
        expect(existsSync(cwd)).toBe(true);
      });

      it('watches the archived Gemini worktree until Git removes the folder', async () => {
        const { path, remove } = await archivedWorktree();
        conversation();
        const kill = TerminalHost.prototype.kill;
        const existsAtDisconnect: boolean[] = [];
        const closing = vi.spyOn(TerminalHost.prototype, 'kill').mockImplementation(function (
          this: TerminalHost,
          id,
        ) {
          if (this !== daemon.host && this.isAlive(id)) existsAtDisconnect.push(existsSync(path));
          kill.call(this, id);
        });
        try {
          await remove();
          expect(existsAtDisconnect.at(-1)).toBe(false);
        } finally {
          closing.mockRestore();
        }
      });

      it('keeps an archived Gemini worktree while an independent session starts there', async () => {
        const { path, list, remove } = await archivedWorktree();
        conversation();
        const caller = await daemon.sessions.create({ cwd: repo, agent: 'fake' });
        const sibling = await daemon.sessions.create({ cwd: path, agent: 'fake' }, 'agent', {
          siblingOf: caller.id,
          beforeLaunch: async () => {
            await expect(remove()).rejects.toThrow(/in use/);
            expect(await list()).toMatchObject([{ state: 'in_use' }]);
          },
        });
        expect(sibling.cwd).toBe(path);
        expect(existsSync(path)).toBe(true);
      });

      it('releases an archived Gemini worktree only when both conversations are idle', async () => {
        const { path, list, remove } = await archivedWorktree();
        const other = await daemon.sessions.create({ cwd: path, agent: 'gemini' });
        await launchArgs(other.id);
        const transcriptPath = join(home, 'second.jsonl');
        await reportIdle(other.id, 0, transcriptPath, 'second');
        await daemon.sessions.archive(other.id, 'archive');
        const second = { conversation_id: 'second', transcript_path: transcriptPath };
        conversation();
        conversation({ ...second, tool_confirmation_pending: true }, '.second');
        expect(await list()).toMatchObject([{ state: 'in_use' }]);
        await expect(remove()).rejects.toThrow(/Antigravity/);
        conversation(second, '.second');
        conversation({ task_count: 1 });
        expect(await list()).toMatchObject([{ state: 'in_use' }]);
        conversation();
        await remove();
        expect(existsSync(path)).toBe(false);
      });

      it('keeps an archived Gemini worktree when an interrupted launch is archived later', async () => {
        const scan = vi.spyOn(folderUse, 'processFolders').mockResolvedValue([]);
        onTestFinished(() => {
          scan.mockRestore();
        });
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        await daemon.sessions.withFolderInUse(cwd, () => daemon.sessions.archive(id, 'archive'));
        expect(daemon.sessions.isWorktreeReserved(cwd)).toBe(false);
        expect(existsSync(cwd)).toBe(true);
        writeFileSync(join(repo, '.git', 'info', 'exclude'), 'ignored\n');
        writeFileSync(join(cwd, 'ignored'), 'keep');
        daemon.store.insertSession(
          sessionRecord({ id: 'interrupted', cwd, state: 'ended', agent: 'fake' }),
        );
        daemon.store.setValue('pendingSiblingLaunch:interrupted', 'cancelled');
        await daemon.sessions.archiveEnded(['interrupted']);
        expect(readFileSync(join(cwd, 'ignored'), 'utf8')).toBe('keep');
      });

      it('keeps a replacement at the same path and branch as an archived Gemini worktree', async () => {
        const scan = vi.spyOn(folderUse, 'processFolders').mockResolvedValue([]);
        onTestFinished(() => {
          scan.mockRestore();
        });
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        const branch = (await git(cwd, ['branch', '--show-current'])).trim();
        scan.mockImplementationOnce(async () => {
          await git(repo, ['worktree', 'remove', cwd]);
          await git(repo, ['worktree', 'add', '-q', cwd, branch]);
          writeFileSync(join(repo, '.git', 'info', 'exclude'), '.env\n');
          writeFileSync(join(cwd, '.env'), 'keep');
          return [];
        });
        await daemon.sessions.archive(id, 'archive');
        expect(readFileSync(join(cwd, '.env'), 'utf8')).toBe('keep');
      });

      describe.each(['listing', 'manual', 'automatic'])('%s cleanup checks', (mode) => {
        it.each(['Antigravity disconnects', 'a process enters', 'the scan fails'])(
          'protects an archived Gemini worktree if %s during the final Git lookup',
          async (change) => {
            let changed = false;
            let path: string;
            const scan = vi.spyOn(folderUse, 'processFolders').mockImplementation(async () => {
              if (!changed) return [];
              if (change === 'the scan fails') throw new Error('process scan failed');
              return change === 'a process enters' ? [path] : [];
            });
            let lookups = 0;
            const afterLookup = (args: string[]) => {
              if (args[0] !== 'worktree' || args[1] !== 'list') return;
              if (!existsSync(join(home, 'conversation.command'))) return;
              if (++lookups !== (mode === 'listing' ? 1 : 2)) return;
              changed = true;
              if (change === 'Antigravity disconnects') rmSync(join(home, 'status'));
            };
            const { git, tryGit } = gitCommands;
            const lookup =
              mode === 'automatic'
                ? vi.spyOn(gitCommands, 'tryGit').mockImplementation(async (...args) => {
                    const result = await tryGit(...args);
                    afterLookup(args[1]);
                    return result;
                  })
                : vi.spyOn(gitCommands, 'git').mockImplementation(async (...args) => {
                    const result = await git(...args);
                    afterLookup(args[1]);
                    return result;
                  });
            onTestFinished(() => {
              scan.mockRestore();
              lookup.mockRestore();
            });
            if (mode === 'automatic') {
              const tree = await geminiWorktree();
              path = tree.cwd;
              await tree.status(0);
              await daemon.sessions.archive(tree.id, 'archive');
            } else {
              const tree = await archivedWorktree();
              path = tree.path;
              conversation();
              if (mode === 'listing')
                expect(await tree.list()).toMatchObject([{ state: 'in_use' }]);
              else
                await expect(tree.remove()).rejects.toThrow(
                  change === 'Antigravity disconnects' ? /Antigravity/ : /process|program/,
                );
            }
            expect(changed).toBe(true);
            expect(existsSync(join(path, '.git'))).toBe(true);
          },
        );

        it.each(['linked checkout', 'independent repository'])(
          'protects an archived Gemini worktree when an ignored %s appears during the final process scan',
          async (nested) => {
            let path: string | undefined;
            let scans = 0;
            const lastScan = mode === 'manual' ? 4 : 3;
            const scan = vi.spyOn(folderUse, 'processFolders').mockImplementation(async () => {
              if (path && ++scans === lastScan)
                await addNestedCheckout(path, nested === 'independent repository');
              return [];
            });
            onTestFinished(() => {
              scan.mockRestore();
            });
            const prepare = (folder: string) => {
              mkdirSync(join(folder, 'ignored', 'nested'), { recursive: true });
              mkdirSync(join(repo, '.git', 'info'), { recursive: true });
              writeFileSync(join(repo, '.git', 'info', 'exclude'), 'ignored/\n');
              path = folder;
            };
            if (mode === 'automatic') {
              const tree = await geminiWorktree();
              await tree.status(0);
              prepare(tree.cwd);
              await daemon.sessions.archive(tree.id, 'archive');
            } else {
              const tree = await archivedWorktree();
              conversation();
              prepare(tree.path);
              if (mode === 'listing')
                expect(await tree.list()).toMatchObject([{ state: 'in_use' }]);
              else await expect(tree.remove()).rejects.toThrow(/checkout/);
            }
            expect(scans).toBe(lastScan);
            expect(readFileSync(join(path!, 'ignored', 'nested', 'draft'), 'utf8')).toBe('keep');
          },
        );
      });

      it.each(['missing', 'replaced by a file'])(
        'keeps an archived Gemini worktree off the safe list when its directory is %s during the final scan',
        async (change) => {
          const scan = vi.spyOn(folderUse, 'processFolders').mockResolvedValue([]);
          onTestFinished(() => {
            scan.mockRestore();
          });
          const { path, list } = await archivedWorktree();
          conversation();
          const moved = join(home, 'moved');
          scan
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([])
            .mockImplementationOnce(async () => {
              await git(repo, ['worktree', 'move', path, moved]);
              if (change === 'replaced by a file') writeFileSync(path, 'keep');
              return [];
            });
          expect(await list()).toMatchObject([{ state: 'in_use' }]);
          expect(existsSync(join(moved, '.git'))).toBe(true);
        },
      );

      it('clears a stopped Gemini session when only its own folder is trusted', async () => {
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        await daemon.sessions.stop(id);
        writeFileSync(join(home, 'conversation.trusted'), cwd);
        expect(await client.request('sessions.archiveEnded', { sessionIds: [id] })).toBe(1);
        expect(daemon.sessions.get(id).state).toBe('archived');
        expect(existsSync(join(cwd, '.git'))).toBe(true);
        expect(existsSync(join(home, 'conversation.input'))).toBe(false);
      });

      it('archives an idle Gemini session after Stop and a daemon restart', async () => {
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        await daemon.sessions.stop(id);
        await useGemini();
        await daemon.sessions.archive(id, 'archive');
        expect(daemon.sessions.get(id).state).toBe('archived');
        expect(existsSync(cwd)).toBe(false);
      });

      it.each(['terminal shutdown', 'the final identity check'])(
        'keeps a stopped Gemini session if work resumes during %s',
        async (when) => {
          const { id, cwd, status } = await geminiWorktree();
          await status(0);
          await daemon.sessions.stop(id);
          let reported = false;
          const resume = () => {
            conversation({ task_count: 1 });
            reported = sendConversationStatus();
          };
          const wait = daemon.host.waitForExit.bind(daemon.host);
          vi.spyOn(daemon.host, 'waitForExit').mockImplementationOnce(async (terminal, timeout) => {
            await wait(terminal, timeout);
            if (when === 'terminal shutdown') return resume();
            const check = daemon.sessions.gemini.hasClaim.bind(daemon.sessions.gemini);
            vi.spyOn(daemon.sessions.gemini, 'hasClaim').mockImplementationOnce(
              (conversationId) => {
                resume();
                return check(conversationId);
              },
            );
          });
          await expect(daemon.sessions.archiveEnded([id])).rejects.toThrow(/Antigravity/);
          expect(reported).toBe(true);
          expect(daemon.sessions.get(id).state).toBe('ended');
          expect(existsSync(join(cwd, '.git'))).toBe(true);
        },
      );

      it('refuses to start the archive client in an untrusted review checkout', async () => {
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        await daemon.sessions.stop(id);
        daemon.store.setValue('untrustedWorktree:' + cwd, 'review');
        await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
        expect(daemon.sessions.get(id).state).toBe('ended');
        expect(existsSync(join(home, 'conversation.command'))).toBe(false);
      });

      it('keeps an open shell when Clear finds a busy Antigravity conversation', async () => {
        const { id, status } = await geminiWorktree();
        await status(0);
        await daemon.sessions.stop(id);
        const shell = await daemon.sessions.openShell(id);
        conversation({ task_count: 1 });
        await expect(daemon.sessions.archiveEnded([id])).rejects.toThrow(/Antigravity/);
        expect(daemon.sessions.get(id).state).toBe('ended');
        expect(daemon.host.isAlive(shell.id)).toBe(true);
      });

      it.each(['Clear', 'Archive'])(
        'keeps the shell open if Antigravity disconnects between idle reports during %s',
        async (action) => {
          const { id, cwd, status } = await geminiWorktree();
          await status(0);
          await daemon.sessions.stop(id);
          const shell = await daemon.sessions.openShell(id);
          writeFileSync(join(home, 'conversation.count'), '1');
          const archive =
            action === 'Clear'
              ? daemon.sessions.archiveEnded([id])
              : daemon.sessions.archive(id, 'archive');
          await waitFor(() => existsSync(join(home, 'conversation.command')));
          rmSync(join(home, 'status'));
          expect(sendConversationStatus()).toBe(true);
          await expect(archive).rejects.toThrow(/Antigravity/);
          expect(daemon.sessions.get(id).state).toBe('ended');
          expect(daemon.host.isAlive(shell.id)).toBe(true);
          expect(existsSync(join(cwd, '.git'))).toBe(true);
        },
      );

      it('keeps the worktree without starting cleanup in an untrusted main checkout', async () => {
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        await daemon.sessions.stop(id);
        const main = daemon.sessions.get(id).createdWorktree!.mainCheckout!;
        daemon.store.setValue('untrustedWorktree:' + main, 'review');
        await daemon.sessions.archive(id, 'archive');
        expect(daemon.sessions.get(id).state).toBe('archived');
        expect(readFileSync(join(home, 'conversation.folders'), 'utf8')).toBe(cwd + '\n');
        expect(existsSync(join(cwd, '.git'))).toBe(true);
      });

      it.each(['alone', 'overlapping Clear'])(
        'blocks new shells while Archive checks an ended Gemini child (%s)',
        async (mode) => {
          await useGeminiWorktree();
          await setConfig({ agents: { ...fakeWithModel(), gemini: DEFAULT_AGENTS.gemini! } });
          const parent = await daemon.sessions.create({ cwd: repo, agent: 'fake' });
          const child = await daemon.sessions.create({
            cwd: '.',
            parentId: parent.id,
            agent: 'gemini',
          });
          await launchArgs(child.id);
          await reportIdle(child.id, 0, null);
          await daemon.sessions.stop(child.id);
          conversation();
          writeFileSync(join(home, 'hold'), '');
          let clear;
          if (mode === 'overlapping Clear') {
            vi.spyOn(daemon.sessions.gemini, 'hasClaim').mockReturnValueOnce(true);
            clear = daemon.sessions.archiveEnded([child.id]);
          }
          const opening = daemon.sessions.openShell(child.id);
          const archive = daemon.sessions.archive(parent.id, 'keep');
          try {
            await expect(opening).rejects.toThrow(/archived/);
            if (clear) await expect(clear).rejects.toThrow(/Antigravity/);
            await waitFor(() => existsSync(join(home, 'checking')));
            await expect(daemon.sessions.openShell(child.id)).rejects.toThrow(/archived/);
          } finally {
            rmSync(join(home, 'hold'));
            await archive;
          }
          expect(daemon.sessions.get(child.id).state).toBe('archived');
        },
      );

      it('keeps the Gemini worktree after Stop when a running server cannot confirm the conversation is idle', async () => {
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        await daemon.sessions.stop(id);
        rmSync(join(home, 'conversation'));
        await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
        expect(daemon.store.getSession(id)?.state).toBe('ended');
        expect(existsSync(join(cwd, '.git'))).toBe(true);
      });

      it.each([
        ['a running subagent', { subagents: [{ status: 'running' }] }],
        ['a different transcript', { transcript_path: '/another.jsonl' }],
        ['a different conversation', { conversation_id: 'fork' }],
      ] as const)('leaves a stopped Gemini session ended when it finds %s', async (_, patch) => {
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        await daemon.sessions.stop(id);
        conversation(patch);
        await expect(daemon.sessions.archiveEnded([id])).rejects.toThrow(/Antigravity/);
        expect(daemon.sessions.get(id).state).toBe('ended');
        expect(existsSync(join(cwd, '.git'))).toBe(true);
        expect(existsSync(join(home, 'conversation.input'))).toBe(false);
      });

      it('keeps the Gemini worktree if the server disappears between Stop and Archive', async () => {
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        await daemon.sessions.stop(id);
        rmSync(join(home, 'status'));
        await expect(daemon.sessions.archiveEnded([id])).rejects.toThrow(/Antigravity/);
        expect(daemon.store.getSession(id)?.state).toBe('ended');
        expect(existsSync(join(cwd, '.git'))).toBe(true);
        await daemon.sessions.reopen(id);
        expect(await launchArgs(id)).toEqual(['--server', '--conversation', 'original']);
        await status(0);
        await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
        expect(existsSync(join(cwd, '.git'))).toBe(true);
        await status(0);
        await daemon.sessions.archive(id, 'archive');
        expect(existsSync(cwd)).toBe(false);
      });

      it.each(['Enter', 'kitty Enter', 'saved prompt'])(
        'keeps the Gemini worktree through idle reports while visible input is pending (%s)',
        async (key) => {
          const { id, cwd, status } = await geminiWorktree();
          await status(0);
          const terminalId = daemon.sessions.agentTerminal(id)!.id;
          const write = (data: string) => client.request('terminals.write', { terminalId, data });
          if (key === 'saved prompt') {
            expect(
              await client.request('sessions.sendPrompt', {
                sessionId: id,
                text: 'Run the tests',
                submit: true,
              }),
            ).toBe(true);
          } else if (key === 'Enter') {
            await write('Run the tests\r');
          } else {
            await write('Run the tests');
            const pending = Promise.withResolvers<void>();
            const refresh = vi
              .spyOn(daemon.sessions, 'refreshAgents')
              .mockReturnValueOnce(pending.promise);
            const old = status(0);
            try {
              await waitFor(() => refresh.mock.calls.length > 0);
              await write('\x1b[13u');
            } finally {
              refresh.mockRestore();
              pending.resolve();
              await old;
            }
          }
          await expect(daemon.sessions.stop(id)).rejects.toThrow(/Antigravity/);
          await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
          expect(existsSync(join(cwd, '.git'))).toBe(true);
          await status(0);
          await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
          expect(daemon.host.isAlive(terminalId)).toBe(true);
          expect(existsSync(join(cwd, '.git'))).toBe(true);
          await status(1);
          await status(0);
          await daemon.sessions.archive(id, 'archive');
          expect(existsSync(cwd)).toBe(false);
        },
      );

      it('can archive a Gemini worktree with an unsubmitted multiline draft', async () => {
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        await client.request('terminals.write', {
          terminalId: daemon.sessions.agentTerminal(id)!.id,
          data: '\x1b[200~one\rtwo\x1b[201~',
        });
        await daemon.sessions.archive(id, 'archive');
        expect(existsSync(cwd)).toBe(false);
      });

      it('protects the Gemini worktree while a new task report is pending', async () => {
        const { id, cwd, status } = await geminiWorktree();
        await status(0);
        const pending = Promise.withResolvers<void>();
        const refresh = vi
          .spyOn(daemon.sessions, 'refreshAgents')
          .mockReturnValueOnce(pending.promise);
        const active = status(1);
        try {
          await waitFor(() => refresh.mock.calls.length > 0);
          await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
          expect(existsSync(join(cwd, '.git'))).toBe(true);
        } finally {
          refresh.mockRestore();
          pending.resolve();
          await active;
        }
        await expect(daemon.sessions.stop(id)).rejects.toThrow(/Antigravity/);
        await status(0);
        await daemon.sessions.archive(id, 'archive');
        expect(existsSync(cwd)).toBe(false);
      });

      it('keeps the Gemini worktree until its last task stops', async () => {
        const { id, cwd, status } = await geminiWorktree();
        await status(1);
        await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
        expect(existsSync(join(cwd, '.git'))).toBe(true);
        await status(0);
        await daemon.sessions.archive(id, 'archive');
        expect(existsSync(cwd)).toBe(false);
      });

      it.each([true, false])(
        'protects a legacy Gemini worktree after an upgrade with transcript = %s',
        async (withTranscript) => {
          const { id, cwd, status } = await geminiWorktree();
          await status(1, withTranscript ? join(home, 'original.jsonl') : null);
          daemon.store.setValue('gemini-conversation:' + id, null);
          daemon.store.updateSession(id, { state: 'ended', endedAt: Date.now() });
          await restartDaemon();
          expect(daemon.store.getSession(id)?.agentSessionId).toBe('original');
          await expect(daemon.sessions.archiveEnded([id])).rejects.toThrow(/Antigravity/);
          expect(daemon.store.getSession(id)?.state).toBe('ended');
          expect(existsSync(join(cwd, '.git'))).toBe(true);
        },
      );

      it('protects the Gemini worktree when the client exits before reporting a prompt', async () => {
        await useGeminiWorktree();
        writeFileSync(join(home, 'attach-fail'), '');
        const { id, cwd } = await daemon.sessions.create({
          cwd: repo,
          prompt: 'Inspect the checkout.',
        });
        await waitFor(() => !!daemon.sessions.terminals(id)[0]?.geminiFailed);
        const shell = daemon.sessions.agentTerminal(id)!.id;
        rmSync(join(home, 'attach-fail'));
        await expect(daemon.sessions.reopen(id)).rejects.toThrow(/conversation ID/);
        expect(daemon.sessions.agentTerminal(id)?.id).toBe(shell);
        expect(daemon.host.isAlive(shell)).toBe(true);
        await expect(daemon.sessions.stop(id)).rejects.toThrow(/Antigravity/);
        await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
        expect(existsSync(join(cwd, '.git'))).toBe(true);
        await restartDaemon();
        expect(daemon.sessions.list().find((session) => session.id === id)).toMatchObject({
          geminiUnconfirmed: true,
        });
        await setConfig({ agents: { ...fakeWithModel(), gemini: DEFAULT_AGENTS.gemini! } });
        const other = await daemon.sessions.create({ cwd: repo, agent: 'fake' });
        await launchArgs(other.id);
        daemon.store.updateSession(other.id, { needsReopen: true });
        expect((await daemon.sessions.restartStatus()).needsReopen.map((s) => s.id)).toEqual([
          other.id,
        ]);
        expect(await daemon.sessions.reopenAll()).toBe(1);
        expect(daemon.sessions.get(other.id).needsReopen).toBe(false);
        await expect(daemon.sessions.reopen(id)).rejects.toThrow(/conversation ID/);
        await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
        expect(existsSync(join(cwd, '.git'))).toBe(true);
      });

      it('reuses the local server and restores the saved conversation after a server restart', async () => {
        await useGemini();
        writeFileSync(
          join(home, 'status'),
          'Status: running\nMode: local\nVersion: 1.6.3\nAuth: ok\n',
        );
        const { id } = await daemon.sessions.create({ cwd: repo, model: 'gemini-pro' });
        expect(await launchArgs(id)).toEqual(['--server', '--model', 'gemini-pro']);
        expect(existsSync(join(home, 'starts'))).toBe(false);
        await client.request('gemini.status', {
          sessionId: id,
          launchId: daemon.sessions.agentTerminal(id)!.id,
          conversationId: 'original',
          agentState: 'idle',
          taskCount: 0,
          toolConfirmationPending: false,
          transcriptPath: null,
          searchPath: home + delimiter + process.env.PATH,
        });
        await daemon.sessions.stop(id);
        rmSync(join(home, 'status'));
        writeFileSync(join(home, 'race'), '');
        await daemon.sessions.reopen(id);
        expect(await launchArgs(id)).toEqual([
          '--server',
          '--conversation',
          'original',
          '--model',
          'gemini-pro',
        ]);
        expect(existsSync(join(home, 'starts'))).toBe(true);
        expect(existsSync(join(home, 'unexpected'))).toBe(false);
      });

      for (const name of ['csh', 'bsd-csh', 'tcsh']) {
        const shell = process.env.PATH?.split(delimiter)
          .map((dir) => join(dir, name))
          .find(existsSync);
        it.skipIf(process.platform === 'win32' || !shell)(
          `launches Gemini and reports a failed attachment with ! in the ${name} runtime path`,
          async () => {
            replacePaths({ ...paths, runtimeDir: join(home, 'shell !runtime') });
            await useGemini(undefined, shell);
            writeFileSync(join(home, 'attach-fail'), '');
            const { id } = await daemon.sessions.create({ cwd: repo });
            const [agent] = daemon.sessions.terminals(id);
            await waitFor(() => daemon.host.buffer(agent!.id).includes('connection refused'));
            await waitFor(() => !!daemon.sessions.terminals(id)[0]?.geminiFailed);
            expect(daemon.host.isAlive(agent!.id)).toBe(true);
          },
        );
      }

      const zsh = process.env.PATH?.split(delimiter)
        .map((dir) => join(dir, 'zsh'))
        .find(existsSync);
      const bashCommands = [
        "env sh -c 'exec agy --server'",
        'outer() { { inner() { agy --server; }; }; inner; }; outer',
        'builtin command agy --server',
        '(builtin exec agy --server)',
        'launch() { agy --server; }; time -p launch',
        'agy() { codex; }; unset agy; agy --server',
        'launch() { agy --server; }; launch=1; unset launch; launch',
        'agy() { codex; }; builtin unset -f agy; agy --server',
        'agy() { codex; }; command unset -f agy; agy --server',
        'if false; then agy() { codex; }; fi; agy --server',
        'launch() { agy --server; }; false && launch() { codex; }; launch',
      ];
      const zshCommands =
        process.platform !== 'win32' && zsh
          ? ['noglob agy --server', 'nocorrect agy --server']
          : [];
      it.each([
        'agy --server',
        'agy  --server',
        'NO_COLOR=1 agy --server',
        'export NO_COLOR=1 && agy --server',
        'if true; then agy --server; fi',
        '{ agy --server; }',
        '(agy --server)',
        'env NO_COLOR=1 agy --server',
        ...(process.platform === 'win32' ? [] : ["env -S 'agy --server'"]),
        'command agy --server',
        'case local in local) agy --server ;; esac',
        'launch() { agy --server; }; launch',
        ...bashCommands,
        '"$HOME/agy" --server',
        '"$HOME/tools dir/agy.exe" --server',
        ...zshCommands,
      ])('never types an automatic message into %s during onboarding', async (command) => {
        const shell = bashCommands.includes(command)
          ? '/bin/bash'
          : zshCommands.includes(command)
            ? zsh
            : undefined;
        await useGemini(undefined, shell);
        if (command.includes('agy.exe')) {
          const bin = join(home, 'tools dir');
          mkdirSync(bin);
          writeProgram(bin, 'agy.exe', `exec ${fakeAgentCommand} "$@"`);
        }
        await setConfig({ agents: { gemini: { command, resume: null } } });
        const { id } = await daemon.sessions.create({ cwd: repo });
        await launchArgs(id);
        await daemon.sessions.refreshAgents();
        expect(daemon.sessions.agentRunning(id)).toBe(true);
        const sent = daemon.sessions.sendToAgent(id, 'message from a parent', {
          label: { from: 'session', purpose: 'a message between sessions' },
        });
        expect(sent).toBe(command === 'agy --server');
        const [agent] = daemon.sessions.terminals(id);
        expect(daemon.host.buffer(agent!.id)).not.toContain('message from a parent');
        expect(existsSync(join(home, 'starts'))).toBe(command === 'agy --server');
      });

      it.runIf(process.platform === 'linux').each(['exec ', ''])(
        'blocks automatic input when a script starts Antigravity indirectly with "%sagy"',
        async (prefix) => {
          await useGemini();
          writeProgram(home, 'agy', 'echo indirect-ready\nread -r line');
          writeProgram(home, 'start-custom', prefix + 'agy --server\nexit 0');
          await setConfig({ agents: { custom: { command: 'start-custom', resume: null } } });
          const { id } = await daemon.sessions.create({ cwd: repo, agent: 'custom' });
          const [agent] = daemon.sessions.terminals(id);
          await waitFor(() => daemon.host.buffer(agent!.id).includes('indirect-ready'));
          await daemon.sessions.refreshAgents();
          expect(daemon.sessions.agentRunning(id)).toBe(true);
          const write = vi.spyOn(daemon.host, 'write');
          const sent = await daemon.sessions.deliverToAgent(id, 'message from a parent', {
            label: { from: 'session', purpose: 'a message between sessions' },
          });
          expect(sent).toBe(false);
          expect(write).not.toHaveBeenCalled();
        },
      );

      const expectParentMessage = async (id: string) => {
        await launchArgs(id);
        await daemon.sessions.refreshAgents();
        const sent = await daemon.sessions.deliverToAgent(id, 'message from a parent', {
          label: { from: 'session', purpose: 'a message between sessions' },
        });
        const [agent] = daemon.sessions.terminals(id);
        if (!sent && process.platform === 'win32') {
          const shell = daemon.host.interactivePid(agent!.id);
          const job = daemon.sessions['remainingPrograms'].get(id)?.job;
          const programs = (await readProcesses(true)).flatMap(({ pid, ppid, name, started }) => {
            if (!started || !job?.includes(pid, started)) return [];
            const marked = windowsProcessEnvironment(pid)?.some((v) =>
              v.startsWith('SESSIONHUB_TERMINAL='),
            );
            return [{ pid, ppid, name, marked }];
          });
          throw new Error(`Delivery refused in Git Bash: ${JSON.stringify({ shell, programs })}`);
        }
        expect(sent).toBe(true);
        await waitFor(() => daemon.host.buffer(agent!.id).includes('got: message from a parent'));
      };

      const fish = process.env.PATH?.split(delimiter)
        .map((dir) => join(dir, 'fish'))
        .find(existsSync);
      it.skipIf(process.platform === 'win32' || !fish)(
        'delivers messages to Codex after Fish checks whether agy is available',
        async () => {
          await useGemini(undefined, fish);
          writeProgram(home, 'codex', `exec ${fakeAgentCommand} "$@"`);
          daemon.host.on('data', (id, data) => {
            if (data.includes('\x1b[0c')) daemon.host.write(id, '\x1b[?1;2c');
          });
          const command = 'command -q agy; and codex';
          await setConfig({ agents: { codex: { command, resume: null } } });
          const { id } = await daemon.sessions.create({ cwd: repo, agent: 'codex' });
          await expectParentMessage(id);
        },
      );

      it.each([true, false])(
        'stops and archives a custom Gemini profile without a transcript after restart (legacy = %s)',
        async (legacy) => {
          await setConfig({
            agents: { gemini: { command: fakeAgentCommand, resume: null } },
            defaultAgent: 'gemini',
          });
          const { id } = await daemon.sessions.create({ cwd: repo });
          await launchArgs(id);
          await client.request(
            'hooks.event',
            hookEvent('SessionStart', { session_id: 'custom' }, { sessionEnv: id }),
          );
          expect(daemon.store.getSession(id)).toMatchObject({
            agentSessionId: 'custom',
            transcriptPath: null,
          });
          if (legacy) daemon.store.setValue('gemini-conversation:' + id, null);
          await daemon.sessions.stop(id);
          await setConfig({ agents: { gemini: DEFAULT_AGENTS.gemini! } });
          await restartDaemon();
          expect(await daemon.sessions.archiveEnded([id])).toBe(1);
        },
      );

      it('delivers messages to a custom Gemini profile running another program', async () => {
        await useGemini();
        await setConfig({ agents: { gemini: { command: fakeAgentCommand, resume: null } } });
        const { id } = await daemon.sessions.create({ cwd: repo });
        await expectParentMessage(id);
      });

      it.each([
        "sh -c 'exec codex' agy",
        'false && agy --server; codex',
        'true || agy --server; codex',
        'outer() { { inner() { codex; }; }; agy --server; }; codex',
        'CODEX_HOME=~/agy codex',
        '(builtin exec -a agy codex)',
        'command -v agy >/dev/null && codex',
        'agy server status >/dev/null || codex',
        'agy() { echo unavailable; }; codex',
        'launch() { agy --server; }; codex',
        'if false; then launch() { agy --server; }; fi; codex',
        'case local in local) echo ready ;; agy) echo unavailable ;; esac; codex',
      ])('delivers messages to Codex when %s mentions agy', async (command) => {
        writeProgram(home, 'agy', 'exit 1');
        writeProgram(home, 'codex', `exec ${fakeAgentCommand} "$@"`);
        await restartDaemon(undefined, {
          env: {
            ...daemonEnv(),
            SHELL: command.includes('builtin ') ? '/bin/bash' : '/bin/sh',
            PATH: home + delimiter + process.env.PATH,
          },
        });
        await setConfig({ agents: { codex: { command, resume: null } } });
        const { id } = await daemon.sessions.create({ cwd: repo, agent: 'codex' });
        await expectParentMessage(id);
        await daemon.sessions.refreshAutoFixTargets([id]);
        expect(daemon.sessions.canAutoFix(id)).toBe(true);
      });

      const failServerStart = ({ holdStderr = false, exitCode = 1 } = {}) => {
        const windows = process.platform === 'win32';
        const launcher = join(home, windows ? 'agy.cmd' : 'agy');
        const original = readFileSync(launcher);
        writeFileSync(
          join(home, 'fail-start.cjs'),
          `
          const { spawn } = require('node:child_process');
          if (process.argv[3] === 'status') {
            console.log('Status: inactive');
          } else if (process.argv[3] === 'start') {
            if (${holdStderr}) {
              const release = "setTimeout(() => require('node:fs').writeFileSync('released', ''), 1500)";
              spawn(process.execPath, ['-e', release], {
                cwd: __dirname, detached: true, stdio: ['ignore', 'ignore', 'inherit']
              }).unref();
            }
            console.error('could not bind');
            process.exitCode = ${exitCode};
          } else process.exitCode = 2;
          `,
        );
        writeFileSync(
          launcher,
          windows
            ? `@"${process.execPath}" "%~dp0fail-start.cjs" %*\r\n`
            : '#!/bin/sh\nexec node "$HOME/fail-start.cjs" "$@"\n',
        );
        return () => writeFileSync(launcher, original);
      };

      it.each([0, 1])(
        'reports a failed start while a helper holds stderr open (exit %i)',
        async (exitCode) => {
          await useGemini();
          failServerStart({ holdStderr: true, exitCode });
          const start = daemon.sessions.create({ cwd: repo });
          await expect(start).rejects.toThrow('could not bind');
          await expect(start).rejects.toMatchObject({ code: 'gemini_server_failed' });
          const released = () => existsSync(join(home, 'released'));
          const hadToWait = released();
          await waitFor(released);
          expect(hadToWait).toBe(false);
        },
      );

      it('reports server failure before creating a worktree and permits retry', async () => {
        await useGemini();
        await setConfig({
          worktrees: {
            ...(await client.request('config.get', {})).worktrees,
            startSessionsInWorktree: true,
          },
        });
        const restore = failServerStart();
        const start = client.request('sessions.create', { cwd: repo });
        await expect(start).rejects.toThrow('could not bind');
        await expect(start).rejects.toMatchObject({ code: 'gemini_server_failed' });
        expect(daemon.sessions.list()).toHaveLength(0);
        expect(readdirSync(home).filter((name) => name.startsWith('repo-'))).toEqual([]);
        restore();
        const { id, cwd } = await daemon.sessions.create({ cwd: repo });
        expect(cwd).not.toBe(repo);
        expect(await launchArgs(id)).toEqual(['--server']);
      });

      it.each(['Mode: remote\nVersion: 1.6.3', 'Mode: local', ''])(
        'leaves an incompatible running server alone (%s)',
        async (mode) => {
          await useGemini();
          writeFileSync(join(home, 'status'), 'Status: running\n' + mode + '\nAuth: ok\n');
          await expect(daemon.sessions.create({ cwd: repo })).rejects.toMatchObject({
            code: 'gemini_server_failed',
          });
          expect(existsSync(join(home, 'starts'))).toBe(false);
          expect(existsSync(join(home, 'unexpected'))).toBe(false);
        },
      );

      const outdatedServer = (turns: number | null) =>
        writeFileSync(
          join(home, 'status'),
          'Status: running\nMode: local\nVersion: 1.6.1\nAuth: ok\n' +
            (turns === null ? '' : `Active turns: ${turns}\n`),
        );
      const restarts = () =>
        existsSync(join(home, 'restarts'))
          ? readFileSync(join(home, 'restarts'), 'utf8').trim().split('\n')
          : [];

      it('names both versions, and restarts an idle server only when the owner asks', async () => {
        await useGemini();
        outdatedServer(0);
        const start = client.request('sessions.create', { cwd: repo });
        await expect(start).rejects.toMatchObject({ code: 'gemini_server_version' });
        await expect(start).rejects.toThrow(/1\.6\.1.*1\.6\.3/);
        expect(restarts()).toEqual([]);
        const { id } = await client.request('sessions.create', {
          cwd: repo,
          restartServer: 'idle',
        });
        expect(await launchArgs(id)).toEqual(['--server']);
        expect(restarts()).toEqual(['server restart']);
      });

      it.each([2, null])(
        'interrupts conversations only after a second confirmation (active turns %s)',
        async (turns) => {
          await useGemini();
          outdatedServer(turns);
          await expect(
            client.request('sessions.create', { cwd: repo, restartServer: 'idle' }),
          ).rejects.toMatchObject({ code: 'gemini_server_busy' });
          expect(restarts()).toEqual([]);
          const { id } = await client.request('sessions.create', {
            cwd: repo,
            restartServer: 'force',
          });
          expect(await launchArgs(id)).toEqual(['--server']);
          expect(restarts()).toEqual(['server restart --force']);
        },
      );

      it('leaves a server of the installed version running when a restart is requested', async () => {
        await useGemini();
        await daemon.sessions.create({ cwd: repo });
        await client.request('sessions.create', { cwd: repo, restartServer: 'force' });
        expect(restarts()).toEqual([]);
      });

      it('reports why a restart failed', async () => {
        await useGemini();
        outdatedServer(0);
        writeFileSync(join(home, 'restart-fail'), '');
        const start = client.request('sessions.create', { cwd: repo, restartServer: 'idle' });
        await expect(start).rejects.toMatchObject({ code: 'gemini_server_failed' });
        await expect(start).rejects.toThrow('could not stop');
        expect(daemon.sessions.list()).toHaveLength(0);
      });

      it('asks for confirmation when a turn starts just before the restart', async () => {
        await useGemini();
        outdatedServer(1);
        renameSync(join(home, 'status'), join(home, 'late-turn'));
        outdatedServer(0);
        await expect(
          client.request('sessions.create', { cwd: repo, restartServer: 'idle' }),
        ).rejects.toMatchObject({ code: 'gemini_server_busy' });
        expect(restarts()).toEqual(['server restart']);
        await client.request('sessions.create', { cwd: repo, restartServer: 'force' });
        expect(restarts()).toEqual(['server restart', 'server restart --force']);
      });

      it('restarts an outdated server once when two sessions ask for it', async () => {
        await useGemini();
        outdatedServer(0);
        await Promise.all(
          [1, 2].map(() => client.request('sessions.create', { cwd: repo, restartServer: 'idle' })),
        );
        expect(restarts()).toEqual(['server restart']);
      });

      it('restarts an outdated server when the owner reopens a session', async () => {
        await useGemini();
        const { id } = await daemon.sessions.create({ cwd: repo });
        await launchArgs(id);
        await reportIdle(id, 0, null);
        await daemon.sessions.stop(id);
        outdatedServer(0);
        await expect(client.request('sessions.reopen', { sessionId: id })).rejects.toMatchObject({
          code: 'gemini_server_version',
        });
        await client.request('sessions.reopen', { sessionId: id, restartServer: 'idle' });
        expect(restarts()).toEqual(['server restart']);
      });

      it.each([
        ['gemini', 'agy  --server'],
        ['gemini', 'NO_COLOR=1 agy --server'],
        ['work', 'agy --server'],
        ['work', 'NO_COLOR=1 agy --server'],
      ])(
        'protects the Gemini worktree for profile %s running %s without a confirmed conversation',
        async (agent, command) => {
          await useGeminiWorktree();
          await setConfig({ agents: { [agent]: { command, resume: null } }, defaultAgent: agent });
          const { id, cwd } = await daemon.sessions.create({ cwd: repo, agent });
          expect(cwd).not.toBe(repo);
          await launchArgs(id);
          await expect(daemon.sessions.stop(id)).rejects.toThrow(/Antigravity/);
          await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
          expect(existsSync(join(cwd, '.git'))).toBe(true);
          await restartDaemon();
          await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
          expect(existsSync(join(cwd, '.git'))).toBe(true);
        },
      );

      it.runIf(process.platform === 'linux').each([
        ['gemini', 'stop', 'exec agy --server'],
        ['gemini', 'archive', 'agy --server\nexit 0'],
        ['gemini', 'restart', 'agy --server\nexit 0'],
        ['work', 'stop', 'exec agy --server'],
        ['work', 'archive', 'agy --server\nexit 0'],
        ['work', 'restart', 'agy --server\nexit 0'],
      ])(
        'protects the worktree for profile %s when a wrapper starts agy before %s',
        async (profile, first, script) => {
          await useGeminiWorktree();
          writeProgram(home, 'agy', 'echo indirect-ready\nread -r line');
          writeProgram(home, 'start-custom', script);
          await setConfig({ agents: { [profile]: { command: 'start-custom', resume: null } } });
          const { id, cwd } = await daemon.sessions.create({ cwd: repo, agent: profile });
          expect(cwd).not.toBe(repo);
          const [agent] = daemon.sessions.terminals(id);
          await waitFor(() => daemon.host.buffer(agent!.id).includes('indirect-ready'));
          if (first === 'stop')
            await expect(daemon.sessions.stop(id)).rejects.toThrow(/Antigravity/);
          if (first === 'archive')
            await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
          await restartDaemon();
          await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
          expect(existsSync(join(cwd, '.git'))).toBe(true);
        },
      );

      it.runIf(process.platform === 'linux').each(['message', 'auto-fix', 'startup', 'shutdown'])(
        'keeps a wrapped Gemini worktree after the client exits following a %s check',
        async (source) => {
          await useGeminiWorktree();
          writeProgram(home, 'agy', 'echo indirect-ready\nread -r line');
          writeProgram(home, 'start-custom', 'exec agy --server');
          await setConfig({ agents: { work: { command: 'start-custom', resume: null } } });
          const { id, cwd } = await daemon.sessions.create({ cwd: repo, agent: 'work' });
          const [agent] = daemon.sessions.terminals(id);
          await waitFor(() => daemon.host.buffer(agent!.id).includes('indirect-ready'));
          if (source === 'message') {
            await daemon.sessions.refreshAgents();
            expect(
              await daemon.sessions.deliverToAgent(id, 'Check the logs', {
                label: { from: 'session', purpose: 'a message between sessions' },
              }),
            ).toBe(false);
          } else if (source === 'auto-fix') {
            await daemon.sessions.refreshAutoFixTargets([id]);
            expect(daemon.sessions.canAutoFix(id)).toBe(false);
          } else if (source === 'shutdown') {
            vi.spyOn(daemon.host, 'foreground').mockReturnValueOnce('sh');
            const checking = daemon.sessions.expireStarts(Date.now());
            daemon.sessions.beginStop();
            await checking;
          } else await daemon.sessions.expireStarts(Date.now());
          daemon.host.write(agent!.id, 'quit\r');
          await waitFor(() => !daemon.sessions.agentRunning(id));
          if (source === 'message') {
            daemon.host.write(agent!.id, 'cat\r');
            await waitFor(() => daemon.sessions.agentRunning(id));
            expect(await daemon.sessions.sendPrompt(id, 'Private draft', true)).toBe(false);
          }
          if (source === 'auto-fix' || source === 'shutdown') await restartDaemon();
          await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
          expect(existsSync(join(cwd, '.git'))).toBe(true);
        },
      );

      it.runIf(process.platform === 'linux')(
        'remembers a wrapped Gemini client that starts after an agy server check',
        async () => {
          await useGeminiWorktree();
          writeProgram(home, 'agy', '[ "$1" = server ] && exit 0\necho ready\nread -r line');
          writeProgram(home, 'start-custom', 'exec agy --server');
          const command = 'agy server status && start-custom';
          await setConfig({ agents: { work: { command, resume: null } } });
          const { id, cwd } = await daemon.sessions.create({ cwd: repo, agent: 'work' });
          const agent = daemon.sessions.agentTerminal(id)!;
          await waitFor(() => daemon.host.buffer(agent.id).includes('ready'));
          await daemon.sessions.refreshAutoFixTargets([id]);
          expect(daemon.sessions.canAutoFix(id)).toBe(false);
          daemon.host.write(agent.id, 'quit\r');
          await waitFor(() => !daemon.sessions.agentRunning(id));
          expect(daemon.sessions.isGeminiSession(daemon.sessions.get(id))).toBe(true);
          await restartDaemon();
          await expect(daemon.sessions.archive(id, 'archive')).rejects.toThrow(/Antigravity/);
          expect(existsSync(join(cwd, '.git'))).toBe(true);
        },
      );

      it.each([
        ['work', 'agy'],
        ['gemini', 'agy'],
        ['work', 'NO_COLOR=1 agy'],
      ])(
        'archives a custom worktree when %s only checks the server with %s',
        async (agent, check) => {
          await useGeminiWorktree();
          const command = check + ' server status >/dev/null; ' + fakeAgentCommand;
          writeFileSync(join(home, 'hold'), '');
          await setConfig({ agents: { [agent]: { command, resume: null } }, defaultAgent: agent });
          const { id, cwd } = await daemon.sessions.create({ cwd: repo });
          expect(cwd).not.toBe(repo);
          await waitFor(() => existsSync(join(home, 'checking')));
          try {
            await daemon.sessions.expireStarts(Date.now());
            await daemon.sessions.refreshAutoFixTargets([id]);
          } finally {
            rmSync(join(home, 'hold'));
          }
          await launchArgs(id);
          await daemon.sessions.archive(id, 'archive');
          expect(existsSync(cwd)).toBe(false);
        },
      );

      const resumeClaudeInShell = (id: string) =>
        client.request(
          'hooks.event',
          hookEvent(
            'SessionStart',
            {
              source: 'resume',
              session_id: 'claude-id',
              transcript_path: join(home, 'claude.jsonl'),
            },
            {
              sessionEnv: id,
              ancestors: [900, 12345678, daemon.sessions.agentShellPid(id)!],
              ancestorNames: ['sh', 'claude', 'bash'],
            },
          ),
        );

      it('keeps Claude in the retained shell from claiming an unidentified Gemini session', async () => {
        await useGemini();
        writeFileSync(join(home, 'attach-fail'), '');
        const { id } = await daemon.sessions.create({ cwd: repo });
        await waitFor(() => !!daemon.sessions.terminals(id)[0]?.geminiFailed);
        await resumeClaudeInShell(id);
        expect(daemon.sessions.get(id)).toMatchObject({
          needsReopen: true,
          agentSessionId: null,
          transcriptPath: null,
        });
        await expect(daemon.sessions.reopen(id)).rejects.toThrow(/conversation ID/);
      });

      it('keeps the original shell available after a normal Gemini exit', async () => {
        await useGemini();
        const { id } = await daemon.sessions.create({ cwd: repo });
        expect(await launchArgs(id)).toEqual(['--server']);
        const [agent] = daemon.sessions.terminals(id);
        daemon.host.write(agent!.id, 'quit\r');
        await waitFor(() => !daemon.sessions.agentProcessRunning(id));
        daemon.host.write(agent!.id, "echo 'shell-'ready\r");
        await waitFor(() => daemon.host.buffer(agent!.id).includes('shell-ready'));
        expect(daemon.sessions.terminals(id)[0]?.geminiFailed).toBeFalsy();
        await waitFor(() => daemon.sessions.get(id).needsReopen);
        expect(daemon.sessions.list().find((session) => session.id === id)).toMatchObject({
          state: 'idle',
          geminiUnconfirmed: true,
        });
      });

      it('closes Gemini exit watchers before killing terminals and ignores a late exit', async ({
        onTestFinished,
      }) => {
        await useGemini();
        const watch = vi.spyOn(geminiExit, 'watchGeminiExit');
        onTestFinished(() => watch.mockRestore());
        const { id } = await daemon.sessions.create({ cwd: repo });
        await launchArgs(id);
        const [dir, terminalId, lateExit] = watch.mock.calls[0]!;
        const marker = join(dir, terminalId + '.agy');
        expect(existsSync(marker)).toBe(true);

        const killAll = daemon.host.killAll.bind(daemon.host);
        let markerAtKill: boolean | undefined;
        vi.spyOn(daemon.host, 'killAll').mockImplementation(() => {
          markerAtKill = existsSync(marker);
          return killAll();
        });
        client.close();
        await daemon.stop();
        expect.soft(markerAtKill).toBe(false);
        expect(lateExit).not.toThrow();
      });

      const failedGeminiReconnect = async () => {
        await useGemini('gemini-pro');
        const { id } = await daemon.sessions.create({ cwd: repo, prompt: 'Check the import.' });
        await launchArgs(id);
        await reportIdle(id, 0, null);
        await daemon.sessions.stop(id);
        const fail = join(home, 'attach-fail');
        writeFileSync(fail, '');
        await daemon.sessions.reopen(id);
        const agent = daemon.sessions.agentTerminal(id)!;
        await waitFor(() => daemon.host.buffer(agent.id).includes('connection refused'));
        await waitFor(() => !!daemon.sessions.terminals(id)[0]?.geminiFailed);
        await waitFor(() => !daemon.sessions.agentProcessRunning(id));
        expect(daemon.host.isAlive(agent.id)).toBe(true);
        rmSync(fail);
        return { id, agent };
      };

      it('allows Retry with the saved Gemini ID without replaying the prompt', async () => {
        const { id } = await failedGeminiReconnect();
        await resumeClaudeInShell(id);
        await client.request('sessions.reopen', { sessionId: id });
        expect(await launchArgs(id)).toEqual([
          '--server',
          '--conversation',
          'original',
          '--model',
          'gemini-pro',
        ]);
        expect(daemon.sessions.terminals(id)[0]?.geminiFailed).toBeFalsy();
      });

      it('keeps a job started in the shell during the Retry server check', async () => {
        const { id, agent } = await failedGeminiReconnect();
        const hold = join(home, 'hold');
        writeFileSync(hold, '');
        const retry = daemon.sessions.reopen(id);
        try {
          await waitFor(() => existsSync(join(home, 'checking')));
          daemon.host.write(agent.id, fakeAgentCommand + '\r');
          await launchArgs(id);
        } finally {
          rmSync(hold);
        }
        const busy = {
          code: 'invalid',
          message: 'Finish the running command before retrying Gemini.',
        };
        await expect(retry).rejects.toMatchObject(busy);
        await expect(daemon.sessions.reopen(id)).rejects.toMatchObject(busy);
        expect(daemon.host.isAlive(agent.id)).toBe(true);
        expect(daemon.sessions.agentProcessRunning(id)).toBe(true);
      });

      it('refuses to attach when the server rejects the client', async () => {
        await useGemini();
        writeFileSync(
          join(home, 'status'),
          'Status: running\nMode: local\nVersion: 1.6.3\nAuth: failed\n',
        );
        await expect(daemon.sessions.create({ cwd: repo })).rejects.toMatchObject({
          code: 'gemini_server_failed',
        });
        expect(existsSync(join(home, 'starts'))).toBe(false);
      });

      it('refuses an untrusted review before starting a server', async () => {
        await useGemini();
        await expect(
          daemon.sessions.create({ cwd: repo }, 'owner', { untrustedCode: true }),
        ).rejects.toMatchObject({ code: 'invalid' });
        expect(existsSync(join(home, 'starts'))).toBe(false);
      });

      it('leaves legacy trust files and custom Gemini commands alone', async () => {
        const file = join(home, 'trustedFolders.json');
        const original = JSON.stringify({ [repo]: 'TRUST_FOLDER' });
        writeFileSync(file, original);
        vi.stubEnv('GEMINI_CLI_TRUSTED_FOLDERS_PATH', file);
        try {
          await useGemini();
          await setConfig({
            agents: { gemini: { command: fakeAgentCommand, resume: null } },
            worktrees: {
              ...(await client.request('config.get', {})).worktrees,
              startSessionsInWorktree: true,
            },
          });
          const session = await daemon.sessions.create({ cwd: repo });
          expect(session.cwd).not.toBe(repo);
          expect(await agentArgs(session.id)).toContain('args: []');
          expect(readFileSync(file, 'utf8')).toBe(original);
          expect(existsSync(join(home, 'starts'))).toBe(false);
        } finally {
          vi.unstubAllEnvs();
        }
      });
    });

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

      it('is the agent of the caller for an independent session', async () => {
        await setConfig({ agents: agents() });
        const caller = await client.request('sessions.create', { cwd: repo, agent: 'other' });
        const { text } = await spawn(caller.id, {}, 'spawn_independent_session');
        expect(started(text).agent).toBe('other');
      });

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
      await waitForAgentOutput(() => daemon.host.buffer(terminal!.id), `got: ${line}`);
    };
    const answer = () => client.request('sessions.answer', { sessionId: session.id, allow: true });
    await waitForAgentOutput(() => daemon.host.buffer(terminal!.id), 'fake agent ready');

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
    await waitForAgentOutput(() => daemon.host.buffer(terminal!.id), 'fake agent ready');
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
    await waitForAgentOutput(() => daemon.host.buffer(terminal!.id), 'got: Deny');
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
    const { session, terminal } = await startSession();
    const writes = vi.spyOn(daemon.host, 'write');
    onTestFinished(() => writes.mockRestore());
    const send = (text: string, submit: boolean) =>
      client.request('sessions.sendPrompt', { sessionId: session.id, text, submit });

    daemon.store.updateSession(session.id, {
      state: 'needs_you',
      attention: 'What next?',
      attentionKind: 'question',
    });
    expect(await send('draft order', false)).toBe(true);
    // The terminal can withhold the draft echo until Enter. The RPC waits for the write.
    expect(writes.mock.calls).toEqual([[terminal.id, 'draft order']]);
    expect(daemon.sessions.get(session.id)).toMatchObject({ state: 'needs_you' });

    // The Enter submits what the input holds: the draft and the prompt.
    expect(await send(' and ship it', true)).toBe(true);
    expect(writes.mock.calls).toEqual([
      [terminal.id, 'draft order'],
      [terminal.id, ' and ship it'],
      [terminal.id, '\r'],
    ]);
    await waitForAgentOutput(() => daemon.host.buffer(terminal.id), 'got: draft order and ship it');
    expect(daemon.sessions.get(session.id)).toMatchObject({ state: 'working', attention: null });

    await daemon.sessions.stop(session.id);
    expect(await send('run the review loop', true)).toBe(false);
  });

  it('waits for a draft started during the foreground job check before typing a message', async () => {
    const { session, terminal } = await startSession();
    await daemon.sessions.refreshAgents();
    const sent = daemon.sessions.deliverToAgent(session.id, 'queued comment', {
      label: { from: 'sessionhub', purpose: 'test' },
    });
    daemon.sessions.ownerTypes(terminal.id, 'draft');
    await waitFor(() =>
      daemon.store.activityOf([session.id]).some((entry) => entry.text.includes('draft: test')),
    );
    expect(daemon.host.buffer(terminal.id)).not.toContain('queued comment');
    daemon.sessions.ownerTypes(terminal.id, '\r');
    expect(await sent).toBe(true);
    await waitFor(() => daemon.host.buffer(terminal.id).includes('got: queued comment'));
  });

  it('answers a saved prompt only after the message queued before it and the prompt are typed', async () => {
    const { session, terminal } = await startSession();

    const writes = vi.spyOn(daemon.host, 'write');
    onTestFinished(() => writes.mockRestore());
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
    expect(writes.mock.calls).toEqual([
      [terminal.id, 'queued comment'],
      [terminal.id, '\r'],
      [terminal.id, 'draft order'],
    ]);
  });

  it('keeps a question that comes while a submitted saved prompt is still typing', async () => {
    const { session, terminal } = await startSession();

    const written = Promise.withResolvers<void>();
    const write = daemon.host.write.bind(daemon.host);
    const writes = vi.spyOn(daemon.host, 'write').mockImplementationOnce((id, data) => {
      write(id, data);
      written.resolve();
    });
    onTestFinished(() => writes.mockRestore());
    const sent = daemon.sessions.sendPrompt(session.id, 'ship it', true);
    await Promise.race([written.promise, sent]);
    expect(writes.mock.calls).toEqual([[terminal.id, 'ship it']]);
    daemon.store.updateSession(session.id, {
      state: 'needs_you',
      attention: 'Which branch?',
      attentionKind: 'question',
    });
    expect(await sent).toBe(true);
    expect(writes).toHaveBeenLastCalledWith(terminal.id, '\r');
    expect(daemon.sessions.get(session.id)).toMatchObject({ state: 'needs_you' });
  });

  it('answers a permission prompt whose choices stand inside a box', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitForAgentOutput(() => daemon.host.buffer(terminal!.id), 'fake agent ready');
    for (const line of ['│ Do you want to proceed? │', '│ ❯ 1. Yes │']) {
      await client.request('terminals.write', { terminalId: terminal!.id, data: `${line}\r` });
      await waitForAgentOutput(() => daemon.host.buffer(terminal!.id), `got: ${line}`);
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
      await waitForAgentOutput(() => output(session.id), 'fake agent ready');
      await checkIn(session.id, searchPath);
      return session.id;
    };
    const restart = async (id: string, state: 'waiting' | 'working') => {
      daemon.store.updateSession(id, {
        state,
        ...(state === 'waiting' ? { attention: 'CI on #5', waitingSince: Date.now() } : {}),
      });
      await restartDaemon();
      await waitForAgentOutput(() => output(id), 'fake agent ready');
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
      await waitForAgentOutput(() => output(id), 'fake agent ready');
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
