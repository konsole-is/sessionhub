import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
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
  if (size + Buffer.byteLength(line) > SPOOL_LIMIT_BYTES) {
    const counter = `${file}.dropped`;
    writeFileSync(counter, String(readCount(counter) + 1), { mode: 0o600 });
    return;
  }
  appendFileSync(file, line, { mode: 0o600 });
}

/**
 * Passes each spooled event to the callback handle, oldest first, and empties the
 * spool. An event that the callback handle throws on is logged and skipped. The file
 * is moved first, so a hook that writes during the read starts a new spool.
 */
export function drainSpool(file: string, handle: (event: HookEventParams) => void): void {
  const taken = `${file}.reading`;
  const dropped = readCount(`${file}.dropped`);
  if (dropped > 0) {
    process.stderr.write(`the full spool dropped ${dropped} hook events\n`);
    rmSync(`${file}.dropped`, { force: true });
  }
  // A daemon that stopped during its drain left this file behind. One of its events
  // can be the cause, so it is set aside and not read again.
  if (existsSync(taken)) {
    renameSync(taken, `${file}.bad`);
    process.stderr.write(`set aside the events of an interrupted drain in ${file}.bad\n`);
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

function readCount(file: string): number {
  if (!existsSync(file)) return 0;
  const count = Number.parseInt(readFileSync(file, 'utf8'), 10);
  return Number.isFinite(count) ? count : 0;
}
