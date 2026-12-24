import { expect, it } from 'vitest';
import type { RestartStatus, Session } from '@sessionhub/protocol';
import { lookAgain } from './look-again.ts';

function run(live: Session[]) {
  const calls: string[] = [];
  const status: RestartStatus = { safe: true, midTurn: [], live, needsReopen: [] };
  const result = lookAgain(
    {
      restartStatus: async () => status,
      restartDaemon: async () => void calls.push('restart'),
    },
    async () => void calls.push('read PATH'),
  );
  return { calls, result };
}

it('reads PATH before the daemon that needs it starts', async () => {
  const { calls, result } = run([]);
  expect(await result).toBe(true);
  expect(calls).toEqual(['read PATH', 'restart']);
});

it('does not stop a live session, also when a restart cuts no work off', async () => {
  const { calls, result } = run([{ id: 's1', state: 'idle' } as Session]);
  expect(await result).toBe(false);
  expect(calls).not.toContain('restart');
});
