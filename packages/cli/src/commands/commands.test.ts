import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolvePaths } from '@sessionhub/protocol/node';

const bin = fileURLToPath(new URL('../../bin/sessionhub.js', import.meta.url));

function isolatedEnv(): Record<string, string> {
  const home = mkdtempSync(join(tmpdir(), 'sessionhub-cli-'));
  return { PATH: process.env.PATH ?? '', HOME: home, SESSIONHUB_RUNTIME_DIR: join(home, 'run') };
}

describe('sessionhub hook', () => {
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
        'declare_workspace',
        'explain_changes',
        'link_tests',
        'reply_to_comment',
        'report_coverage',
        'report_status',
        'spawn_session',
      ]);
      expect(client.getInstructions()).toContain('reply_to_comment');
    } finally {
      await client.close();
    }
  });
});

describe('sessionhub daemon', () => {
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
    expect(readFileSync(resolvePaths(env).log, 'utf8')).not.toContain('could not start');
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
