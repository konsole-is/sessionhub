import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import type { Server, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { RequestFrame } from '@sessionhub/protocol';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolvePaths, shellQuote } from '@sessionhub/protocol/node';
import { listenAsDaemon } from '../../../../test/fake-daemon.ts';
import { timeouts } from '../../../../test/timeouts.ts';
import { writeProgram } from '../../../daemon/test/fake-program.ts';

const bin = fileURLToPath(new URL('../../bin/sessionhub.js', import.meta.url));

function isolatedEnv(): Record<string, string> {
  const home = mkdtempSync(join(tmpdir(), 'sessionhub-cli-'));
  return {
    PATH: process.env.PATH ?? '',
    HOME: home,
    USERPROFILE: home,
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    SESSIONHUB_RUNTIME_DIR: join(home, 'run'),
  };
}

/** `env` with a CLI command that runs the module code `before`, and then the CLI. */
function withCli(env: Record<string, string>, before: string): Record<string, string> {
  const script = join(env.HOME!, 'sessionhub.mjs');
  writeFileSync(script, `${before}\nawait import(${JSON.stringify(pathToFileURL(bin).href)});\n`);
  const command = { command: process.execPath, args: [script] };
  return { ...env, SESSIONHUB_CLI_COMMAND: JSON.stringify(command) };
}

/**
 * A socket server at the daemon's socket that answers each request with `null`, a given
 * result, an error, or never. It calls `onAnswer` after it writes each answer.
 */
async function fakeDaemon(
  env: Record<string, string>,
  answer:
    | ((frame: RequestFrame) => unknown)
    | 'result'
    | 'never'
    | { error: string }
    | { result: unknown },
  onAnswer: () => void = () => {},
): Promise<Server> {
  return listenAsDaemon(resolvePaths(env), (connection) => {
    let pending = '';
    connection.setEncoding('utf8');
    connection.on('data', (chunk: string) => {
      pending += chunk;
      let newline;
      while ((newline = pending.indexOf('\n')) !== -1) {
        const frame = JSON.parse(pending.slice(0, newline)) as RequestFrame;
        const { id } = frame;
        pending = pending.slice(newline + 1);
        const reply =
          typeof answer === 'function'
            ? { result: answer(frame) }
            : typeof answer !== 'object'
              ? { result: null }
              : 'error' in answer
                ? { error: { message: 'failed', code: answer.error } }
                : { result: answer.result };
        if (answer !== 'never') {
          connection.write(JSON.stringify({ id, ...reply }) + '\n');
          onAnswer();
        }
      }
    });
  });
}

/** Runs the hook without blocking this process, so that a server in it can answer. */
function runHook(env: Record<string, string>, input: string) {
  const child = spawn(process.execPath, [bin, 'hook', 'claude', 'Stop'], { env });
  child.stdin.end(input);
  return new Promise<{ status: number | null; exitedAt: number }>((resolve) =>
    child.on('exit', (status) => resolve({ status, exitedAt: Date.now() })),
  );
}

describe('sessionhub hook', () => {
  it('ends soon after the daemon answers', async () => {
    const env = isolatedEnv();
    let answeredAt = 0;
    const server = await fakeDaemon(env, 'result', () => (answeredAt = Date.now()));
    try {
      const { status, exitedAt } = await runHook(env, JSON.stringify({ session_id: 'abc' }));
      expect(status).toBe(0);
      expect(answeredAt).toBeGreaterThan(0);
      // Counted from the answer, so the start of the runtime on a slow machine does not
      // count. A hook that waited for its request timeout (1.5 s) would take longer.
      expect(exitedAt - answeredAt).toBeLessThan(1000);
    } finally {
      server.close();
    }
    expect(existsSync(resolvePaths(env).spool)).toBe(false);
  });

  it('prints the answer of the daemon for the agent to read', async () => {
    const env = isolatedEnv();
    const stdout = JSON.stringify({ decision: 'block', reason: 'Call report_status.' });
    const server = await fakeDaemon(env, { result: { stdout } });
    try {
      const child = spawn(process.execPath, [bin, 'hook', 'claude', 'Stop'], { env });
      child.stdin.end(JSON.stringify({ session_id: 'abc' }));
      let printed = '';
      child.stdout.on('data', (chunk: Buffer) => (printed += chunk.toString()));
      const status = await new Promise((done) => child.on('exit', done));
      expect(status).toBe(0);
      expect(printed).toBe(stdout);
    } finally {
      server.close();
    }
  });

  it('ends within a few seconds and spools the event with its id when the daemon never answers', async () => {
    const env = isolatedEnv();
    const server = await fakeDaemon(env, 'never');
    try {
      let connectedAt = 0;
      server.on('connection', () => (connectedAt = Date.now()));
      const { status, exitedAt } = await runHook(env, '{}');
      expect(status).toBe(0);
      expect(connectedAt).toBeGreaterThan(0);
      // Claude Code ends a hook after 5 s. The start of the runtime does not count here.
      expect(exitedAt - connectedAt).toBeLessThan(5000);
    } finally {
      server.close();
    }
    const [line] = readFileSync(resolvePaths(env).spool, 'utf8').trim().split('\n');
    expect(JSON.parse(line!)).toMatchObject({
      event: 'Stop',
      id: expect.any(String),
      ancestorNames: expect.any(Array),
    });
  });

  it('spools nothing when the daemon refuses the event, and spools an internal error', async () => {
    for (const [code, spooled] of [
      ['invalid', false],
      ['unknown_method', false],
      ['internal', true],
    ] as const) {
      const env = isolatedEnv();
      const server = await fakeDaemon(env, { error: code });
      try {
        expect((await runHook(env, '{}')).status).toBe(0);
      } finally {
        server.close();
      }
      expect(existsSync(resolvePaths(env).spool), code).toBe(spooled);
    }
  });

  it('ends in time and spools the event when the daemon accepts but never reads it', async () => {
    const env = isolatedEnv();
    const accepted: Socket[] = [];
    let connectedAt = 0;
    const server = await listenAsDaemon(resolvePaths(env), (connection) => {
      connectedAt = Date.now();
      connection.pause();
      accepted.push(connection);
    });
    try {
      const big = JSON.stringify({ big: 'x'.repeat(2_000_000) });
      const { status, exitedAt } = await runHook(env, big);
      expect(status).toBe(0);
      expect(connectedAt).toBeGreaterThan(0);
      expect(exitedAt - connectedAt).toBeLessThan(5000);
    } finally {
      for (const connection of accepted) connection.destroy();
      server.close();
    }
    expect(readFileSync(resolvePaths(env).spool, 'utf8')).toContain('"event":"Stop"');
  }, 10_000);

  it('spools nothing for JSON that is not an object', () => {
    const env = isolatedEnv();
    for (const input of ['null', '42', '[1]']) {
      const result = spawnSync(process.execPath, [bin, 'hook', 'claude', 'Stop'], {
        env,
        input,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
    }
    expect(existsSync(resolvePaths(env).spool)).toBe(false);
  });

  it('prints nothing, exits 0 and spools the event when the daemon does not run', () => {
    const env = { ...isolatedEnv(), SESSIONHUB_SESSION: 'session-1' };
    const result = spawnSync(process.execPath, [bin, 'hook', 'claude', 'Stop'], {
      env,
      input: JSON.stringify({ session_id: 'abc' }),
      encoding: 'utf8',
    });
    expect(result).toMatchObject({ status: 0, stdout: '', stderr: '' });
    const [line] = readFileSync(resolvePaths(env).spool, 'utf8').trim().split('\n');
    expect(JSON.parse(line!)).toMatchObject({
      agent: 'claude',
      event: 'Stop',
      sessionEnv: 'session-1',
      payload: { session_id: 'abc' },
    });
  });

  it('reports the Codex home independently of Claude settings', () => {
    const env = { ...isolatedEnv(), CODEX_HOME: '/codex', CLAUDE_CONFIG_DIR: '/claude' };
    const result = spawnSync(process.execPath, [bin, 'hook', 'codex', 'SessionStart'], {
      env,
      input: '{}',
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(readFileSync(resolvePaths(env).spool, 'utf8'))).toMatchObject({
      agent: 'codex',
      configDir: '/codex',
    });
  });

  it('exits 0 on input that is not JSON', () => {
    const result = spawnSync(process.execPath, [bin, 'hook', 'claude', 'Stop'], {
      env: isolatedEnv(),
      input: 'not json',
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
  });
});

describe('sessionhub mcp', () => {
  it('lists the sessionhub tools with instructions for the agent', async () => {
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [bin, 'mcp'],
        env: isolatedEnv(),
      }),
    );
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        'add_artifact',
        'ask_owner',
        'assess_review',
        'clarify_design',
        'comment_on_decision',
        'declare_workspace',
        'end_turn',
        'explain_changes',
        'link_tests',
        'name_session',
        'propose_correction',
        'propose_decision',
        'propose_plan_change',
        'propose_review_comments',
        'propose_theme',
        'publish_project',
        'read_change',
        'read_decision',
        'read_design',
        'read_explanations',
        'read_project',
        'read_status',
        'read_step',
        'read_theme',
        'reply_to_comment',
        'report_coverage',
        'report_status',
        'resolve_owner_question',
        'revise_decision',
        'search_project',
        'send_to_session',
        'share_project_file',
        'show_artifacts',
        'spawn_session',
        'spawn_sibling_session',
        'update_review_comment',
      ]);
      const sibling = tools.find((tool) => tool.name === 'spawn_sibling_session')!;
      expect(sibling.inputSchema.required).toContain('placement');
      expect(sibling.inputSchema.properties?.placement).toMatchObject({ enum: ['parent', 'root'] });
      // The agent sees each kind of plan change in the schema of the tool.
      const propose = tools.find((tool) => tool.name === 'propose_plan_change')!;
      for (const kind of ['summary', 'add', 'rename', 'move', 'assign', 'remove'])
        expect(JSON.stringify(propose.inputSchema)).toContain(`"${kind}"`);
      expect(client.getInstructions()).toContain('reply_to_comment');
      expect(client.getInstructions()).toContain('call read_status, then report_status');
      expect(client.getInstructions()).toContain('End every turn with end_turn');
    } finally {
      await client.close();
    }
  });
});

describe('sessionhub daemon', () => {
  it.runIf(process.platform === 'win32')(
    'waits for the daemon to release the database before reporting a stop',
    () => {
      const env = isolatedEnv();
      const closed = join(env.HOME!, 'closed');
      const cliEnv = withCli(
        env,
        `import { DatabaseSync } from 'node:sqlite';
        import { writeFileSync } from 'node:fs';
        const close = DatabaseSync.prototype.close;
        DatabaseSync.prototype.close = function () {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200);
          close.call(this);
          writeFileSync(${JSON.stringify(closed)}, '');
        };`,
      );
      const cli = (action: string) =>
        spawnSync(process.execPath, [bin, 'daemon', action], { env: cliEnv, timeout: 20_000 });
      try {
        expect(cli('start').status).toBe(0);
      } finally {
        expect(cli('stop').status).toBe(0);
      }
      expect(existsSync(closed)).toBe(true);
      rmSync(resolvePaths(env).stateDir, { recursive: true });
    },
  );

  it.runIf(process.platform === 'win32')(
    'fails when the pipe closes but the daemon stays alive',
    async () => {
      const env = isolatedEnv();
      const server = await fakeDaemon(env, ({ method }) => {
        if (method === 'hello') return { version: '0.1.0', pid: process.pid, features: [] };
        server.close();
        return null;
      });
      try {
        const child = spawn(process.execPath, [bin, 'daemon', 'stop'], { env, timeout: 20_000 });
        let error = '';
        child.stderr.on('data', (chunk: Buffer) => (error += chunk.toString()));
        expect(await new Promise((resolve) => child.on('close', resolve))).toBe(1);
        expect(error).toContain('The daemon did not stop.');
      } finally {
        if (server.listening) server.close();
      }
    },
  );

  it('starts one daemon, reports a failed request in one line, and stops', () => {
    const env = isolatedEnv();
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, [bin, ...args], { env, encoding: 'utf8', timeout: 20_000 });
    try {
      expect(cli('daemon', 'start')).toMatchObject({ status: 0, stdout: 'Started the daemon.\n' });
      expect(cli('daemon', 'status').status).toBe(0);
      expect(cli('open', env.HOME!, '--agent', 'missing')).toMatchObject({
        status: 1,
        stderr: 'sessionhub: no agent named missing in the configuration\n',
      });
    } finally {
      expect(cli('daemon', 'stop').status).toBe(0);
    }
    expect(cli('daemon', 'status').status).toBe(1);
    expect(readFileSync(resolvePaths(env).log, 'utf8')).not.toContain('could not start');
  });

  it('brings the default look back when no daemon runs, and keeps the other settings', () => {
    const env = isolatedEnv();
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, [bin, ...args], { env, encoding: 'utf8', timeout: 20_000 });
    const paths = resolvePaths(env);
    mkdirSync(paths.configDir, { recursive: true });
    const theme = { use: 'daylight', animations: false };
    writeFileSync(paths.config, JSON.stringify({ defaultAgent: 'codex', theme }));
    try {
      expect(cli('daemon', 'status').status).toBe(1);
      expect(cli('theme', 'reset')).toMatchObject({
        status: 0,
        stdout: 'sessionhub uses the theme Midnight again.\n',
      });
      expect(JSON.parse(readFileSync(paths.config, 'utf8'))).toMatchObject({
        defaultAgent: 'codex',
        theme: { use: 'midnight', animations: false },
      });
    } finally {
      expect(cli('daemon', 'stop').status).toBe(0);
    }
  });

  it('reports a CLI command that cannot run, without waiting for the full timeout', () => {
    const env: Record<string, string> = {
      ...isolatedEnv(),
      SESSIONHUB_CLI: '/nonexistent/sessionhub',
    };
    const started = Date.now();
    const result = spawnSync(process.execPath, [bin, 'open', env.HOME!], {
      env,
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('could not run /nonexistent/sessionhub');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('keeps waiting when the started process ends but another daemon comes up', () => {
    const env = isolatedEnv();
    // A CLI command that ends at once and leaves a daemon starting in the background,
    // as when a second start loses the race to a first one.
    const cliEnv = withCli(
      env,
      `import { spawn } from 'node:child_process';
      if (process.argv[2] !== 'later') {
        const args = [process.argv[1], 'later', ...process.argv.slice(2)];
        spawn(process.execPath, args, { detached: true, stdio: 'ignore', windowsHide: true });
        process.exit(3);
      }
      process.argv.splice(2, 1);
      await new Promise((resolve) => setTimeout(resolve, 1000));`,
    );
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, [bin, ...args], {
        env: cliEnv,
        encoding: 'utf8',
        timeout: 20_000,
      });
    try {
      expect(cli('daemon', 'start')).toMatchObject({ status: 0, stdout: 'Started the daemon.\n' });
    } finally {
      cli('daemon', 'stop');
    }
  });

  it('spawns one daemon when several starters race, and ignores a lock of a dead process', async () => {
    const env = isolatedEnv();
    const starts = join(env.HOME!, 'starts.log');
    const cliEnv = withCli(
      env,
      `import { appendFileSync } from 'node:fs';
      appendFileSync(${JSON.stringify(starts)}, 'start\\n');`,
    );
    const lock = join(resolvePaths(cliEnv).log, '..', 'daemon-start.lock');
    mkdirSync(join(lock, '..'), { recursive: true });
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], {
      encoding: 'utf8',
    }).stdout;
    writeFileSync(lock, dead);
    const start = () =>
      new Promise<number | null>((resolve) =>
        spawn(process.execPath, [bin, 'daemon', 'start'], { env: cliEnv }).on('exit', resolve),
      );
    try {
      expect(await Promise.all([start(), start(), start(), start()])).toEqual([0, 0, 0, 0]);
      expect(readFileSync(starts, 'utf8')).toBe('start\n');
      expect(existsSync(lock)).toBe(false);
    } finally {
      spawnSync(process.execPath, [bin, 'daemon', 'stop'], { env: cliEnv, timeout: 20_000 });
    }
  }, 30_000);

  it('keeps the CLI command variables out of the terminals of the daemon', async () => {
    const env = isolatedEnv();
    const dump = join(env.HOME!, 'env.txt');
    mkdirSync(join(env.HOME!, '.config', 'sessionhub'), { recursive: true });
    writeFileSync(
      join(env.HOME!, '.config', 'sessionhub', 'config.json'),
      JSON.stringify({
        agents: { dump: { command: `env > '${dump}'`, resume: null } },
        hosts: { github: { enabled: false } },
      }),
    );
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, [bin, ...args], { env, encoding: 'utf8', timeout: 20_000 });
    try {
      expect(cli('open', env.HOME!, '--agent', 'dump').status).toBe(0);
      await vi.waitFor(() => expect(readFileSync(dump, 'utf8')).toContain('HOME='), {
        timeout: 10_000,
      });
    } finally {
      cli('daemon', 'stop');
    }
    expect(readFileSync(dump, 'utf8')).not.toMatch(/^SESSIONHUB_CLI/m);
  });

  it('installs, repairs and removes Codex without touching Claude', () => {
    const env = isolatedEnv();
    const dir = join(env.HOME!, 'codex-home');
    env.CODEX_HOME = dir;
    const fakeBin = join(env.HOME!, 'bin');
    mkdirSync(fakeBin);
    writeFileSync(join(fakeBin, 'codex'), '#!/bin/sh\necho codex-cli 0.178.0\n', { mode: 0o755 });
    env.PATH = `${fakeBin}:${env.PATH}`;
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, [bin, ...args], { env, encoding: 'utf8', timeout: 20_000 });
    try {
      expect(cli('install', 'codex')).toMatchObject({
        status: 0,
        stdout: expect.stringContaining('/hooks'),
      });
      const hooks = join(dir, 'hooks.json');
      writeFileSync(hooks, '{}');
      expect(cli('install', '--agent', 'codex').status).toBe(0);
      expect(readFileSync(hooks, 'utf8')).toContain('SessionStart');
      expect(cli('uninstall', '--agent', 'codex').status).toBe(0);
      expect(readFileSync(hooks, 'utf8')).not.toContain('sessionhub');
      expect(existsSync(join(env.HOME!, '.claude'))).toBe(false);
    } finally {
      cli('daemon', 'stop');
    }
  });

  it(
    'connects, checks, repairs and removes Gemini with a separate sign-in hint',
    () => {
      const env = isolatedEnv();
      const dir = join(env.HOME!, '.gemini', 'config');
      const fakeBin = join(env.HOME!, 'bin');
      mkdirSync(fakeBin);
      writeProgram(fakeBin, 'agy', 'exit 1');
      env.PATH = fakeBin + delimiter + env.PATH;
      const cli = (...args: string[]) =>
        spawnSync(process.execPath, [bin, ...args], { env, encoding: 'utf8', timeout: 20_000 });
      const install = (...args: string[]) => cli('install', '--agent', 'gemini', ...args);
      try {
        expect(install()).toMatchObject({
          status: 0,
          stdout: expect.stringContaining('agy login'),
        });
        const work = join(env.HOME!, 'work home');
        const variable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
        const other = install('--config-dir', join(work, '.gemini', 'config'));
        expect(other.status).toBe(0);
        expect(other.stdout).toContain(`${variable} set to “${work}”`);
        const hooks = join(dir, 'hooks.json');
        writeFileSync(hooks, '{}');
        expect(install('--status')).toMatchObject({
          status: 1,
          stdout: expect.stringContaining('hooks no'),
        });
        expect(install().status).toBe(0);
        expect(install('--status')).toMatchObject({
          status: 0,
          stdout: expect.stringContaining('Gemini ' + dir),
        });
        expect(cli('uninstall', '--agent', 'gemini').status).toBe(0);
        expect(JSON.parse(readFileSync(hooks, 'utf8'))).toEqual({});
        expect(existsSync(join(env.HOME!, '.claude'))).toBe(false);
        expect(existsSync(join(env.HOME!, '.agents'))).toBe(false);
      } finally {
        cli('daemon', 'stop');
      }
    },
    timeouts.testTimeout ?? 30_000,
  );

  it('checks both homes independently without installing anything', () => {
    const env = isolatedEnv();
    env.CODEX_HOME = join(env.HOME!, 'codex-home');
    env.CLAUDE_CONFIG_DIR = join(env.HOME!, 'claude-home');
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, [bin, ...args], { env, encoding: 'utf8', timeout: 20_000 });
    try {
      const result = cli('install', '--agent', 'both', '--status');
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(`Claude ${env.CLAUDE_CONFIG_DIR}`);
      expect(result.stdout).toContain(`Codex ${env.CODEX_HOME}`);
      expect(result.stdout).not.toContain('Gemini');
      expect(existsSync(env.CODEX_HOME)).toBe(false);
      expect(existsSync(env.CLAUDE_CONFIG_DIR)).toBe(false);
    } finally {
      cli('daemon', 'stop');
    }
  });

  it('installs into a relative --config-dir below the folder where it runs', () => {
    const env = isolatedEnv();
    const fakeBin = join(env.HOME!, 'bin');
    mkdirSync(fakeBin);
    writeProgram(fakeBin, 'claude', 'exit 0');
    env.PATH = `${fakeBin}${delimiter}${env.PATH}`;
    const work = join(env.HOME!, 'work');
    mkdirSync(work);
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, [bin, ...args], {
        env,
        cwd: work,
        encoding: 'utf8',
        timeout: 20_000,
      });
    try {
      cli('install', '--config-dir', './claude-config');
      expect(existsSync(join(work, 'claude-config', 'settings.json'))).toBe(true);
    } finally {
      cli('daemon', 'stop');
    }
  });
});

describe('interactive integration setup', () => {
  const codex = { agent: 'codex', configDir: '/custom', hooks: true, mcp: true, skills: true };

  async function interactive(
    args: string[],
    input: string,
    statuses: unknown[],
    agents: string[] = [],
    tty = true,
  ) {
    const env = isolatedEnv();
    env.PATH = env.HOME!;
    const extension = process.platform === 'win32' ? '.exe' : '';
    for (const agent of agents)
      writeFileSync(join(env.HOME!, agent + extension), '', { mode: 0o755 });
    const requests: RequestFrame[] = [];
    const server = await fakeDaemon(env, (frame) => {
      requests.push(frame);
      if (frame.method === 'install.status') return statuses;
      if (frame.method === 'sessions.create') return { title: 'test', cwd: env.HOME };
      return codex;
    });
    try {
      const child = spawn(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
        for (const stream of [process.stdin, process.stdout, process.stderr]) stream.isTTY = ${tty};
        await import(${JSON.stringify(pathToFileURL(bin).href)});
      `,
          'sessionhub',
          ...args,
        ],
        { env, timeout: 5000 },
      );
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.stdin.end(input);
      const code = await new Promise((resolve) => child.on('close', resolve));
      return { code, stderr, requests: requests.map(({ method, params }) => ({ method, params })) };
    } finally {
      server.close();
    }
  }

  it('keeps the Claude default in scripts even if only Codex is detected', async () => {
    const result = await interactive(['install'], '', [], ['codex'], false);
    expect(result.code).toBe(0);
    expect(result.requests).toEqual([
      { method: 'install.run', params: { configDir: '~/.claude' } },
    ]);
  });

  it('opens from a script without a setup check', async () => {
    const result = await interactive(['open'], '', [], [], false);
    expect(result.code).toBe(0);
    expect(result.requests.map((r) => r.method)).toEqual(['sessions.create']);
  });

  it('offers Gemini for agy and keeps both limited to Claude and Codex', async () => {
    const gemini = { ...codex, agent: 'gemini' };
    const selected = await interactive(['install'], 'yes\n', [gemini], ['agy']);
    expect(selected.requests.at(-1)).toEqual({
      method: 'install.run',
      params: { agent: 'gemini', configDir: '~/.gemini/config' },
    });
    const both = await interactive(['install'], 'both\n', [codex], ['agy', 'claude', 'codex']);
    expect(both.stderr).toContain('Gemini');
    expect(both.requests.filter((r) => r.method === 'install.run').map((r) => r.params)).toEqual([
      { configDir: '~/.claude' },
      { agent: 'codex', configDir: '~/.codex' },
    ]);
  });

  it('refuses Gemini setup with a daemon that ignores the agent', async () => {
    const result = await interactive(['install', '--agent', 'gemini'], '', [
      { configDir: '~/.gemini/config' },
    ]);
    expect(result.code).toBe(1);
    expect(result.requests.map((r) => r.method)).toEqual(['install.status']);
  });

  it('offers both detected agents and honors a single choice', async () => {
    const result = await interactive(['install'], 'codex\n', [codex], ['claude', 'codex']);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('both');
    expect(result.requests).toEqual([
      { method: 'install.status', params: { agent: 'codex', configDir: '~/.codex' } },
      { method: 'install.run', params: { agent: 'codex', configDir: '~/.codex' } },
    ]);
  });

  it('asks before installing the only available agent', async () => {
    const result = await interactive(['install'], 'yes\n', [codex], ['codex']);
    expect(result.code).toBe(0);
    expect(result.requests.at(-1)).toMatchObject({
      method: 'install.run',
      params: { agent: 'codex' },
    });
  });

  it.each(['', '\n', 'no\n', 'invalid\n'])('does not install on %j', async (input) => {
    const result = await interactive(['install'], input, [codex], ['codex']);
    expect(result.code).toBe(1);
    expect(result.requests).toEqual([]);
  });

  it('gives manual instructions when neither agent is available', async () => {
    const result = await interactive(['install'], 'yes\n', []);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('--agent');
    expect(result.requests).toEqual([]);
  });

  it('repairs the selected profile home before opening', async () => {
    const result = await interactive(['open', '--agent', 'work'], 'install\n', [
      { ...codex, skills: false },
    ]);
    expect(result.code).toBe(0);
    expect(result.requests).toEqual([
      { method: 'install.status', params: { profile: 'work' } },
      { method: 'install.run', params: { agent: 'codex', configDir: codex.configDir } },
      { method: 'sessions.create', params: { agent: 'work', cwd: process.cwd() } },
    ]);
  });

  it('cancels the default session on empty input', async () => {
    const result = await interactive(['open'], '\n', [{ ...codex, agent: 'claude', hooks: false }]);
    expect(result.requests).toEqual([{ method: 'install.status', params: { profile: '' } }]);
  });

  it.each([
    { statuses: [codex], input: '' },
    { statuses: [], input: '' },
    { statuses: [{ configDir: '/old', hooks: false, mcp: false }], input: 'install\n' },
    { statuses: [{ ...codex, hooks: false }], input: 'skip\n' },
    { statuses: [{ ...codex, configDir: '', hooks: false }], input: 'skip\n' },
  ])('opens without writes for $statuses and input $input', async ({ statuses, input }) => {
    const result = await interactive(['open'], input, statuses);
    expect(result.code).toBe(0);
    expect(result.requests.map((r) => r.method)).toEqual(['install.status', 'sessions.create']);
  });
});

describe('sessionhub uninstall', () => {
  it('removes the hooks and the skill from a relative --config-dir, without a daemon', () => {
    const env = isolatedEnv();
    const dir = join(env.HOME!, 'claude-config');
    mkdirSync(join(dir, 'skills', 'sessionhub'), { recursive: true });
    writeFileSync(join(dir, 'skills', 'sessionhub', 'SKILL.md'), 'skill');
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({
        hooks: { Stop: [{ hooks: [{ type: 'command', command: 'sessionhub hook claude Stop' }] }] },
      }),
    );
    const result = spawnSync(
      process.execPath,
      [bin, 'uninstall', '--config-dir', 'claude-config'],
      {
        env,
        cwd: env.HOME,
        encoding: 'utf8',
        timeout: 20_000,
      },
    );
    // The CLI resolves the folder from its working folder, which is a real path on macOS.
    const real = join(realpathSync(env.HOME!), 'claude-config');
    expect(result).toMatchObject({
      status: 0,
      stdout: `Removed from ${real}: the hooks, the skill.\n`,
    });
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))).toEqual({});
    expect(existsSync(join(dir, 'skills', 'sessionhub'))).toBe(false);
    expect(existsSync(resolvePaths(env).socket)).toBe(false);
  });
});

describe('sessionhub uninstall, with nothing or with no claude', () => {
  it('says so when there is nothing to remove, or the folder does not exist', () => {
    const env = isolatedEnv();
    const dir = join(env.HOME!, 'empty-config');
    mkdirSync(dir);
    const run = (folder: string) =>
      spawnSync(process.execPath, [bin, 'uninstall', '--config-dir', folder], {
        env,
        encoding: 'utf8',
        timeout: 20_000,
      });
    expect(run(dir)).toMatchObject({ status: 0, stdout: `Nothing to remove in ${dir}.\n` });
    expect(run(join(dir, 'gone'))).toMatchObject({
      status: 1,
      stderr: `sessionhub: ${join(dir, 'gone')} does not exist. Nothing to remove.\n`,
    });
  });

  it('exits 0 and prints the command that removes the MCP server when claude is not found', () => {
    const env: Record<string, string> = { ...isolatedEnv(), PATH: '/nonexistent' };
    const dir = join(env.HOME!, 'claude-config');
    mkdirSync(dir);
    writeFileSync(
      join(dir, '.claude.json'),
      JSON.stringify({ mcpServers: { sessionhub: { command: 'sessionhub', args: ['mcp'] } } }),
    );
    const result = spawnSync(process.execPath, [bin, 'uninstall', '--config-dir', dir], {
      env,
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`Nothing else to remove in ${dir}.\n`);
    expect(result.stderr).toBe(
      `sessionhub: claude was not found, so the MCP server is still registered in ${join(dir, '.claude.json')}. To remove it, run:\n  CLAUDE_CONFIG_DIR=${shellQuote(dir)} claude mcp remove --scope user sessionhub\n`,
    );
  });
});

describe('sessionhub uninstall, when claude mcp remove fails', () => {
  it('prints what it removed, then the error, and exits 1', () => {
    const env = isolatedEnv();
    const fakeBin = join(env.HOME!, 'bin');
    mkdirSync(fakeBin);
    writeProgram(fakeBin, 'claude', 'echo refused >&2\nexit 1');
    env.PATH = `${fakeBin}${delimiter}${env.PATH}`;
    const dir = join(env.HOME!, 'claude-config');
    mkdirSync(join(dir, 'skills', 'sessionhub'), { recursive: true });
    writeFileSync(
      join(dir, '.claude.json'),
      JSON.stringify({ mcpServers: { sessionhub: { command: 'sessionhub', args: ['mcp'] } } }),
    );
    const result = spawnSync(process.execPath, [bin, 'uninstall', '--config-dir', dir], {
      env,
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe(`Removed from ${dir}: the skill.\n`);
    expect(result.stderr).toContain('sessionhub: claude mcp remove failed:');
    expect(result.stderr).toContain(`still registered in ${join(dir, '.claude.json')}`);
  });
});

describe('sessionhub', () => {
  it('prints the usage for an unknown command and exits 2', () => {
    const result = spawnSync(process.execPath, [bin, 'frobnicate'], {
      env: isolatedEnv(),
      encoding: 'utf8',
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Unknown command: frobnicate');
  });
});
