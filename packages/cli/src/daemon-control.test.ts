import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { daemonArgs } from './daemon-control.ts';

const module = new URL('./daemon-control.ts', import.meta.url).href;

/** Pauses, in milliseconds, that a starter makes around its file operations. */
interface Delays {
  /** After it first reads the lock. */
  afterLockRead?: number;
  /** Before it removes the lock. */
  beforeLockRemove?: number;
  /** After it removes the breaker file. */
  afterBreakerRemove?: number;
}

/**
 * A starter process that takes the start lock at `startAt`, holds it, and prints whether
 * it got it. `delays` slows its file operations, to force an order of events.
 */
function starter(dir: string, startAt: number, delays: Delays = {}): Promise<boolean> {
  const lock = join(dir, 'daemon-start.lock');
  const script = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const delays = ${JSON.stringify(delays)};
    const lock = ${JSON.stringify(lock)};
    const sleep = (ms) => ms && Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    const { readFileSync, rmSync } = fs;
    let reads = 0;
    fs.readFileSync = (path, ...rest) => {
      const result = readFileSync(path, ...rest);
      if (path === lock && reads++ === 0) sleep(delays.afterLockRead);
      return result;
    };
    fs.rmSync = (path, ...rest) => {
      if (path === lock) sleep(delays.beforeLockRemove);
      rmSync(path, ...rest);
      if (path === lock + '.break') sleep(delays.afterBreakerRemove);
    };
    syncBuiltinESMExports();
    const { takeStartLock } = await import(${JSON.stringify(module)});
    while (Date.now() < ${startAt}) {}
    const taken = takeStartLock({ log: ${JSON.stringify(join(dir, 'daemon.log'))} });
    const until = Date.now() + 400;
    while (Date.now() < until) {}
    process.stdout.write(taken ? 'got' : 'no');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script]);
  let out = '';
  child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => process.stderr.write(chunk));
  return new Promise((resolve) => child.on('exit', () => resolve(out === 'got')));
}

/** A folder with a start lock of a process that does not live. */
function staleLockDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sessionhub-lock-'));
  writeFileSync(join(dir, 'daemon-start.lock'), '999999999');
  return dir;
}

describe('takeStartLock', () => {
  it('gives a stale lock to one of several starters at once', async () => {
    for (let trial = 0; trial < 8; trial++) {
      const dir = staleLockDir();
      const startAt = Date.now() + 1500;
      const holders = (
        await Promise.all(Array.from({ length: 6 }, () => starter(dir, startAt)))
      ).filter(Boolean).length;
      rmSync(dir, { recursive: true, force: true });
      expect(holders, `trial ${trial}`).toBe(1);
    }
  }, 90_000);

  it('does not remove the fresh lock of a starter that broke the stale lock first', async () => {
    // B reads the stale lock, then pauses. A breaks it and pauses before it creates its
    // own lock. B takes the breaker while no lock exists, and removes slowly.
    for (let trial = 0; trial < 3; trial++) {
      const dir = staleLockDir();
      const startAt = Date.now() + 1500;
      const holders = (
        await Promise.all([
          starter(dir, startAt + 5, { afterBreakerRemove: 80 }),
          starter(dir, startAt, { afterLockRead: 30, beforeLockRemove: 100 }),
        ])
      ).filter(Boolean).length;
      rmSync(dir, { recursive: true, force: true });
      expect(holders, `trial ${trial}`).toBe(1);
    }
  }, 60_000);
});

describe('the memory limit of the daemon', () => {
  const limit = '--max-semi-space-size=8';

  it('goes to Node.js before the script', () => {
    const args = daemonArgs({ command: 'node', args: ['/repo/bin/sessionhub.js'] });
    expect(args).toEqual([limit, '/repo/bin/sessionhub.js', 'daemon', 'run']);
  });

  it('is not an argument of a packaged launcher, which takes only CLI arguments', () => {
    expect(daemonArgs({ command: '/app/bin/sessionhub', args: [] })).toEqual(['daemon', 'run']);
  });

  it.skipIf(process.platform === 'win32')(
    'comes from the packaged launcher, for the daemon only',
    () => {
      const app = mkdtempSync(join(tmpdir(), 'sessionhub-launcher-'));
      const launcher = join(app, 'resources', 'bin', 'sessionhub');
      mkdirSync(join(app, 'resources', 'bin'), { recursive: true });
      cpSync(
        fileURLToPath(new URL('../../../apps/desktop/build/bin/sessionhub', import.meta.url)),
        launcher,
      );
      writeFileSync(join(app, 'sessionhub-app'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', {
        mode: 0o755,
      });
      const run = (...args: string[]) =>
        execFileSync('sh', [launcher, ...args], { encoding: 'utf8' })
          .trim()
          .split('\n');
      expect(run('daemon', 'run')).toEqual([
        limit,
        expect.stringMatching(/cli\.js$/),
        'daemon',
        'run',
      ]);
      expect(run('hook', 'claude', 'a b')).toEqual([
        expect.stringMatching(/cli\.js$/),
        'hook',
        'claude',
        'a b',
      ]);
      rmSync(app, { recursive: true, force: true });
    },
  );
});
