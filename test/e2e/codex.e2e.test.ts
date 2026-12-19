import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { it, expect } from 'vitest';
import { shellQuote } from '@sessionhub/protocol/node';
import { slashed } from '../platform.ts';
import { agentScript, startTestDaemon, waitFor } from './harness.ts';

it('runs installed Codex hooks and applies an MCP question at Stop', async () => {
  const daemon = await startTestDaemon();
  const { client, home } = daemon;
  try {
    const configDir = join(home, '.codex');
    const status = await client.request('install.run', { agent: 'codex', configDir });
    expect(status).toMatchObject({ hooks: true, mcp: true, skills: true });
    const { hooks } = JSON.parse(readFileSync(join(configDir, 'hooks.json'), 'utf8'));
    const hook = (event: string) => {
      const payload = JSON.stringify({
        session_id: 'thread',
        hook_event_name: event,
        cwd: home,
        prompt: 'Fix it',
      });
      const line = hooks[event][0].hooks[0].command;
      const run =
        process.platform === 'win32'
          ? `powershell.exe -NoProfile -EncodedCommand ${Buffer.from(line, 'utf16le').toString('base64')}`
          : line;
      return `printf '%s' ${shellQuote(payload)} | ${run}`;
    };
    const command = slashed(join(home, 'codex'));
    writeFileSync(
      command,
      [
        '#!/bin/sh',
        hook('SessionStart'),
        hook('UserPromptSubmit'),
        'read -r line',
        hook('Stop'),
        'read -r line',
      ].join('\n') + '\n',
      { mode: 0o700 },
    );
    const config = await client.request('config.get', {});
    await client.request('config.set', {
      config: { ...config, agents: { ...config.agents, codex: { command, resume: null } } },
    });
    const { id: sessionId } = await client.request('sessions.create', {
      agent: 'codex',
      cwd: home,
    });
    const session = async () => (await client.request('overview.get', { sessionId })).session;
    await waitFor(async () => (await session()).state === 'working', 'Codex did not start a turn');
    expect((await session()).agentSessionId).toBe('thread');
    const { mcp_servers } = parse(readFileSync(join(configDir, 'config.toml'), 'utf8')) as {
      mcp_servers: {
        sessionhub: { command: string; args: string[]; env?: Record<string, string> };
      };
    };
    const agent = await agentScript(daemon, sessionId, mcp_servers.sessionhub);
    try {
      await agent.call('end_turn', { waiting_for: 'answer', question: 'Which branch?' });
      const [terminal] = await client.request('terminals.list', { sessionId });
      await client.request('terminals.write', { terminalId: terminal!.id, data: 'stop\r' });
      await waitFor(
        async () => (await session()).state === 'needs_you',
        'Stop did not apply the MCP question',
      );
    } finally {
      await agent.close();
    }
  } finally {
    await daemon.stop();
  }
});
