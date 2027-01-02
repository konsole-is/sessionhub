import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'smol-toml';
import { it, expect } from 'vitest';
import { shellQuote } from '@sessionhub/protocol/node';
import { fakeCodex } from '../../packages/daemon/test/helpers.ts';
import { slashed } from '../platform.ts';
import { codexHookTimeout } from '../timeouts.ts';
import { agentScript, startTestDaemon, waitFor } from './harness.ts';

const startTimeout = 2 * codexHookTimeout + 5_000;
const stopTimeout = codexHookTimeout + 5_000;
const timeout = startTimeout + stopTimeout + 20_000;

it('shows Codex questions during work and MCP questions at Stop', { timeout }, async () => {
  const daemon = await startTestDaemon();
  const { client, home } = daemon;
  try {
    const configDir = join(home, '.codex');
    const status = await client.request('install.run', { agent: 'codex', configDir });
    expect(status).toMatchObject({ hooks: true, mcp: true, skills: true });
    const script = fileURLToPath(new URL('./codex-agent.mjs', import.meta.url));
    const command = [fakeCodex(home), slashed(script)].map(shellQuote).join(' ');
    const config = await client.request('config.get', {});
    await client.request('config.set', {
      config: {
        ...config,
        agents: {
          ...config.agents,
          codex: { command, resume: null, model: '--model {model}', defaultModel: 'test-model' },
        },
      },
    });
    const { id: sessionId } = await client.request('sessions.create', {
      agent: 'codex',
      cwd: home,
    });
    const session = async () => (await client.request('overview.get', { sessionId })).session;
    const [terminal] = await client.request('terminals.list', { sessionId });
    const terminalId = terminal!.id;
    const output = async () => {
      const { buffer } = await client.request('terminals.attach', { terminalId });
      await client.request('terminals.detach', { terminalId });
      return buffer;
    };
    const waitForState = async (state: 'working' | 'needs_you') => {
      const event = state === 'working' ? 'UserPromptSubmit' : 'Stop';
      try {
        // Two hooks run in sequence before work starts. A hook can change state before it exits.
        await waitFor(
          async () =>
            (await session()).state === state && (await output()).includes(`Sent ${event}`),
          `Codex did not finish ${event} and reach ${state}`,
          state === 'working' ? startTimeout : stopTimeout,
        );
      } catch (error) {
        const buffer = await output();
        const current = await session();
        throw new Error(
          `Codex state ${current.state}, thread ${current.agentSessionId}\n${buffer}\n${daemon.log()}`,
          { cause: error },
        );
      }
    };
    await waitForState('working');
    expect(await output()).toContain('Model received: test-model');
    expect((await session()).agentSessionId).toBe('thread');
    const alerts: string[] = [];
    client.on('session.alert', (alert) => {
      if (alert.sessionId === sessionId && alert.questionGroupId)
        alerts.push(alert.questionGroupId);
    });
    await client.request('terminals.write', { terminalId, data: 'ask\r' });
    await waitFor(() => alerts.length > 0, 'Codex did not notify the owner');
    const working = await session();
    expect(working.state).toBe('working');
    expect(working.pendingQuestions).toMatchObject([
      { title: 'Where?', options: ['Here', 'There'], groupId: alerts[0] },
    ]);
    await client.request('terminals.write', { terminalId, data: 'there\r' });
    await waitFor(
      async () => !(await session()).pendingQuestions,
      'Codex did not clear the question',
    );
    expect(alerts).toHaveLength(1);
    expect((await session()).state).toBe('working');
    const { mcp_servers } = parse(readFileSync(join(configDir, 'config.toml'), 'utf8')) as {
      mcp_servers: {
        sessionhub: { command: string; args: string[]; env?: Record<string, string> };
      };
    };
    const agent = await agentScript(daemon, sessionId, mcp_servers.sessionhub);
    try {
      await agent.call('end_turn', { waiting_for: 'answer', question: 'Which branch?' });
      await client.request('terminals.write', { terminalId, data: 'stop\r' });
      await waitForState('needs_you');
    } finally {
      await agent.close();
    }
  } finally {
    await daemon.stop();
  }
});
