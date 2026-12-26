import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { commandFor, run } from '../processes/command.ts';
import { TerminalHost } from '../pty/terminal-host.ts';
import { childEnv } from '../sessions/child-process.ts';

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
