import { RpcError, type HookEventParams } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { appendToSpool } from '@sessionhub/daemon/spool';
import { ancestors } from '../process-tree.ts';

/** The most bytes of stdin that a hook reads. A larger payload is dropped. */
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;

/** Stdin as text. Null when it holds more than `MAX_PAYLOAD_BYTES`. */
async function readStdin(): Promise<string | null> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += (chunk as Buffer).length;
    if (size > MAX_PAYLOAD_BYTES) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * The JSON object the agent writes to stdin, or an empty object for empty stdin.
 * Null when stdin is not a JSON object or is too large.
 */
async function readPayload(): Promise<Record<string, unknown> | null> {
  try {
    const raw = await readStdin();
    if (raw === null) return null;
    if (!raw.trim()) return {};
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Forwards one agent hook event to the daemon. A hook must never block or fail the
 * agent, so this prints nothing and always exits 0. Its own time limits, on `ps` and on
 * the daemon, add up to 3.3 seconds. The start of the runtime and the read of stdin come
 * on top, and the whole run must stay under the 5-second limit that the installed hooks
 * set. When no daemon accepts the event, it goes to the spool. An event that a daemon
 * accepted but did not answer in time is not spooled, so it is lost if that daemon
 * then dies before it handles the event.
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
    const client = await connectToDaemon(paths.socket, 800, { timeoutMs: 1500 });
    try {
      await client.request('hooks.event', params);
    } finally {
      // A daemon that does not read must not hold the hook until the payload is sent.
      client.destroy();
    }
  } catch (error) {
    // A daemon that is too slow to answer has the whole event in its socket already and
    // handles it later; a spooled copy would make it handle the event twice.
    if (error instanceof RpcError && error.code === 'timeout') return 0;
    try {
      appendToSpool(paths.spool, params);
    } catch {
      // Nothing more a hook can do without disturbing the agent.
    }
  }
  return 0;
}
