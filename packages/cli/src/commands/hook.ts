import { randomUUID } from 'node:crypto';
import { RpcError, type AgentInboxAddress, type HookEventParams } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { appendToSpool } from '@sessionhub/daemon/spool';
import { ancestry } from '../process-tree.ts';

/**
 * The most bytes of stdin that a hook reads. A larger payload is dropped. The daemon reads
 * a request line of up to MAX_REQUEST_LENGTH (32 Mi characters), but the spool holds at
 * most SPOOL_LIMIT_BYTES (4 MiB), so a payload over 4 MiB that misses the daemon is dropped.
 */
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;

/** Stdin as text. Null when it holds more than `MAX_PAYLOAD_BYTES`. */
export async function readStdin(): Promise<string | null> {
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

/** Errors of an event that the daemon refused. It would refuse a spooled copy again. */
const NOT_SPOOLED = new Set(['invalid', 'unknown_method']);

/** How long a Stop hook waits for the daemon's answer, which can hold a reminder for the agent. */
const STOP_ANSWER_MS = 2500;

/** How long a hook of any other event waits for the daemon's answer. */
export const HOOK_ANSWER_MS = 1500;

/** The message socket of the Claude Code session that runs this hook, if it has one. */
function inboxOf(env: NodeJS.ProcessEnv): AgentInboxAddress | undefined {
  const address = env.CLAUDE_CODE_MESSAGING_SOCKET;
  return address ? { address, token: env.CLAUDE_CODE_MESSAGING_TOKEN ?? null } : undefined;
}

/**
 * Forwards one agent hook event to the daemon, and prints what the daemon answers for the
 * agent to read. A hook must never fail the agent, so it always exits 0. When the request
 * fails, it prints nothing, and the event goes to the spool, unless the daemon refused it or the event needs a live Gemini launch.
 */
export async function hookCommand(agent: string, event: string): Promise<number> {
  const paths = resolvePaths();
  const payload = await readPayload();
  if (!payload) return 0;
  const shared = agent === 'gemini';
  const chain = shared ? { pids: [], names: [] } : ancestry();
  const inbox = agent === 'claude' ? inboxOf(process.env) : undefined;
  const searchPath = agent === 'codex' ? process.env.PATH : undefined;
  const params: HookEventParams = {
    id: randomUUID(),
    agent,
    event,
    payload,
    sessionEnv: shared ? null : (process.env.SESSIONHUB_SESSION ?? null),
    configDir: shared
      ? null
      : ((agent === 'codex' ? process.env.CODEX_HOME : process.env.CLAUDE_CONFIG_DIR) ?? null),
    ancestors: chain.pids,
    ancestorNames: chain.names,
    at: Date.now(),
  };
  try {
    // With `ps` (1 s, off Linux), these limits take up to 3.3 s, 4.3 s for a Stop. The runtime start and
    // the stdin read come on top, and all of it must stay under the 5 s `timeout` that
    // withHooks writes into settings.json.
    const timeoutMs = event === 'Stop' ? STOP_ANSWER_MS : HOOK_ANSWER_MS;
    const client = await connectToDaemon(paths, 800, { timeoutMs });
    try {
      const answer = await client.request('hooks.event', {
        ...params,
        ...(inbox ? { inbox } : {}),
        ...(searchPath ? { searchPath } : {}),
      });
      if (answer?.stdout) process.stdout.write(answer.stdout);
    } finally {
      // A daemon that does not read must not hold the hook until the payload is sent.
      client.destroy();
    }
  } catch (error) {
    // After 'timeout' or 'closed' the daemon can have the event already. It skips the
    // spooled copy by its id while it still remembers that id.
    // A shared server can outlive the launch that owned this conversation.
    if (shared) return 0;
    if (error instanceof RpcError && NOT_SPOOLED.has(error.code)) return 0;
    try {
      appendToSpool(paths.spool, params);
    } catch {
      // Nothing more a hook can do without disturbing the agent.
    }
  }
  return 0;
}
