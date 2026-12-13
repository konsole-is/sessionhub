import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HookEventParams } from '@sessionhub/protocol';
import { appendToSpool, drainSpool } from './spool.ts';

const event = (at: number): HookEventParams => ({
  agent: 'claude',
  event: 'Stop',
  payload: { session_id: 'a' },
  sessionEnv: null,
  configDir: null,
  ancestors: [],
  at,
});

describe('spool', () => {
  it('returns spooled events oldest first and empties the spool', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sessionhub-spool-')), 'state', 'spool.jsonl');
    appendToSpool(file, event(2));
    appendToSpool(file, event(1));
    expect(drainSpool(file).map((item) => item.at)).toEqual([1, 2]);
    expect(existsSync(file)).toBe(false);
    expect(drainSpool(file)).toEqual([]);
  });
});
