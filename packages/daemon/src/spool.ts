import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import type { HookEventParams } from '@sessionhub/protocol';

/** Keeps a hook event that could not reach the daemon, for the daemon to read at start. */
export function appendToSpool(file: string, event: HookEventParams): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(event) + '\n');
}

/**
 * Takes all spooled events, oldest first, and empties the spool. The file is moved
 * first, so a hook that writes during the read starts a new spool.
 */
export function drainSpool(file: string): HookEventParams[] {
  if (!existsSync(file)) return [];
  const taken = `${file}.reading`;
  renameSync(file, taken);
  const events: HookEventParams[] = [];
  for (const line of readFileSync(taken, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line) as HookEventParams);
    } catch {
      // A line cut short by a crash.
    }
  }
  rmSync(taken);
  return events.sort((a, b) => a.at - b.at);
}
