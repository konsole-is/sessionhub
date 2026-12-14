import { RpcError, type HookEventParams } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { appendToSpool } from '@sessionhub/daemon/spool';
import { ancestors } from '../process-tree.ts';

/**
 * The most bytes of stdin that a hook reads. A larger payload is dropped. The daemon reads
 * a request line of up to MAX_REQUEST_LENGTH (32 Mi characters), but the spool holds at
 * most SPOOL_LIMIT_BYTES (4 MiB), so a payload over 4 MiB that misses the daemon is dropped.
 */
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

const NOT_SPOOLED = new Set(['timeout', 'invalid', 'unknown_method']);

/**
 * Forwards one agent hook event to the daemon. A hook must never block or fail the
 * agent, so this prints nothing and always exits 0. When the daemon cannot be reached,
 * or the event could not be sent, the event goes to the spool. An event that the daemon
 * refused ('invalid', 'unknown_method') is not spooled, since the daemon would refuse it
 * again. An 'internal' error can pass, so that event is spooled.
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
    // With `ps` (1 s, off Linux), these limits take up to 3.3 s. The runtime start and
    // the stdin read come on top, and all of it must stay under the 5 s `timeout` that
    // withHooks writes into settings.json.
    const client = await connectToDaemon(paths.socket, 800, { timeoutMs: 1500 });
    try {
      await client.request('hooks.event', params);
    } finally {
      // A daemon that does not read must not hold the hook until the payload is sent.
      client.destroy();
    }
  } catch (error) {
    // A daemon that is too slow to answer ('timeout') has the whole event in its socket
    // already and handles it later; a spooled copy would make it handle the event twice.
    // If that daemon dies before it handles the event, the event is lost. After 'closed'
    // the daemon can have handled the event already, and the spooled copy repeats it;
    // losing the event would be worse.
    if (error instanceof RpcError && NOT_SPOOLED.has(error.code)) return 0;
    try {
      appendToSpool(paths.spool, params);
    } catch {
      // Nothing more a hook can do without disturbing the agent.
    }
  }
  return 0;
}
