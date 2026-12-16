import { describe, expect, it } from 'vitest';
import { FIRST_SNAPSHOT_WAIT_MS } from '@sessionhub/daemon';
import { HOOK_ANSWER_MS } from './hook.ts';

describe('hook deadlines', () => {
  it('waits longer for a hook answer than the daemon waits for the first snapshot', () => {
    expect(FIRST_SNAPSHOT_WAIT_MS).toBeLessThan(HOOK_ANSWER_MS);
  });
});
