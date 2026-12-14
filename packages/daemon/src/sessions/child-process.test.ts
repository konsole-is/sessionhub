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
});
