import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  availableAgents,
  cliCommandFromEnv,
  daemonEnv,
  isPipe,
  macProcessIds,
  macProcessInfo,
  resolvePaths,
  shellQuote,
} from './node.ts';

it.runIf(process.platform === 'darwin')(
  'reads the macOS parent and process start in microseconds',
  () => {
    const info = macProcessInfo(process.pid);
    expect(info?.ppid).toBe(process.ppid);
    const started = Number(info?.started) / 1000;
    expect(started).toBeGreaterThan(Date.now() - process.uptime() * 1000 - 10_000);
    expect(started).toBeLessThanOrEqual(Date.now() + 1);
  },
);

it.runIf(process.platform === 'darwin')(
  'lists this process, its parent and a child that just started on macOS',
  async () => {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()']);
    try {
      await once(child, 'spawn');
      const ids = macProcessIds();
      expect(ids).toEqual(expect.arrayContaining([process.pid, process.ppid, child.pid]));
      expect(new Set(ids).size).toBe(ids.length);
      expect(macProcessInfo(child.pid!)).toMatchObject({ ppid: process.pid, zombie: false });
    } finally {
      child.kill();
    }
  },
);

describe('resolvePaths', () => {
  it('uses each SESSIONHUB_*_DIR folder as it is given', () => {
    const paths = resolvePaths({
      HOME: '/home/test',
      SESSIONHUB_RUNTIME_DIR: '/tmp/run',
      SESSIONHUB_STATE_DIR: '/tmp/state',
      SESSIONHUB_CONFIG_DIR: '/tmp/config',
    });
    expect(paths).toMatchObject({
      runtimeDir: '/tmp/run',
      database: join('/tmp/state/sessionhub.db'),
      config: join('/tmp/config/config.json'),
    });
  });

  it('adds a sessionhub folder below the XDG folders', () => {
    const paths = resolvePaths({ HOME: '/home/test', XDG_RUNTIME_DIR: '/run/user/1000' });
    expect(paths).toMatchObject({
      runtimeDir: join('/run/user/1000/sessionhub'),
      database: join('/home/test/.local/state/sessionhub/sessionhub.db'),
      config: join('/home/test/.config/sessionhub/config.json'),
    });
  });

  it('puts the socket file into the runtime folder on Linux and macOS', () => {
    for (const platform of ['linux', 'darwin'] as const)
      expect(resolvePaths({ SESSIONHUB_RUNTIME_DIR: '/tmp/run' }, platform).socket).toBe(
        join('/tmp/run', 'daemon.sock'),
      );
  });
});

describe('resolvePaths on Windows', () => {
  const PIPE = /^\\\\\.\\pipe\\sessionhub-[0-9a-f]{32}$/;
  const newFolder = () => mkdtempSync(join(tmpdir(), 'sessionhub-pipe-'));
  const socketOf = (stateDir: string) =>
    resolvePaths({ SESSIONHUB_STATE_DIR: stateDir }, 'win32').socket;

  it('gives each state folder a named pipe of its own, and the same one each time', () => {
    const dir = newFolder();
    const socket = socketOf(dir);
    expect(socket).toMatch(PIPE);
    expect(isPipe(socket)).toBe(true);
    expect(socketOf(dir)).toBe(socket);
    expect(socketOf(newFolder())).not.toBe(socket);
    expect(readdirSync(dir)).toEqual(['pipe-key']);
  });

  it('keeps the key out of the name, which all users of the computer can list', () => {
    const { socket, socketKey } = resolvePaths({ SESSIONHUB_STATE_DIR: newFolder() }, 'win32');
    expect(socketKey).toMatch(/^[0-9a-f]{64}$/);
    for (let start = 0; start + 8 <= socketKey!.length; start++)
      expect(socket).not.toContain(socketKey!.slice(start, start + 8));
  });

  it('writes nothing before the socket is read', () => {
    const dir = newFolder();
    expect(resolvePaths({ SESSIONHUB_STATE_DIR: dir }, 'win32').stateDir).toBe(dir);
    expect(readdirSync(dir)).toEqual([]);
  });

  it.each([
    ['in a new state folder', false],
    ['when the file is damaged', true],
  ])('gives processes that start together one name %s', async (_case, damaged) => {
    const dir = join(newFolder(), 'state');
    if (damaged) {
      mkdirSync(dir);
      writeFileSync(join(dir, 'pipe-key'), '');
    }
    const module = new URL('./node.ts', import.meta.url).href;
    const script = `const { resolvePaths } = await import(${JSON.stringify(module)});
      console.log(resolvePaths({ SESSIONHUB_STATE_DIR: process.argv[1] }, 'win32').socket);`;
    const runs = await Promise.all(
      Array.from({ length: 6 }, () =>
        promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, dir], {
          cwd: fileURLToPath(new URL('.', import.meta.url)),
        }),
      ),
    );
    const names = new Set(runs.map(({ stdout }) => stdout.trim()));
    expect(names.size).toBe(1);
    expect([...names][0]).toMatch(PIPE);
  });

  it('leaves a damaged file as it is, and keeps the name in the next one', () => {
    const dir = newFolder();
    writeFileSync(join(dir, 'pipe-key'), 'broken');
    expect(socketOf(dir)).toMatch(PIPE);
    expect(socketOf(dir)).toBe(socketOf(dir));
    expect(readFileSync(join(dir, 'pipe-key'), 'utf8')).toBe('broken');
    expect(readdirSync(dir)).toEqual(['pipe-key', 'pipe-key-2']);
  });

  it('takes the home folder from USERPROFILE, because Git Bash changes HOME', () => {
    const paths = resolvePaths({ HOME: '/h', USERPROFILE: '/users/jon' }, 'win32');
    expect(paths.configDir).toBe(join('/users/jon/.config/sessionhub'));
  });
});

describe('daemonEnv', () => {
  it('drops the variables of an agent session and of Electron, and keeps owner settings', () => {
    const env = daemonEnv({
      PATH: '/usr/bin',
      HOME: '/home/test',
      CLAUDE_CODE_EXECPATH: '/opt/claude',
      CLAUDE_CODE_CHILD_NOTES_DIR: '/tmp/notes',
      CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS: '1',
      CLAUDE_PROJECT_DIR: '/home/test/widgets-api',
      SESSIONHUB_SESSION: 'session-1',
      SESSIONHUB_PROMPT: 'Fix the restore.',
      SESSIONHUB_MODEL: 'sonnet',
      ELECTRON_RUN_AS_NODE: '1',
      CLAUDE_CONFIG_DIR: '/home/test/.claude-work',
      CLAUDE_CODE_USE_BEDROCK: '1',
    });
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/test',
      CLAUDE_CONFIG_DIR: '/home/test/.claude-work',
      CLAUDE_CODE_USE_BEDROCK: '1',
    });
  });

  it('keeps CLAUDE_CONFIG_DIR when the starting process runs inside Claude Code', () => {
    const env = daemonEnv({
      PATH: '/usr/bin',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CONFIG_DIR: '/home/test/.claude-work',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000',
    });
    expect(env).toEqual({
      PATH: '/usr/bin',
      CLAUDE_CONFIG_DIR: '/home/test/.claude-work',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000',
    });
  });
});

describe('daemonEnv and the launch of a source run', () => {
  it('drops the variables that pnpm, electron-vite and Electron set for the app', () => {
    const env = daemonEnv({
      PATH: '/usr/bin',
      NODE_ENV: 'production',
      NODE_ENV_ELECTRON_VITE: 'production',
      ELECTRON_CLI_ARGS: '[]',
      ELECTRON_EXEC_PATH: '/home/test/widgets-api/node_modules/electron/dist/electron',
      ELECTRON_MAJOR_VER: '45',
      CHROME_DESKTOP: 'sessionhub-app.desktop',
      INIT_CWD: '/home/test/widgets-api',
      PNPM_PACKAGE_NAME: '@sessionhub/desktop',
      npm_command: 'exec',
      npm_config_user_agent: 'pnpm/12.16.1',
    });
    expect(env).toEqual({ PATH: '/usr/bin' });
  });

  it('keeps a NODE_ENV that the owner set, when electron-vite did not start the app', () => {
    expect(daemonEnv({ PATH: '/usr/bin', NODE_ENV: 'development' })).toEqual({
      PATH: '/usr/bin',
      NODE_ENV: 'development',
    });
  });
});

describe('cliCommandFromEnv', () => {
  it('reads the command and its arguments from SESSIONHUB_CLI_COMMAND', () => {
    const command = { command: '/usr/bin/node', args: ['/opt/my apps/sessionhub.js'] };
    expect(cliCommandFromEnv({ SESSIONHUB_CLI_COMMAND: JSON.stringify(command) })).toEqual(command);
  });

  it('reads the variables of the command, and refuses one that is not a text', () => {
    const command = { command: 'C:\\app\\sessionhub.exe', args: ['C:\\app\\cli.js'] };
    const withEnv = (env: unknown) =>
      cliCommandFromEnv({ SESSIONHUB_CLI_COMMAND: JSON.stringify({ ...command, env }) });
    expect(withEnv({ ELECTRON_RUN_AS_NODE: '1' })).toEqual({
      ...command,
      env: { ELECTRON_RUN_AS_NODE: '1' },
    });
    expect(withEnv({ ELECTRON_RUN_AS_NODE: 1 })).toBeNull();
    expect(withEnv(null)).toBeNull();
  });

  it('falls back to the launcher path in SESSIONHUB_CLI', () => {
    expect(
      cliCommandFromEnv({
        SESSIONHUB_CLI_COMMAND: 'not json',
        SESSIONHUB_CLI: '/opt/bin/sessionhub',
      }),
    ).toEqual({ command: '/opt/bin/sessionhub', args: [] });
  });

  it('is null when neither is set', () => {
    expect(cliCommandFromEnv({})).toBeNull();
  });
});

describe('shellQuote', () => {
  it('leaves a plain word as it is and quotes the rest as one word', () => {
    expect(shellQuote('/opt/sessionhub/bin/sessionhub')).toBe('/opt/sessionhub/bin/sessionhub');
    expect(shellQuote('/Applications/My Apps/x')).toBe("'/Applications/My Apps/x'");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
    expect(shellQuote('')).toBe("''");
  });
});

it('finds Antigravity in a quoted Windows PATH entry with spaces', () => {
  const dir = mkdtempSync(join(tmpdir(), 'Antigravity CLI '));
  writeFileSync(join(dir, 'agy.exe'), '', { mode: 0o700 });
  expect(availableAgents({ Path: ';"";"' + dir + '";' }, 'win32')).toEqual(['gemini']);
});

it('keeps a quoted semicolon in a Windows agent directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'Antigravity; CLI '));
  writeFileSync(join(dir, 'agy.exe'), '', { mode: 0o700 });
  expect(availableAgents({ Path: '"' + dir + '";' }, 'win32')).toEqual(['gemini']);
});

it('matches the case of the Windows search path used for launch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'Antigravity '));
  writeFileSync(join(dir, 'agy.exe'), '', { mode: 0o700 });
  expect(availableAgents({ path: dir }, 'win32')).toEqual(['gemini']);
  expect(availableAgents({ Path: dir, PATH: '' }, 'win32')).toEqual([]);
});

it.skipIf(process.platform === 'win32')('keeps literal quotes in Unix PATH entries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'Antigravity CLI '));
  writeFileSync(join(dir, 'agy'), '', { mode: 0o700 });
  expect(availableAgents({ PATH: '"' + dir + '"' })).toEqual([]);
});

it.runIf(process.platform === 'win32')('detects Windows launchers on PATH', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sessionhub-path-'));
  writeFileSync(join(dir, 'codex.cmd'), '');
  writeFileSync(join(dir, 'claude.exe'), '');
  expect(availableAgents({ PATH: dir })).toEqual(['claude', 'codex']);
});

it.skipIf(process.platform === 'win32')(
  'detects executable agent files on PATH without invoking them',
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'sessionhub-path-'));
    const other = join(dir, 'claude');
    mkdirSync(other);
    writeFileSync(join(dir, 'codex'), '#!/bin/sh\nexit 1\n', { mode: 0o600 });
    expect(availableAgents({ PATH: dir })).toEqual([]);
    chmodSync(join(dir, 'codex'), 0o700);
    expect(availableAgents({ PATH: dir })).toEqual(['codex']);
    symlinkSync(join(dir, 'codex'), join(other, 'claude'));
    expect(availableAgents({ PATH: [dir, other, dir].join(':') })).toEqual(['claude', 'codex']);
    expect(availableAgents({})).toEqual([]);
  },
);
