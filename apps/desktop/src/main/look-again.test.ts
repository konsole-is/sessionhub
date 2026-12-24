import { expect, it } from 'vitest';
import { lookAgain } from './look-again.ts';

it.each([true, false])('reads PATH before the daemon restarts (%s)', async (idle) => {
  const calls: string[] = [];
  const restarts = await lookAgain(
    async () => {
      calls.push('restart');
      return idle;
    },
    async () => void calls.push('read PATH'),
  );
  expect(calls).toEqual(['read PATH', 'restart']);
  expect(restarts).toBe(idle);
});
