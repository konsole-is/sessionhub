import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { HookEventParams } from '@sessionhub/protocol';
import { makePrivateDir } from './private-dir.ts';

/** Caps the spool, so that it cannot fill the disk while no daemon runs. */
export const SPOOL_LIMIT_BYTES = 4 * 1024 * 1024;

/**
 * Keeps a hook event that could not reach the daemon, for the daemon to read at start.
 * Drops the event when it would make the spool larger than SPOOL_LIMIT_BYTES.
 */
export function appendToSpool(file: string, event: HookEventParams): void {
  makePrivateDir(dirname(file));
  const line = JSON.stringify(event) + '\n';
  const size = existsSync(file) ? statSync(file).size : 0;
  // Hooks that write at the same moment can take the spool a few events past the limit.
  if (size + Buffer.byteLength(line) > SPOOL_LIMIT_BYTES) {
    // One line per drop: appends from concurrent hooks do not overwrite each other.
    appendFileSync(`${file}.dropped`, '1\n', { mode: 0o600 });
    return;
  }
  appendFileSync(file, line, { mode: 0o600 });
}

/**
 * Passes each spooled event to `handle`, oldest first, and empties the spool. An event
 * that `handle` throws on is logged and skipped. The file is moved first, so a hook
 * that writes during the read starts a new spool.
 */
export function drainSpool(file: string, handle: (event: HookEventParams) => void): void {
  const taken = `${file}.reading`;
  const counted = `${file}.dropped.reading`;
  // A daemon that stopped before it removed the counter left it behind.
  logDropped(counted);
  // A drop during the read goes to a new counter file and is not lost.
  if (existsSync(`${file}.dropped`)) {
    renameSync(`${file}.dropped`, counted);
    logDropped(counted);
  }
  // A daemon that stopped during its drain left this file behind.
  if (existsSync(taken)) {
    appendFileSync(`${file}.bad`, readFileSync(taken), { mode: 0o600 });
    rmSync(taken);
    process.stderr.write(
      `set aside the spool of an interrupted drain, handled events included, in ${file}.bad\n`,
    );
  }
  if (!existsSync(file)) return;
  renameSync(file, taken);
  replay(taken, handle);
}

function replay(taken: string, handle: (event: HookEventParams) => void): void {
  const events: HookEventParams[] = [];
  for (const line of readFileSync(taken, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as unknown;
      if (isHookEvent(event)) events.push(event);
    } catch {
      // A line cut short by a crash.
    }
  }
  for (const event of events.sort((a, b) => a.at - b.at)) {
    try {
      handle(event);
    } catch (error) {
      process.stderr.write(`skipped a spooled ${event.agent} event: ${(error as Error).message}\n`);
    }
  }
  rmSync(taken);
}

function isHookEvent(value: unknown): value is HookEventParams {
  if (typeof value !== 'object' || value === null) return false;
  const event = value as Record<string, unknown>;
  return (
    typeof event.agent === 'string' &&
    typeof event.event === 'string' &&
    typeof event.at === 'number'
  );
}

function logDropped(counter: string): void {
  const dropped = readCount(counter);
  if (dropped > 0) process.stderr.write(`the full spool dropped ${dropped} hook events\n`);
  rmSync(counter, { force: true });
}

function readCount(file: string): number {
  if (!existsSync(file)) return 0;
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).length;
}
