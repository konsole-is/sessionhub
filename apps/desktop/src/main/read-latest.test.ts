import { expect, it } from 'vitest';
import { readLatest } from './read-latest.ts';

it('reads one time more, not once for each change, while a read runs', async () => {
  const reads: PromiseWithResolvers<void>[] = [];
  const read = readLatest(() => {
    const next = Promise.withResolvers<void>();
    reads.push(next);
    return next.promise;
  });
  read();
  read();
  read();
  expect(reads).toHaveLength(1);
  reads[0]!.resolve();
  await expect.poll(() => reads.length).toBe(2);
  reads[1]!.resolve();
  await new Promise((resolve) => setTimeout(resolve));
  expect(reads).toHaveLength(2);
});

it('reads again after a read that failed', async () => {
  let reads = 0;
  const read = readLatest(async () => {
    reads++;
    throw new Error('disconnected');
  });
  read();
  await new Promise((resolve) => setTimeout(resolve));
  read();
  expect(reads).toBe(2);
});
