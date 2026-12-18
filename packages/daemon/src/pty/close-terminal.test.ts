import { setTimeout as sleep } from 'node:timers/promises';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAlive } from '../../test/helpers.ts';
import { TerminalHost } from './terminal-host.ts';

afterEach(() => void vi.restoreAllMocks());

describe.runIf(process.platform === 'win32')('a closed terminal on Windows', () => {
  it('ends no process by its id', async () => {
    const kill = vi.spyOn(process, 'kill');
    const host = new TerminalHost();
    const env = { SystemRoot: process.env.SystemRoot! };
    host.spawn({ id: 'shell', shell: 'cmd.exe', args: [], cwd: tmpdir(), env });
    await host.waitForOutput('shell', 5000);
    host.kill('shell');
    await host.waitForExit('shell', 5000);
    expect(host.isAlive('shell')).toBe(false);
    // node-pty without the patch ends the old process id of the shell after 5 seconds.
    await sleep(6000);
    expect(kill).not.toHaveBeenCalled();
  });

  it('ends a program that goes on, and no program of another terminal', async () => {
    const host = new TerminalHost();
    const cwd = mkdtempSync(join(tmpdir(), 'sessionhub-close-'));
    const env = { SystemRoot: process.env.SystemRoot! };
    /** Starts a program that does not end when its terminal closes, and gives its id. */
    const start = async (id: string) => {
      const code = `process.on('SIGHUP', () => {}); setInterval(() => {}, 1000); console.log('pid=' + process.pid + ';')`;
      host.spawn({ id, shell: process.execPath, args: ['-e', code], cwd, env });
      await expect.poll(() => host.buffer(id), { timeout: 5000 }).toMatch(/pid=\d+;/);
      return Number(/pid=(\d+);/.exec(host.buffer(id))![1]);
    };
    const other = await start('other');
    const closing = await start('closing');
    host.kill('closing');
    await host.waitForExit('closing', 200);
    // Windows itself ends it after 5 seconds.
    await expect.poll(() => isAlive(closing), { timeout: 2000 }).toBe(false);
    expect(isAlive(other)).toBe(true);
    host.kill('other');
    await host.waitForExit('other', 200);
  });

  it('leaves no program behind when the daemon stops', async () => {
    const host = new TerminalHost();
    const env = { SystemRoot: process.env.SystemRoot! };
    const code = `process.on('SIGHUP', () => {}); setInterval(() => {}, 1000); console.log('pid=' + process.pid + ';')`;
    host.spawn({ id: 't', shell: process.execPath, args: ['-e', code], cwd: tmpdir(), env });
    await expect.poll(() => host.buffer('t'), { timeout: 5000 }).toMatch(/pid=\d+;/);
    const pid = Number(/pid=(\d+);/.exec(host.buffer('t'))![1]);
    const start = performance.now();
    await host.killAll();
    // Windows itself ends it after 5 seconds.
    expect(performance.now() - start).toBeLessThan(4000);
    await expect.poll(() => isAlive(pid), { timeout: 500 }).toBe(false);
  });
});
