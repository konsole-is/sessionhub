import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { assert, expect, it } from 'vitest';
import { macProcessInfo } from '@sessionhub/protocol/node';
import {
  endWindowsProgram,
  windowsProcessExit,
  windowsProcessStart,
  windowsProgramRuns,
  windowsProgramsAtStop,
  windowsSessionJob,
} from '@sessionhub/protocol/windows';
import { readProcesses } from './background-commands.ts';
import { ProcessFamily, trackSessionPrograms } from './session-programs.ts';

async function identity(pid: number) {
  if (process.platform === 'darwin') return macProcessInfo(pid);
  const rows = process.platform === 'win32' ? windowsProgramsAtStop() : await readProcesses();
  return rows.find((row) => row.pid === pid);
}

function start(owner?: string, ignoreTerm = false, exitCode = 0) {
  const script = `
    process.exitCode = ${exitCode};
    if (${ignoreTerm}) process.on('SIGTERM', () => {});
    process.stdout.write('!');
    process.stdin.pipe(process.stdout);
  `;
  return spawn(process.execPath, ['-e', script], {
    env: { ...process.env, SESSIONHUB_PROCESS_OWNER: owner },
  });
}

async function expectResponsive(child: ReturnType<typeof start>) {
  expect(child.exitCode).toBeNull();
  expect(child.signalCode).toBeNull();
  const reply = once(child.stdout, 'data');
  child.stdin.write('?');
  expect(String((await reply)[0])).toBe('?');
}

it.runIf(process.platform === 'win32')(
  'tracks only the matching process in a Windows job until it exits',
  async () => {
    const job = windowsSessionJob();
    const child = start();
    try {
      await once(child.stdout, 'data');
      const pid = child.pid!;
      const started = windowsProcessStart(pid);
      assert(started);
      const stale = String(BigInt(started) - 1n);
      expect(job.add(pid, stale)).toBe(false);
      expect(job.remain()).toBe(false);
      expect(job.add(pid, started)).toBe(true);
      expect(job.includes(pid, started)).toBe(true);
      expect(job.counts()).toEqual({ total: 1, active: 1 });
      expect(job.includes(pid, stale)).toBe(false);
      expect(job.remain()).toBe(true);
      using exit = windowsProcessExit(pid);
      const exited = once(child, 'exit');
      child.stdin.end();
      await exited;
      expect(exit.wait(5000)).toBe(true);
      expect(windowsProcessStart(pid)).toBe(started);
      expect(job.includes(pid, started)).toBe(false);
      await expect.poll(() => job.remain()).toBe(false);
      expect(job.counts()).toEqual({ total: 1, active: 0 });
    } finally {
      child.kill();
      job.close();
    }
  },
);

it.runIf(process.platform === 'win32').each([0, 259])(
  'tells a Windows program that exited with code %i from a running one while a handle keeps its start time',
  async (exitCode) => {
    const job = windowsSessionJob();
    const child = start(undefined, false, exitCode);
    try {
      await once(child.stdout, 'data');
      const pid = child.pid!;
      const started = windowsProcessStart(pid);
      assert(started);
      expect(windowsProgramRuns(pid, started)).toBe(true);
      expect(windowsProgramRuns(pid, String(BigInt(started) - 1n))).toBe(false);
      using exit = windowsProcessExit(pid);
      child.stdin.end();
      expect(await once(child, 'exit')).toEqual([exitCode, null]);
      expect(exit.wait(5000)).toBe(true);
      expect(windowsProcessStart(pid)).toBe(started);
      expect(job.add(pid, started)).toBe(false);
      expect(windowsProgramRuns(pid, started)).toBe(false);
    } finally {
      child.kill();
      job.close();
    }
  },
);

it('stops the marked program and spares a live PID whose start time differs by one tick', async () => {
  const session = randomUUID();
  const before = Date.now();
  const other = start();
  const owned = start(session);
  const exited = once(owned, 'exit');
  try {
    await Promise.all([once(other.stdout, 'data'), once(owned.stdout, 'data')]);
    const pid = other.pid!;
    const info = await identity(pid);
    expect(info?.ppid).toBe(process.pid);
    assert(info?.started);
    const started = BigInt(info.started);
    if (process.platform === 'darwin' || process.platform === 'win32') {
      const time =
        process.platform === 'darwin'
          ? Number(started / 1000n)
          : Date.UTC(1601, 0, 1) + Number(started / 10000n);
      expect(time).toBeGreaterThanOrEqual(before - 100);
      expect(time).toBeLessThanOrEqual(Date.now() + 100);
    }

    const stale = String(started - 1n);
    const family = new ProcessFamily();
    family.known.set(pid, stale);
    const stop = await trackSessionPrograms(session, [], family);
    const marked = await identity(owned.pid!);
    assert(marked?.started);
    expect(family.known.get(owned.pid!)).toBe(marked.started);
    expect(family.known.get(pid)).toBe(stale);
    if (process.platform === 'win32') endWindowsProgram(pid, stale);
    await stop();
    await exited;
    await expectResponsive(other);
  } finally {
    owned.kill();
    other.kill();
  }
});

it('forces a stubborn program to exit and spares a known PID marked for another session', async () => {
  const session = randomUUID();
  const owned = start(session, true);
  const other = start(randomUUID());
  const exited = once(owned, 'exit');
  try {
    await Promise.all([once(owned.stdout, 'data'), once(other.stdout, 'data')]);
    const info = await identity(other.pid!);
    assert(info?.started);
    const family = new ProcessFamily();
    family.known.set(other.pid!, info.started);
    const stop = await trackSessionPrograms(session, [], family);
    await stop();
    await exited;
    if (process.platform === 'win32') expect(owned.exitCode).toBe(1);
    else expect(owned.signalCode).toBe('SIGKILL');
    await expectResponsive(other);
  } finally {
    owned.kill('SIGKILL');
    other.kill();
  }
});
