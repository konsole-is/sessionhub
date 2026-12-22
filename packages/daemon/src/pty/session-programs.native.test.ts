import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { assert, expect, it } from 'vitest';
import { macProcessInfo } from '@sessionhub/protocol/node';
import { endWindowsProgram, windowsProgramsAtStop } from '@sessionhub/protocol/windows';
import { readProcesses } from './background-commands.ts';
import { ProcessFamily, trackSessionPrograms } from './session-programs.ts';

async function identity(pid: number) {
  if (process.platform === 'darwin') return macProcessInfo(pid);
  const rows = process.platform === 'win32' ? windowsProgramsAtStop() : await readProcesses();
  return rows.find((row) => row.pid === pid);
}

function start(owner?: string, ignoreTerm = false) {
  const script = `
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
