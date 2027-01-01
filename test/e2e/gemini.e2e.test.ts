import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { DEFAULT_AGENTS } from '@sessionhub/protocol';
import { shellQuote } from '@sessionhub/protocol/node';
import { expect, it } from 'vitest';
import { withFirstOnPath, writeProgram } from '../../packages/daemon/test/fake-program.ts';
import { startTestDaemon, waitFor } from './harness.ts';

it.skipIf(process.platform === 'win32')(
  'answers an installed Gemini hook question without changing the draft and reconnects to the same conversation',
  async () => {
    const bin = mkdtempSync(join(tmpdir(), 'agy-'));
    const script = fileURLToPath(new URL('./gemini-agent.mjs', import.meta.url));
    writeProgram(
      bin,
      'agy',
      'exec ' + [process.execPath, script].map(shellQuote).join(' ') + ' "$@"',
    );
    const daemon = await withFirstOnPath(bin, () => startTestDaemon());
    const { client, home } = daemon;
    const mcp = new Client({ name: 'agy', version: '1' });
    try {
      const config = await client.request('config.get', {});
      await client.request('config.set', {
        config: { ...config, agents: { ...config.agents, gemini: DEFAULT_AGENTS.gemini! } },
      });
      const configDir = join(home, '.gemini', 'config');
      const status = await client.request('install.run', { agent: 'gemini', configDir });
      expect(status).toMatchObject({ hooks: true, mcp: true, skills: true });
      const { id: sessionId } = await client.request('sessions.create', {
        agent: 'gemini',
        cwd: home,
        model: 'test-model',
      });
      const overview = () => client.request('overview.get', { sessionId });
      await waitFor(
        async () => (await overview()).session.state === 'working',
        'Gemini did not start the turn',
        15_000,
      );
      expect((await overview()).session.agentSessionId).toBe('original');
      const { mcpServers } = JSON.parse(readFileSync(join(configDir, 'mcp_config.json'), 'utf8'));
      const { command, args } = mcpServers.sessionhub;
      await mcp.connect(new StdioClientTransport({ command, args, env: daemon.env, cwd: home }));
      const result = await mcp.callTool({
        name: 'end_turn',
        arguments: {
          waiting_for: 'answer',
          question: 'Which branch?',
          options: ['main', 'release'],
        },
        _meta: {
          'antigravity.google/root_conversation_id': 'original',
          'antigravity.google/conversation_id': 'original',
        },
      });
      expect(result.isError).toBeFalsy();
      const [terminal] = await client.request('terminals.list', { sessionId });
      const type = (data: string) =>
        client.request('terminals.write', { terminalId: terminal!.id, data });
      writeFileSync(join(home, 'finish-turn'), '');
      await waitFor(
        async () => (await overview()).session.state === 'needs_you',
        'Missing question',
      );
      const { attentionOptions, questionId } = (await overview()).session;
      expect(attentionOptions).toEqual(['main', 'release']);
      await type('unfinished draft');
      expect(await client.request('sessions.choose', { sessionId, option: 1, questionId })).toBe(
        true,
      );
      const transcript = () => readFileSync(join(home, 'original.jsonl'), 'utf8');
      await waitFor(
        async () => transcript().includes('release') && !(await overview()).pendingDelivery,
        'Gemini did not accept the answer',
        15_000,
      );
      expect(transcript().trim().split('\n')).toHaveLength(1);
      await type('\r');
      await waitFor(
        async () => (await overview()).session.needsReopen === true,
        'Client did not detach',
      );
      expect(readFileSync(join(home, 'submitted'), 'utf8')).toBe('unfinished draft');
      await client.request('sessions.reopen', { sessionId });
      const resumed = join(home, 'resumed');
      await waitFor(
        () => existsSync(resumed) && readFileSync(resumed, 'utf8').endsWith(']'),
        'Gemini did not finish writing the resumed conversation and model',
      );
      expect(JSON.parse(readFileSync(resumed, 'utf8'))).toEqual(['original', 'test-model']);
    } finally {
      await mcp.close();
      await daemon.stop();
    }
  },
);
