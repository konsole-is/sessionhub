import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { availableAgents, cliCommandFromEnv, daemonEnv, resolvePaths, shellQuote } from './node.ts';

describe('resolvePaths', () => {
  it('uses each SESSIONHUB_*_DIR folder as it is given', () => {
    const paths = resolvePaths({
      HOME: '/home/test',
      SESSIONHUB_RUNTIME_DIR: '/tmp/run',
      SESSIONHUB_STATE_DIR: '/tmp/state',
      SESSIONHUB_CONFIG_DIR: '/tmp/config',
    });
    expect(paths).toMatchObject({
      socket: '/tmp/run/daemon.sock',
      database: '/tmp/state/sessionhub.db',
      config: '/tmp/config/config.json',
    });
  });

  it('adds a sessionhub folder below the XDG folders', () => {
    const paths = resolvePaths({ HOME: '/home/test', XDG_RUNTIME_DIR: '/run/user/1000' });
    expect(paths).toMatchObject({
      socket: '/run/user/1000/sessionhub/daemon.sock',
      database: '/home/test/.local/state/sessionhub/sessionhub.db',
      config: '/home/test/.config/sessionhub/config.json',
    });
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

it('detects executable agent files on PATH without invoking them', () => {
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
});
