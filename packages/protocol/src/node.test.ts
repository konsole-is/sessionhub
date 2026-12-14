import { describe, expect, it } from 'vitest';
import { cliCommandFromEnv, daemonEnv, resolvePaths } from './node.ts';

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
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CONFIG_DIR: '/home/test/.claude-work',
      SESSIONHUB_SESSION: 'session-1',
      SESSIONHUB_CLI_COMMAND: '{}',
      ELECTRON_RUN_AS_NODE: '1',
      SESSIONHUB_STATE_DIR: '/tmp/state',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000',
    });
    expect(env).toEqual({
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000',
      PATH: '/usr/bin',
      HOME: '/home/test',
      SESSIONHUB_STATE_DIR: '/tmp/state',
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
