import { delimiter, isAbsolute, join } from 'node:path';
import { accessSync, constants, statSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { realPath } from '../fs/folders.ts';
import { matchingLinesFromEnd, type FileIdentity } from '../fs/regular-file.ts';
import { commandFor } from '../processes/command.ts';
import { TerminalHost } from '../pty/terminal-host.ts';
import { geminiDeliveryId } from './transcript.ts';
import { childEnv } from '../sessions/child-process.ts';

function agyFile(searchPath: string) {
  if (process.platform === 'win32') {
    const start = commandFor('agy', [], { env: { PATH: searchPath } });
    if (!start.options.windowsVerbatimArguments && /\.(exe|com)$/i.test(start.command))
      return realPath(start.command);
    return;
  }
  for (const directory of searchPath.split(delimiter)) {
    if (!isAbsolute(directory)) return;
    const file = join(directory, 'agy');
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return realPath(file);
    } catch {
      continue;
    }
  }
}

export function supportsGeminiMessages(searchPath: string, serverPath: string) {
  try {
    const program = agyFile(searchPath);
    return !!program && program === agyFile(serverPath);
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
  onAccepted?: (at: number) => void;
  signal?: AbortSignal;
}

/** Only an explicit user input confirms delivery. A queued prompt can vanish when its terminal exits. */
export function acceptedByGemini(
  file: string,
  id: string,
  full = false,
  expected?: FileIdentity,
): boolean {
  return !!geminiAcceptance(file, id, full, expected);
}

/**
 * A receipt confirms delivery even when its timestamp is missing or invalid (`at` is NaN).
 * A full read throws on a read error, a change to the expected file identity or an incomplete
 * record containing the delivery ID. A retry needs a reliable answer about earlier delivery.
 */
export function geminiAcceptance(file: string, id: string, full = false, expected?: FileIdentity) {
  try {
    for (const line of matchingLinesFromEnd(
      file,
      full ? Number.MAX_SAFE_INTEGER : 16_000_000,
      id,
      full,
      expected,
    )) {
      try {
        const entry = JSON.parse(line.toString('utf8'));
        if (
          entry?.type === 'USER_INPUT' &&
          entry.source === 'USER_EXPLICIT' &&
          entry.status === 'DONE' &&
          typeof entry.content === 'string' &&
          geminiDeliveryId(
            entry.content.match(/^<USER_REQUEST>\s*([\s\S]*)<\/USER_REQUEST>/)?.[1],
          ) === id
        )
          return { at: Date.parse(entry.created_at) };
      } catch (error) {
        // A partial record with this delivery ID makes a retry unsafe.
        if (full) throw error;
      }
    }
  } catch (error) {
    if (full) throw error;
  }
  return undefined;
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
  let receipt: ReturnType<typeof geminiAcceptance>;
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
      await sleep(Math.min(250, Math.max(1, deadline - performance.now())), undefined, { signal });
      const modified = statSync(transcriptPath, { throwIfNoEntry: false })?.mtimeMs;
      if (modified === previous) continue;
      previous = modified;
      receipt = geminiAcceptance(transcriptPath, id);
      if (receipt) break;
    }
  } catch {
    // A launch error can contain the message in its arguments.
  } finally {
    terminal.kill(id);
    await terminal.waitForExit(id, 1000);
  }
  receipt ??= geminiAcceptance(transcriptPath, id);
  if (!receipt) return false;
  delivery.onAccepted?.(receipt.at);
  return true;
}
