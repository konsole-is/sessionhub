import { statSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { matchingLinesFromEnd } from '../fs/regular-file.ts';
import { commandFor } from '../processes/command.ts';
import { TerminalHost } from '../pty/terminal-host.ts';
import { childEnv } from '../sessions/child-process.ts';

export function supportsGeminiMessages(searchPath: string): boolean {
  if (process.platform !== 'win32') return true;
  try {
    const start = commandFor('agy', [], { env: { PATH: searchPath } });
    return /\.(exe|com)$/i.test(start.command) && !start.options.windowsVerbatimArguments;
  } catch {
    return false;
  }
}

export interface GeminiDelivery {
  /** A fresh UUID persisted with the message before its first submission. */
  id: string;
  program: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  conversationId: string;
  transcriptPath: string;
  text: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Only an explicit user input confirms delivery. A queued prompt can vanish when its terminal exits. */
export function acceptedByGemini(file: string, id: string): boolean {
  const marker = '[Sent through sessionhub, delivery ' + id + '.';
  try {
    for (const line of matchingLinesFromEnd(file, 16_000_000, id)) {
      try {
        const entry = JSON.parse(line.toString('utf8'));
        if (
          entry?.type === 'USER_INPUT' &&
          entry.source === 'USER_EXPLICIT' &&
          entry.status === 'DONE' &&
          typeof entry.content === 'string' &&
          entry.content
            .match(/^<USER_REQUEST>\s*([\s\S]*)<\/USER_REQUEST>/)?.[1]
            ?.trimEnd()
            .split('\n')
            .at(-1)
            ?.startsWith(marker)
        )
          return true;
      } catch {
        // The CLI can still be writing the last line.
      }
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Send one labelled message after the caller has checked its conversation and any review head.
 * False means unconfirmed. Reconcile against the transcript before offering a retry.
 */
export async function sendToGemini(delivery: GeminiDelivery): Promise<boolean> {
  const {
    program,
    cwd,
    id,
    transcriptPath,
    conversationId,
    text,
    timeoutMs = 120000,
    signal,
  } = delivery;
  if (signal?.aborted) return false;
  const terminal = new TerminalHost();
  const env = childEnv(delivery.env);
  let confirmed = false;
  try {
    const start = commandFor(
      program,
      ['--server', '--conversation', conversationId, '--prompt-interactive', text],
      { env, cwd },
    );
    if (start.options.windowsVerbatimArguments) return false;
    terminal.spawn({ id, shell: start.command, args: start.args, env, cwd });
    const deadline = performance.now() + timeoutMs;
    let previous: number | undefined;
    while (terminal.isAlive(id) && !signal?.aborted && performance.now() < deadline) {
      await sleep(Math.min(250, Math.max(1, deadline - performance.now())));
      const modified = statSync(transcriptPath, { throwIfNoEntry: false })?.mtimeMs;
      if (modified === previous) continue;
      previous = modified;
      if (acceptedByGemini(transcriptPath, id)) {
        confirmed = true;
        break;
      }
    }
  } catch {
    // A launch error can contain the message in its arguments.
  } finally {
    terminal.kill(id);
    await terminal.waitForExit(id, 1000);
  }
  return confirmed || acceptedByGemini(transcriptPath, id);
}
