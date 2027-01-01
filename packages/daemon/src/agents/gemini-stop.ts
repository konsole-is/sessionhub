import { randomUUID } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { GeminiStatus } from '@sessionhub/protocol';
import { shellQuote } from '@sessionhub/protocol/node';
import { z } from 'zod';
import { readRegularFile } from '../fs/regular-file.ts';
import { commandFor, run } from '../processes/command.ts';
import { TerminalHost } from '../pty/terminal-host.ts';
import { childEnv } from '../sessions/child-process.ts';
import { geminiCommand } from './gemini-command.ts';

interface StopOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  conversationId: string;
  timeoutMs?: number;
}

type Conversation = Pick<
  GeminiStatus,
  'conversationId' | 'agentState' | 'taskCount' | 'subagents' | 'toolConfirmationPending'
>;

export function hasGeminiBackgroundWork(state: Conversation) {
  return state.taskCount > 0 || !!state.subagents?.some((agent) => agent.status !== 'completed');
}

export function geminiIdle(state: Conversation | undefined, conversationId: string | null) {
  return (
    state?.conversationId === conversationId &&
    state.agentState === 'idle' &&
    !hasGeminiBackgroundWork(state) &&
    !state.toolConfirmationPending
  );
}

interface StoppedConversation {
  conversationId: string;
  transcriptPath: string | null;
}

// Antigravity omits zero counts and a false confirmation flag.
const idleStatus = z.object({
  conversation_id: z.string(),
  session_id: z.string().optional(),
  transcript_path: z.string().optional(),
  agent_state: z.literal('idle'),
  task_count: z.literal(0).optional(),
  pending_input_count: z.literal(0).optional(),
  tool_confirmation_pending: z.literal(false).optional(),
  subagents: z.array(z.object({ status: z.literal('completed') })).optional(),
});

const startupStatus = idleStatus.extend({
  conversation_id: z.literal(''),
  session_id: z.literal('').optional(),
  agent_state: z.enum(['authenticating', 'initializing']),
});

function idleReports(file: string, { conversationId, transcriptPath }: StoppedConversation) {
  const data = readRegularFile(file, 256 * 1024);
  if (!data) return;
  const text = data.bytes.toString('utf8');
  if (data.truncated) return false;
  if (!text.endsWith('\0')) return;
  let confirmations = 0;
  let pending = 0;
  let sawIdle = false;
  for (let raw of text.slice(0, -1).split('\0')) {
    // Antigravity can start several callbacks before any of them writes a report.
    // Overlapping callbacks count as one observation once they all finish.
    while (/^start\r?\n/.test(raw)) {
      pending++;
      raw = raw.slice(raw.indexOf('\n') + 1);
    }
    if (!pending) return false;
    pending--;
    const report = JSON.parse(raw);
    if (!sawIdle && startupStatus.safeParse(report).success) continue;
    const status = idleStatus.parse(report);
    if (
      status.conversation_id !== conversationId ||
      (status.session_id !== undefined && status.session_id !== conversationId) ||
      (transcriptPath && status.transcript_path !== transcriptPath)
    )
      return false;
    sawIdle = true;
    if (!pending) confirmations++;
  }
  return (!pending && confirmations >= 2) || undefined;
}

function statusSettings(file: string) {
  // Keep every status change until all the clients have reported. A later idle
  // report must not hide a different conversation or work that just resumed.
  const append =
    "const fs=require('node:fs');fs.appendFileSync(process.argv[1],fs.readFileSync(0,'utf8')+'\\0')";
  const command = geminiCommand(
    {
      command: process.execPath,
      env: { ELECTRON_RUN_AS_NODE: '1' },
      args: ['-e', append, file],
    },
    process.platform,
  );
  // Mark the report before Node starts. Disconnect can interrupt a writer waiting for input.
  const path = process.platform === 'win32' ? `"${file}"` : shellQuote(file);
  return JSON.stringify({
    statusLine: { type: 'command', enabled: true, command: `echo start>>${path}&& ${command}` },
  });
}

/**
 * Watch without sending input. Check the connection after setup and read idle
 * just before archiving or removing a worktree. For removal, watch from outside
 * the worktree until Git finishes.
 */
export async function watchStoppedGemini(
  conversations: StoppedConversation[],
  environment: NodeJS.ProcessEnv,
  folder: string | undefined,
  canStart: () => boolean,
  timeoutMs = 5000,
) {
  if (!conversations.length) return;
  const env = childEnv(environment);
  const client = new TerminalHost();
  try {
    await using resources = new AsyncDisposableStack();
    const dir = resources.use(mkdtempDisposableSync(join(tmpdir(), 'sessionhub-agy-')));
    // The session's own checkout can disappear before its other workspaces.
    const cwd = folder ?? dir.path;
    const connected = async () => canStart() && geminiServerRunning(environment, cwd, timeoutMs);
    if (!(await connected()) || !canStart()) return;
    const checks: { id: string; idle: () => boolean | undefined }[] = [];
    resources.defer(async () => {
      for (const { id } of checks) client.kill(id);
      await Promise.all(checks.map(({ id }) => client.waitForExit(id, 1000)));
    });
    for (const conversation of conversations) {
      const { conversationId } = conversation;
      if (!/^\w[\w-]*$/.test(conversationId)) return;
      const id = randomUUID();
      const file = join(dir.path, id);
      const args = [
        '--server',
        '--conversation',
        conversationId,
        '--settings',
        statusSettings(file),
      ];
      const start = commandFor('agy', args, { env, cwd });
      client.spawn({ id, shell: start.command, args: start.args, env, cwd, ...start.options });
      checks.push({ id, idle: () => idleReports(file, conversation) });
    }
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      const results = checks.map(({ id, idle }) => client.isAlive(id) && idle());
      if (results.includes(false) || performance.now() >= deadline) return;
      if (results.every(Boolean)) break;
      await sleep(50);
    }
    const cleanup = resources.move();
    const expires = performance.now() + timeoutMs;
    return {
      connected,
      idle() {
        try {
          return (
            performance.now() < expires &&
            checks.every(({ id, idle }) => client.isAlive(id) && idle())
          );
        } catch {
          return false;
        }
      },
      close: () => cleanup.disposeAsync(),
    };
  } catch {
    return;
  }
}

export async function geminiServerRunning(
  environment: NodeJS.ProcessEnv,
  cwd: string,
  timeoutMs = 5000,
) {
  try {
    const { stdout } = await run('agy', ['server', 'status'], {
      env: childEnv(environment),
      cwd,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
    });
    return (
      /^Status:\s*running$/m.test(stdout) &&
      /^Mode:\s*local$/m.test(stdout) &&
      /^Auth:\s*ok$/m.test(stdout)
    );
  } catch {
    return false;
  }
}

/**
 * Interrupt only the requested conversation. False means keep the checkout and ask
 * the owner to reconnect. A detached client can leave work running on the server.
 */
export async function stopGemini(
  { cwd, env: environment, conversationId, timeoutMs = 5000 }: StopOptions,
  current: () => Conversation | undefined,
): Promise<boolean> {
  const env = childEnv(environment);
  const local = () => geminiServerRunning(environment, cwd, timeoutMs);
  const id = randomUUID();
  const client = new TerminalHost();
  const matching = () => {
    const state = current();
    return state?.conversationId === conversationId && !state.toolConfirmationPending
      ? state
      : undefined;
  };
  const idle = () => geminiIdle(current(), conversationId);
  try {
    if (!matching() || !(await local())) return false;
    if (idle()) return true;
    const active = () =>
      ['working', 'tool_use', 'reviewing'].includes(matching()?.agentState ?? '');
    if (!active()) return false;
    const start = commandFor('agy', ['--server', '--conversation', conversationId], { env, cwd });
    if (start.options.windowsVerbatimArguments) return false;
    client.spawn({ id, shell: start.command, args: start.args, env, cwd });
    const deadline = performance.now() + timeoutMs;
    let interrupted = false;
    while (client.isAlive(id) && performance.now() < deadline) {
      if (idle()) return (await local()) && idle();
      if (!matching()) return false;
      if (!interrupted && active() && /esc to cancel/i.test(client.buffer(id))) {
        client.write(id, '\x1b');
        interrupted = true;
      }
      await sleep(50);
    }
    return idle() && (await local()) && idle();
  } catch {
    return false;
  } finally {
    client.kill(id);
    await client.waitForExit(id, 1000);
  }
}
