import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const module = new URL('./daemon-control.ts', import.meta.url).href;

/** A starter process that takes the start lock at `startAt`, holds it, and prints whether it got it. */
function starter(dir: string, startAt: number): Promise<boolean> {
  const script = `
    const { takeStartLock } = await import(${JSON.stringify(module)});
    while (Date.now() < ${startAt}) {}
    const lock = takeStartLock({ log: ${JSON.stringify(join(dir, 'daemon.log'))} });
    const until = Date.now() + 300;
    while (Date.now() < until) {}
    process.stdout.write(lock ? 'got' : 'no');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script]);
  let out = '';
  child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
  return new Promise((resolve) => child.on('exit', () => resolve(out === 'got')));
}

describe('takeStartLock', () => {
  it('gives a stale lock to one of several starters at once', async () => {
    for (let trial = 0; trial < 12; trial++) {
      const dir = mkdtempSync(join(tmpdir(), 'sessionhub-lock-'));
      // The process id of no live process.
      writeFileSync(join(dir, 'daemon-start.lock'), '999999999');
      const startAt = Date.now() + 1500;
      const holders = (
        await Promise.all(Array.from({ length: 6 }, () => starter(dir, startAt)))
      ).filter(Boolean).length;
      rmSync(dir, { recursive: true, force: true });
      expect(holders, `trial ${trial}`).toBe(1);
    }
  }, 90_000);
});
