import { randomUUID } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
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

interface Conversation {
  conversationId: string;
  agentState: string;
  taskCount: number;
  toolConfirmationPending: boolean;
}

export function geminiIdle(state: Conversation | undefined, conversationId: string) {
  return (
    state?.conversationId === conversationId &&
    state.agentState === 'idle' &&
    state.taskCount === 0 &&
    !state.toolConfirmationPending
  );
}

interface ArchivedConversation {
  cwd: string;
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

function idleReports(file: string, { conversationId, transcriptPath }: ArchivedConversation) {
  const data = readRegularFile(file, 256 * 1024);
  if (!data) return;
  const text = data.bytes.toString('utf8');
  if (data.truncated) return false;
  if (!text.endsWith('\0')) return;
  let confirmed = false;
  for (const raw of text.slice(0, -1).split('\0')) {
    if (!/^start\r?\n/.test(raw)) return false;
    const report = JSON.parse(raw.slice(raw.indexOf('\n') + 1));
    if (!confirmed && report.conversation_id === '' && report.agent_state === 'initializing')
      continue;
    const status = idleStatus.parse(report);
    if (
      status.conversation_id !== conversationId ||
      (status.session_id !== undefined && status.session_id !== conversationId) ||
      (transcriptPath && status.transcript_path !== transcriptPath)
    )
      return false;
    confirmed = true;
  }
  return confirmed || undefined;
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
 * Watch without sending input. Call idle once after the other checks to disconnect
 * and read the last reports. Dispose the watch even on early returns.
 */
export async function watchArchivedGemini(
  conversations: ArchivedConversation[],
  environment: NodeJS.ProcessEnv,
  timeoutMs = 5000,
) {
  const first = conversations[0];
  if (!first) return;
  const local = () => geminiServerRunning(environment, first.cwd, timeoutMs);
  if (!(await local())) return;
  const env = childEnv(environment);
  const client = new TerminalHost();
  try {
    await using resources = new AsyncDisposableStack();
    const dir = resources.use(mkdtempDisposableSync(join(tmpdir(), 'sessionhub-agy-')));
    const checks: { id: string; idle: () => boolean | undefined }[] = [];
    const pids = new Set<number>();
    const disconnect = async () => {
      for (const { id } of checks) client.kill(id);
      await Promise.all(checks.map(({ id }) => client.waitForExit(id, 1000)));
    };
    resources.defer(disconnect);
    for (const conversation of conversations) {
      const { cwd, conversationId } = conversation;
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
      const pid = client.pid(id);
      if (!pid) return;
      pids.add(pid);
    }
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      const results = checks.map(({ id, idle }) => client.isAlive(id) && idle());
      if (results.includes(false) || performance.now() >= deadline) return;
      if (results.every(Boolean)) break;
      await sleep(50);
    }
    if (!(await local())) return;
    const cleanup = resources.move();
    return {
      pids,
      async idle() {
        try {
          if (checks.some(({ id, idle }) => !client.isAlive(id) || !idle())) return false;
          await disconnect();
          return checks.every(({ id, idle }) => !client.isAlive(id) && idle());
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
