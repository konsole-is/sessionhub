import { describe, expect, it } from 'vitest';
import { SESSION_VARIABLES } from '@sessionhub/protocol/node';
import { childEnv } from './child-process.ts';

describe('childEnv', () => {
  it('drops every variable that the daemon environment drops, and keeps owner settings', () => {
    const env: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      CLAUDE_CONFIG_DIR: '/home/test/.claude-work',
    };
    for (const name of SESSION_VARIABLES) env[name] = '1';
    expect(childEnv(env)).toEqual({
      PATH: '/usr/bin',
      CLAUDE_CONFIG_DIR: '/home/test/.claude-work',
    });
  });

  it('drops what a source run of the app left in the daemon, so a terminal does not run in production mode', () => {
    expect(
      childEnv({
        PATH: '/usr/bin',
        NODE_ENV: 'production',
        NODE_ENV_ELECTRON_VITE: 'production',
        ELECTRON_EXEC_PATH: '/opt/electron',
        npm_command: 'exec',
      }),
    ).toEqual({ PATH: '/usr/bin' });
  });
});
