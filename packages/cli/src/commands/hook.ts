import type { HookEventParams } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { appendToSpool } from '@sessionhub/daemon/spool';
import { ancestors } from '../process-tree.ts';

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

/** The JSON object the agent writes to stdin. Null when stdin is not a JSON object. */
async function readPayload(): Promise<Record<string, unknown> | null> {
  try {
    const raw = await readStdin();
    return raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    return null;
  }
}

/**
 * Forwards one agent hook event to the daemon. A hook must never block or fail the
 * agent, so this prints nothing and always exits 0. When the daemon does not answer,
 * the event goes to the spool.
 */
export async function hookCommand(agent: string, event: string): Promise<number> {
  const paths = resolvePaths();
  const payload = await readPayload();
  if (!payload) return 0;
  const params: HookEventParams = {
    agent,
    event,
    payload,
    sessionEnv: process.env.SESSIONHUB_SESSION ?? null,
    configDir: process.env.CLAUDE_CONFIG_DIR ?? null,
    ancestors: ancestors(),
    at: Date.now(),
  };
  try {
    const client = await connectToDaemon(paths.socket, 800);
    try {
      await Promise.race([
        client.request('hooks.event', params),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 2000)),
      ]);
    } finally {
      client.close();
    }
  } catch {
    try {
      appendToSpool(paths.spool, params);
    } catch {
      // Nothing more a hook can do without disturbing the agent.
    }
  }
  return 0;
}
