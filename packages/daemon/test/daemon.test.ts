import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { connectToDaemon, requireProof, type Paths } from '@sessionhub/protocol/node';
import { Daemon } from '../src/daemon.ts';
import { slashed, windowsLacks } from '../../../test/platform.ts';
import { fakeAgentCommand } from './helpers.ts';
import { waitFor, waitForAgentArgs } from './review-daemon.ts';
import {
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

/** A connection to the daemon without the client, for a test that writes the frames itself. */
async function connectRaw({ socket, socketKey }: Paths): Promise<Socket> {
  const connection = connect(socket);
  await new Promise((resolve) => connection.once('connect', resolve));
  if (socketKey !== null) await requireProof(connection, socketKey);
  return connection;
}

describe('daemon over its socket', () => {
  useDaemon();

  it('replays a large terminal through the socket and releases a cancelled snapshot', async () => {
    const terminalId = 'scrollback';
    daemon.host.spawn({
      id: terminalId,
      shell: process.execPath,
      args: ['-e', 'process.stdout.write("abc12345".repeat(40000)+"done"); process.stdin.resume()'],
      env: { PATH: process.env.PATH ?? '' },
      cwd: repo,
    });
    await waitFor(() => daemon.host.buffer(terminalId).includes('done'));
    const legacy = await client.request('terminals.attach', { terminalId });
    const latest = await client.request('terminals.attach', {
      terminalId,
      latest: true,
      paged: true,
    });
    expect(latest.buffer).toContain('done');
    expect(latest.end).toBe(legacy.end);
    expect(latest.buffer.length).toBeLessThan(legacy.buffer.length / 2);
    expect(latest.replayId).toBeUndefined();
    expect(latest.older).toBeDefined();
    const earlier = await client.request('terminals.older', { terminalId, before: latest.older! });
    expect(earlier.buffer).toContain('abc12345');
    expect(earlier.older).toBeDefined();
    const first = await client.request('terminals.attach', { terminalId, paged: true });
    expect(first.replayId).toBeDefined();
    expect(first.end).toBe(legacy.end);
    let text = first.buffer;
    let id = first.replayId;
    while (id) {
      const page = await client.request('terminals.replay', { terminalId, replayId: id });
      expect(page.buffer.length).toBeLessThanOrEqual(96 * 1024);
      text += page.buffer;
      id = page.replayId;
    }
    expect(text).toBe(legacy.buffer);
    const next = await client.request('terminals.attach', { terminalId, paged: true });
    const request = { terminalId, replayId: next.replayId! };
    await client.request('terminals.replay', { ...request, cancel: true });
    await expect(client.request('terminals.replay', request)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('delivers only current input after a shell restarts under the same ID', async () => {
    const terminalId = 'restart';
    const start = () => {
      daemon.host.spawn({
        id: terminalId,
        shell: process.execPath,
        args: ['-e', 'process.stdin.resume()'],
        env: { PATH: process.env.PATH ?? '' },
        cwd: repo,
      });
      return client.request('terminals.attach', { terminalId });
    };
    const previous = await start();
    const current = await start();
    const write = vi.spyOn(daemon.host, 'write');
    await client.request('terminals.write', {
      terminalId,
      data: '\x1b[5;1R',
      parsed: { generation: previous.generation!, end: previous.end! },
    });
    await client.request('terminals.write', {
      terminalId,
      data: 'current',
      parsed: { generation: current.generation!, end: current.end! },
    });
    expect(write.mock.calls).toEqual([[terminalId, 'current']]);
  });

  it('locates files of the session from the folder of a terminal', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    expect(
      await client.request('files.locate', {
        terminalId: terminal!.id,
        paths: ['restore.go:3', 'restore.go', 'missing.go'],
      }),
    ).toEqual([null, { root: repo, path: 'restore.go' }, null]);
    await expect(
      client.request('files.locate', { terminalId: 'no-such-terminal', paths: ['restore.go'] }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('reads a temporary Markdown copy only by its session and artifact id', async () => {
    const { id: sessionId } = await client.request('sessions.create', { cwd: repo });
    const file = join(home, 'proposal.md');
    writeFileSync(file, '# Proposal');
    await client.request(
      'hooks.event',
      hookEvent(
        'PostToolUse',
        { tool_name: 'Write', tool_input: { file_path: file } },
        { sessionEnv: sessionId },
      ),
    );
    const { artifacts } = await client.request('overview.get', { sessionId });
    const { id } = artifacts.find((a) => a.savedCopy)!;
    rmSync(file);
    const linked = process.platform === 'win32' ? file.toUpperCase().replaceAll('\\', '/') : file;
    await client.request('mcp.call', {
      caller: { sessionEnv: sessionId, parentPid: 0 },
      tool: 'report_status',
      args: {
        summary: 'Ready',
        phases: [{ title: 'Proposal', state: 'done', links: [linked, join(repo, 'proposal.md')] }],
      },
    });
    const overview = await client.request('overview.get', { sessionId });
    expect(overview.status?.phases[0]?.links).toEqual([
      { kind: 'artifact', artifactId: id },
      { kind: 'file', path: join(repo, 'proposal.md') },
    ]);
    expect(await client.request('artifacts.readCopy', { sessionId, id })).toEqual({
      content: '# Proposal',
    });
    await expect(client.request('artifacts.readCopy', { sessionId: 'other', id })).rejects.toThrow(
      'No saved copy',
    );
  });

  it('locates artifact paths from the session without a terminal id', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    expect(
      await client.request('files.locate', {
        sessionId: session.id,
        paths: [join(repo, 'restore.go'), join(home, 'outside.txt')],
      }),
    ).toEqual([{ root: repo, path: 'restore.go' }, null]);
  });

  it('locates a relative path from the repository root of a session in a subfolder', async () => {
    const cwd = join(repo, 'nested');
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'restore.go'), 'package nested');
    const { id: sessionId } = await client.request('sessions.create', { cwd });
    expect(
      await client.request('files.locate', {
        sessionId,
        paths: ['restore.go', 'nested/restore.go'],
      }),
    ).toEqual([
      { root: repo, path: 'restore.go' },
      { root: repo, path: 'nested/restore.go' },
    ]);
  });

  it('locates and reads a text file outside the folders of the session when asked to', async () => {
    const { id: sessionId } = await client.request('sessions.create', { cwd: repo });
    const notes = join(realpathSync(home), 'notes.md');
    writeFileSync(notes, '# Notes');
    expect(
      await client.request('files.locate', {
        sessionId,
        paths: [notes, join(repo, 'restore.go'), home, join(home, 'gone.md')],
        outside: true,
      }),
    ).toEqual([
      { root: realpathSync(home), path: 'notes.md', outside: true },
      { root: repo, path: 'restore.go' },
      null,
      null,
    ]);
    const read = (path: string) => client.request('files.readOutside', { sessionId, path });
    expect(await read(notes)).toEqual({ content: '# Notes' });
    await expect(read('notes.md')).rejects.toMatchObject({ code: 'invalid' });
    await expect(read(join(home, 'gone.md'))).rejects.toMatchObject({ code: 'not_found' });
    await expect(read(home)).rejects.toMatchObject({ code: 'not_found' });
    writeFileSync(notes, Buffer.from([255]));
    await expect(read(notes)).rejects.toThrow('UTF-8');
  });

  it('gives the folders for a click, with that of the saved copies only for a copy', async () => {
    const { id: sessionId } = await client.request('sessions.create', { cwd: repo });
    const trusted = async (path: string) =>
      new Set(await client.request('files.trustedFolders', { sessionId, path }));
    const { savedCopies } = paths;
    expect(await trusted(join(home, 'chart.png'))).toEqual(new Set([repo]));
    expect(await trusted(join(savedCopies, 's-1'))).toContain(savedCopies);
  });

  it.skipIf(process.platform === 'win32')(
    'checks the same quoted Claude folder that Fish launches',
    async () => {
      await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/fish' } });
      const configDir = join(home, "team's folder");
      const command = `CLAUDE_CONFIG_DIR='${configDir.replaceAll("'", "\\'")}' claude>log`;
      await setConfig({ agents: { team: { command, resume: null } } });
      expect(await client.request('install.status', { profile: 'team' })).toMatchObject([
        { agent: 'claude', configDir },
      ]);
      expect(await client.request('install.status', { agent: 'both' })).toContainEqual(
        expect.objectContaining({ configDir }),
      );
    },
  );

  it('checks the chosen profile before launch without guessing a dynamic home', async () => {
    const dir = join(home, 'work');
    await setConfig({
      defaultAgent: 'work',
      agents: {
        work: { command: `env CODEX_HOME="${dir}" codex`, resume: null },
        dynamic: { command: 'CODEX_HOME="$ROOT/work" codex', resume: null },
        other: { command: 'custom', resume: null },
        team: { command: 'CLAUDE_CONFIG_DIR=~/team claude', resume: null },
        isolated: { command: 'env HOME=/tmp/user codex', resume: null },
        custom: { command: 'HOME=/tmp/user claude', resume: null },
        codex: { command: 'export CODEX_HOME=/work/codex && codex', resume: null },
        claude: { command: 'export CLAUDE_CONFIG_DIR=/work/team && claude', resume: null },
      },
    });
    const check = (profile: string) => client.request('install.status', { profile });
    expect(await check('')).toMatchObject([{ agent: 'codex', configDir: dir, hooks: false }]);
    expect(existsSync(dir)).toBe(false);
    await client.request('install.run', { agent: 'codex', configDir: dir });
    expect(await check('work')).toMatchObject([
      { agent: 'codex', hooks: true, skills: true, mcp: true },
    ]);
    expect(await check('team')).toMatchObject([
      { agent: 'claude', configDir: join(home, 'team'), skills: false },
    ]);
    expect(await check('dynamic')).toMatchObject([
      { agent: 'codex', configDir: '', problem: expect.any(String) },
    ]);
    expect(await check('other')).toEqual([]);
    for (const name of ['isolated', 'custom', 'claude', 'codex'])
      expect
        .soft(await check(name))
        .toMatchObject([{ configDir: '', problem: expect.any(String) }]);
    expect(await client.request('install.status', { agent: 'both' })).toContainEqual(
      expect.objectContaining({ configDir: join(home, 'team') }),
    );
    expect(await client.request('install.status', { agent: 'both' })).toContainEqual(
      expect.objectContaining({ configDir: dir, available: expect.any(Boolean) }),
    );
  });

  it('includes extra Codex folders once alongside discovered homes', async () => {
    const extra = join(home, '.codex-work');
    const standard = join(home, '.codex');
    await setConfig({ codexConfigDirs: ['~/.codex-work', extra, standard] });
    const list = async () =>
      (await client.request('install.status', { agent: 'both' }))
        .filter((status) => status.agent === 'codex')
        .map((status) => status.configDir);
    expect((await list()).sort()).toEqual([standard, extra].sort());
    expect(existsSync(extra)).toBe(false);
    await setConfig({ codexConfigDirs: [] });
    expect(await list()).toEqual([standard]);
  });

  it('keeps the managed Codex path when an extra folder is a symlink to it', async () => {
    const configDir = join(home, '.codex-work');
    const alias = join(home, '.codex-alias');
    const installed = await client.request('install.run', { agent: 'codex', configDir });
    symlinkSync(configDir, alias, 'dir');
    await setConfig({ codexConfigDirs: [alias] });
    const statuses = await client.request('install.status', { agent: 'both' });
    const rows = statuses.filter(
      (status) => status.agent === 'codex' && [configDir, alias].includes(status.configDir),
    );
    expect(rows).toEqual([expect.objectContaining(installed)]);
  });

  it('lists an installed Codex home without a profile until removal', async () => {
    const params = { agent: 'codex' as const, configDir: join(home, '.codex-work') };
    await client.request('install.run', params);
    const list = () => client.request('install.status', { agent: 'both' });
    expect(await list()).toContainEqual(expect.objectContaining(params));
    await client.request('install.remove', params);
    expect(await list()).not.toContainEqual(expect.objectContaining(params));
  });

  it('installs, checks and removes Codex without a Claude configuration', async () => {
    const params = { agent: 'codex' as const, configDir: '~/.codex' };
    const installed = await client.request('install.run', params);
    expect(installed).toMatchObject({
      agent: 'codex',
      configDir: join(home, '.codex'),
      hooks: true,
      skills: true,
      mcp: true,
    });
    expect(await client.request('install.status', { agent: 'codex' })).toEqual([installed]);
    expect(await client.request('install.remove', params)).toMatchObject({
      hooks: false,
      skills: false,
      mcp: false,
    });
    expect(existsSync(join(home, '.claude'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('recognizes a custom Codex profile in Fish', async () => {
    await restartDaemon(undefined, { env: { ...daemonEnv(), SHELL: '/bin/fish' } });
    await setConfig({ agents: { work: { command: 'PROFILE=a`b codex', resume: null } } });
    expect(daemon.sessions.isCodex('work')).toBe(true);
  });

  it('distinguishes invalid UTF-8 from a literal replacement character for previews', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const params = { sessionId: session.id, root: repo, path: 'log.txt', requireUtf8: true };
    writeFileSync(join(repo, params.path), Buffer.from([255]));
    await expect(client.request('files.read', params)).rejects.toThrow('UTF-8');
    writeFileSync(join(repo, params.path), '�');
    expect(await client.request('files.read', params)).toEqual({ content: '�' });
  });

  it('reads files only inside the folders of the session', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const { content } = await client.request('files.read', {
      sessionId: session.id,
      root: repo,
      path: 'restore.go',
    });
    expect(content).toContain('func restore()');
    await expect(
      client.request('files.read', { sessionId: session.id, root: home, path: 'repo/restore.go' }),
    ).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(
      client.request('files.read', { sessionId: session.id, root: repo, path: '../run/x' }),
    ).rejects.toMatchObject({
      code: 'invalid',
    });
  });

  it('offers the listed folders, and reported folders that hold a Claude configuration', async () => {
    const listed = join(home, 'listed');
    await setConfig({ claudeConfigDirs: [listed] });
    const withSettings = join(home, 'with-settings');
    const withState = join(home, 'with-state');
    const empty = join(home, 'empty');
    for (const dir of [withSettings, withState, empty]) mkdirSync(dir);
    writeFileSync(join(withSettings, 'settings.json'), '{}');
    writeFileSync(join(withState, '.claude.json'), '{}');
    const reported = [withSettings, withState, empty, join(home, 'gone'), 'relative'];
    for (const [i, configDir] of reported.entries()) {
      await client.request('hooks.event', {
        agent: 'claude',
        event: 'SessionStart',
        payload: { session_id: `s${i}`, cwd: repo },
        sessionEnv: null,
        configDir,
        ancestors: [],
        at: Date.now(),
      });
    }
    const offered = (await client.request('install.status', {})).map((status) => status.configDir);
    expect(offered.sort()).toEqual([listed, withSettings, withState].sort());
  });

  it('registers a session started outside sessionhub from its hooks', async () => {
    await client.request('hooks.event', {
      agent: 'claude',
      event: 'SessionStart',
      payload: { session_id: 'abc', cwd: repo },
      sessionEnv: null,
      configDir: null,
      ancestors: [],
      at: Date.now(),
    });
    const sessions = await client.request('sessions.list', {});
    expect(sessions).toMatchObject([{ outside: true, cwd: repo, agentSessionId: 'abc' }]);
  });

  it('applies a change to the configuration file without a restart', async () => {
    writeFileSync(
      paths.config,
      JSON.stringify({ editor: 'zed {file}:{line}', hosts: { github: { enabled: false } } }),
    );
    daemon.reloadConfig();
    expect((await client.request('config.get', {})).editor).toBe('zed {file}:{line}');
  });

  it('tells every window at once that a saved configuration changed', async () => {
    const changed = vi.spyOn(daemon.notifier, 'changed');
    await setConfig({ scanDepth: 4 });
    expect(changed).toHaveBeenCalledWith('sessions');
  });

  it('keeps the configuration when the file does not parse', async () => {
    writeFileSync(paths.config, '{ not json');
    daemon.reloadConfig();
    expect((await client.request('config.get', {})).defaultAgent).toBe('fake');
  });

  it('answers an unknown method with an error instead of closing the connection', async () => {
    for (const method of ['nope', 'github.refresh'])
      await expect(client.request(method as never, {} as never)).rejects.toMatchObject({
        code: 'unknown_method',
      });
    expect(await client.request('hello', { client: 'test' })).toMatchObject({ pid: process.pid });
  });

  it('names in its hello that an archive can keep the sessions that still run', async () => {
    expect(await client.request('hello', { client: 'test' })).toMatchObject({
      features: expect.arrayContaining(['archive-keeps-running']),
    });
  });

  it('survives frames that are not requests and only calls its own methods', async () => {
    const socket = await connectRaw(paths);
    socket.setEncoding('utf8');
    let answer = '';
    socket.on('data', (chunk: string) => (answer += chunk));
    // The decoder skips a line that is not a JSON object, and reads on.
    for (const frame of ['1', '"text"', 'null', '[]', '{ not json']) socket.write(frame + '\n');
    socket.write(JSON.stringify({ id: 'x', method: 'hello', params: {} }) + '\n');
    socket.write(JSON.stringify({ id: 7, method: 'toString', params: {} }) + '\n');
    await waitFor(() => answer.includes('\n'));
    socket.destroy();
    expect(JSON.parse(answer)).toMatchObject({ id: 7, error: { code: 'unknown_method' } });
    expect(await client.request('hello', { client: 'test' })).toMatchObject({ pid: process.pid });
  });

  it('answers with an error when the external terminal or the editor does not exist', async () => {
    await setConfig({
      externalTerminal: 'sessionhub-no-such-terminal {dir}',
      editor: 'sessionhub-no-such-editor {file}',
    });
    const session = await client.request('sessions.create', { cwd: repo });
    await expect(
      client.request('terminals.openExternal', { sessionId: session.id }),
    ).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('not found') });
    await expect(
      client.request('files.openInEditor', {
        sessionId: session.id,
        root: repo,
        path: 'restore.go',
        line: 1,
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(await client.request('hello', { client: 'test' })).toMatchObject({ pid: process.pid });
  });

  it('starts programs without the variables of a parent Claude Code session', async () => {
    await setConfig({
      externalTerminal: `sh -c "env > '{dir}/external.env'"`,
      agents: {
        fake: {
          command: fakeAgentCommand,
          resume: null,
          model: '--model {model}',
        },
      },
    });
    const session = await client.request('sessions.create', {
      cwd: repo,
      prompt: 'Fix it.',
      model: 'sonnet',
    });
    await client.request('terminals.openExternal', { sessionId: session.id });
    const shell = await client.request('terminals.openShell', { sessionId: session.id });
    await client.request('terminals.write', {
      terminalId: shell.id,
      data: `env > '${slashed(join(home, 'shell.env'))}'\r`,
    });
    const read = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
    await waitFor(() => read(join(repo, 'external.env')).includes('PATH='));
    await waitFor(() => read(join(home, 'shell.env')).includes('PATH='));
    // A Claude that the owner starts in a shell tab is a session of its own.
    expect(read(join(home, 'shell.env'))).not.toContain('SESSIONHUB_SESSION=');
    for (const file of [join(repo, 'external.env'), join(home, 'shell.env')]) {
      expect(read(file)).not.toMatch(
        /^(CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_SSE_PORT|ELECTRON_RUN_AS_NODE)=/m,
      );
      expect(read(file)).toMatch(/^CLAUDE_CODE_USE_BEDROCK=1$/m);
    }
    expect(read(join(home, 'shell.env'))).not.toContain('SESSIONHUB_PROMPT');
    expect(read(join(home, 'shell.env'))).not.toContain('SESSIONHUB_MODEL');
  });

  it('opens the folder of a session in the editor, at line 1', async () => {
    await setConfig({ editor: `sh -c "echo '{file}' {line} '{dir}' > '{dir}/editor.out'"` });
    const session = await client.request('sessions.create', { cwd: repo });
    expect(await client.request('sessions.openInEditor', { sessionId: session.id })).toBeNull();
    const out = join(repo, 'editor.out');
    await waitFor(() => existsSync(out) && readFileSync(out, 'utf8').includes('\n'));
    expect(readFileSync(out, 'utf8')).toBe(`${session.cwd} 1 ${session.cwd}\n`);
  });

  it('refuses to open the editor for a session whose folder is gone', async () => {
    await setConfig({ editor: `sh -c "echo opened > '{dir}/editor.out'"` });
    const folder = join(home, 'gone');
    mkdirSync(folder);
    const session = await client.request('sessions.create', { cwd: folder });
    // Windows keeps a folder while a program works in it.
    await daemon.sessions.stop(session.id);
    rmSync(folder, { recursive: true, maxRetries: 10, retryDelay: 100 });
    await expect(
      client.request('sessions.openInEditor', { sessionId: session.id }),
    ).rejects.toMatchObject({ code: 'invalid', message: `${session.cwd} is not a folder` });
  });

  it('passes the prompt to the agent as one argument that the shell never reads', async () => {
    const marker = join(home, 'marker');
    const prompt = `please review\x15touch ${marker}\r\x03touch ${marker}\n'"$HOME`;
    const session = await client.request('sessions.create', { cwd: repo, prompt });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitForAgentArgs(() => daemon.host.buffer(terminal!.id));
    expect(daemon.host.buffer(terminal!.id)).toContain(`args: ${JSON.stringify([prompt])}`);
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses a prompt that the agent could read as an option or a subcommand', async () => {
    for (const prompt of ['--version', '-p hello', 'logout', 'continue', 'word '.repeat(21_000)]) {
      await expect(client.request('sessions.create', { cwd: repo, prompt })).rejects.toMatchObject({
        code: 'invalid',
      });
    }
    expect(await client.request('sessions.list', {})).toEqual([]);
  });

  it('accepts a prompt of one word that no agent reads as a subcommand', async () => {
    for (const prompt of ['/review', 'https://example.com/issues/1', '  -p hello', ' update ']) {
      await expect(
        client.request('sessions.create', { cwd: repo, prompt }),
      ).resolves.toHaveProperty('id');
    }
  });

  it('stores the real path of an absolute folder and refuses a relative one', async () => {
    const link = join(home, 'link');
    symlinkSync(repo, link);
    const session = await client.request('sessions.create', { cwd: link });
    expect(session.cwd).toBe(repo);
    for (const cwd of ['repo', '-n', './repo']) {
      await expect(client.request('sessions.create', { cwd })).rejects.toMatchObject({
        code: 'invalid',
      });
    }
  });

  it('refuses a second start and leaves the sessions of the running daemon alone', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const second = new Daemon({ paths, env: daemonEnv(), pollHosts: false });
    await expect(second.start()).rejects.toThrow(/another daemon/);
    await second.stop();
    expect(daemon.sessions.get(session.id)).toMatchObject({ needsReopen: false });
    expect(await client.request('hello', { client: 'test' })).toMatchObject({ pid: process.pid });
  });

  it('reads every good spooled event at start, past an event it cannot handle', async () => {
    await restartDaemon(() => {
      const event = (agent: string, at: number, sessionId: string) =>
        JSON.stringify({
          agent,
          event: 'SessionStart',
          payload: { session_id: sessionId, cwd: repo },
          sessionEnv: null,
          configDir: null,
          ancestors: [],
          at,
        });
      writeFileSync(
        paths.spool,
        [event('unsupported', 1, 'x'), '7', '{"cut short', event('claude', 2, 'abc')].join('\n') +
          '\n',
      );
    });
    expect(await client.request('sessions.list', {})).toMatchObject([
      { outside: true, agentSessionId: 'abc' },
    ]);
    expect(existsSync(paths.spool)).toBe(false);
  });

  it('does not stop as idle while a session is live', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    expect(await client.request('daemon.stopIfIdle', {})).toBe(false);
    expect((await client.request('sessions.reopen', { sessionId: session.id })).id).toBe(
      session.id,
    );
  });

  it('does not stop as idle while a session that is not in the list yet starts', async () => {
    const start = client.request('sessions.create', { cwd: repo });
    const stop = client.request('daemon.stopIfIdle', {});
    expect(await stop).toBe(false);
    expect((await start).state).toBe('starting');
  });

  it('does not stop as idle while a session waits for the cleanup of its folder', async () => {
    const cleanup = Promise.withResolvers<void>();
    const cleaning = daemon.sessions['cleaning'];
    const folder = realpathSync(repo);
    cleaning.set(folder, cleanup.promise);
    const start = client.request('sessions.create', { cwd: repo });
    start.catch(() => {});
    expect(await client.request('daemon.stopIfIdle', {})).toBe(false);
    cleaning.delete(folder);
    cleanup.resolve();
    expect((await start).state).toBe('starting');
  });

  it('does not stop as idle while an ended session has a live shell', async () => {
    const { id: sessionId } = await client.request('sessions.create', { cwd: repo });
    await client.request('sessions.stop', { sessionId });
    const shell = await client.request('terminals.openShell', { sessionId });
    expect(await client.request('daemon.stopIfIdle', {})).toBe(false);
    await client.request('terminals.close', { terminalId: shell.id });
    await waitFor(() => !daemon.sessions['host'].isAlive(shell.id));
    expect(await client.request('daemon.stopIfIdle', {})).toBe(true);
    await daemon.stopped;
  });

  it('does not stop as idle while an ended session reopens', async () => {
    const { id: sessionId } = await client.request('sessions.create', { cwd: repo });
    await client.request('sessions.stop', { sessionId });
    const reopen = client.request('sessions.reopen', { sessionId });
    const stop = client.request('daemon.stopIfIdle', {});
    reopen.catch(() => {});
    expect(await stop).toBe(false);
    expect((await reopen).state).toBe('starting');
  });

  it('stops as idle after a reopen failed', async () => {
    await expect(client.request('sessions.reopen', { sessionId: 'none' })).rejects.toThrow();
    expect(await client.request('daemon.stopIfIdle', {})).toBe(true);
    await daemon.stopped;
  });

  it('refuses a session as soon as an idle stop begins', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    await client.request('sessions.stop', { sessionId: session.id });
    expect(daemon.sessions.beginStopIfIdle()).toBe(true);
    await expect(client.request('sessions.create', { cwd: repo })).rejects.toThrow(
      'sessionhub is stopping',
    );
  });

  it('opens no terminal while the daemon stops, and leaves the session for the next start', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    await client.request('sessions.stop', { sessionId: session.id });
    const before = daemon.sessions.get(session.id);
    daemon.sessions.beginStop();
    for (const open of ['terminals.openShell', 'sessions.reopen'] as const)
      await expect(client.request(open, { sessionId: session.id })).rejects.toThrow(
        'sessionhub is stopping',
      );
    expect(daemon.sessions.get(session.id)).toEqual(before);
    const terminals = await client.request('terminals.list', { sessionId: session.id });
    expect(terminals.filter((terminal) => terminal.alive)).toEqual([]);
  });

  it('resumes a session whose spooled end is older than the start', async () => {
    const { session } = await startSession();
    // The daemon that stopped killed the agent, so its end does not count.
    await restartDaemon(() =>
      writeFileSync(
        paths.spool,
        JSON.stringify(hookEvent('SessionEnd', {}, { sessionEnv: session.id })) + '\n',
      ),
    );
    await waitFor(() => !daemon.sessions.get(session.id).needsReopen);
    expect(daemon.sessions.get(session.id).state).not.toBe('ended');
  });

  it('ends a session whose spooled end is newer than the start', async () => {
    await restartDaemon(() => {}, { spoolDrainMs: 100 });
    const { session } = await startSession();
    writeFileSync(
      paths.spool,
      JSON.stringify(hookEvent('SessionEnd', {}, { sessionEnv: session.id })) + '\n',
    );
    await waitFor(() => daemon.sessions.get(session.id).state === 'ended');
  });

  it('reads the spool while it runs', async () => {
    await restartDaemon(() => {}, { spoolDrainMs: 100 });
    writeFileSync(
      paths.spool,
      JSON.stringify(hookEvent('SessionStart', { session_id: 'abc', cwd: repo })) + '\n',
    );
    await waitFor(() => daemon.store.listSessions().length === 1);
  });

  it('handles a hook event with an id once, and refuses one of another form', async () => {
    const event = hookEvent(
      'UserPromptSubmit',
      { session_id: 'abc', cwd: repo, prompt: 'Fix it' },
      { id: 'event-1' },
    );
    await client.request('hooks.event', event);
    await client.request('hooks.event', event);
    const [session] = daemon.store.listSessions();
    expect(
      daemon.store.activityOf([session!.id]).filter((entry) => entry.text === 'Fix it'),
    ).toHaveLength(1);
    await expect(
      client.request('hooks.event', { ...event, id: 'event-2', ancestors: ['1'] } as never),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('answers invalid, not internal, to a request without params', async () => {
    await expect(client.request('sessions.rename', null as never)).rejects.toMatchObject({
      code: 'invalid',
    });
  });

  it.skipIf(windowsLacks('file modes'))(
    'keeps its state folder private, also when they existed with wider permissions',
    async () => {
      await restartDaemon(() => chmodSync(paths.stateDir, 0o755));
      expect(statSync(paths.stateDir).mode & 0o777).toBe(0o700);
    },
  );

  it('closes the connection of a client that does not read its terminal output', async () => {
    const session = await client.request('sessions.create', { cwd: repo });
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    const slow = await connectRaw(paths);
    slow.pause();
    const closed = new Promise((resolve) => slow.once('close', resolve));
    slow.write(
      JSON.stringify({ id: 1, method: 'terminals.attach', params: { terminalId: terminal!.id } }) +
        '\n',
    );
    await waitFor(() => slow.readableLength > 0);
    const chunk = 'x'.repeat(1024 * 1024);
    for (let i = 0; i < 64; i++) daemon.host.emit('data', terminal!.id, chunk, i * chunk.length, 1);
    slow.resume();
    slow.on('data', () => {});
    await closed;
    expect(await client.request('hello', { client: 'test' })).toMatchObject({ pid: process.pid });
  });

  it.skipIf(windowsLacks('socket files'))(
    'starts over a socket file that a crashed daemon left behind',
    async () => {
      await restartDaemon(() => writeFileSync(paths.socket, ''));
      expect(await client.request('hello', { client: 'test' })).toMatchObject({ pid: process.pid });
    },
  );

  it('stops when a client asks it to, and leaves the process to its owner', async () => {
    await client.request('daemon.stop', {});
    await daemon.stopped;
    await expect(connectToDaemon(paths, 500)).rejects.toThrow();
  });
});
