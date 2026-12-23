import { setTimeout as sleep } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import xterm from '@xterm/headless';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAlive } from '../../test/helpers.ts';
import { Scrollback } from './scrollback.ts';
import { ProcessFamily, trackSessionPrograms } from './session-programs.ts';
import { TerminalHost } from './terminal-host.ts';

afterEach(() => void vi.restoreAllMocks());

it.runIf(process.platform === 'linux').each([true, false])(
  'drains paused output before reporting shell exit (surviving child: %s)',
  async (survivingChild) => {
    const host = new TerminalHost();
    const family = new ProcessFamily();
    const events: string[] = [];
    host.on('data', (_id, data) => events.push(data));
    host.on('exit', (_id, code) => events.push(`exit ${code}`));
    const append = Scrollback.prototype.append;
    vi.spyOn(Scrollback.prototype, 'append').mockImplementationOnce(function (
      this: Scrollback,
      data,
    ) {
      append.call(this, 'x'.repeat(3_100_000) + data);
    });
    // Keep the PTY paused past both the shell status poll and node-pty's close timeout.
    vi.spyOn(xterm.Terminal.prototype, 'write').mockImplementationOnce((_data, done) => {
      setTimeout(() => done?.(), 500);
    });
    const background = survivingChild ? "trap '' HUP; sleep 10 </dev/null >/dev/null 2>&1 &" : '';
    host.spawn({
      id: 'shell',
      shell: '/bin/sh',
      cwd: tmpdir(),
      env: {},
      family,
      args: ['-c', `${background} printf ready; read line; printf 'last line'; exit 7`],
    });
    try {
      await host.waitForOutput('shell', 2000);
      host.write('shell', '\r');
      await host.waitForExit('shell', 3000);
      if (survivingChild) expect(family.reapers.size).toBe(1);
      expect(events.join('')).toMatch(/ready.*last lineexit 7$/s);
      expect(host.isAlive('shell')).toBe(false);
    } finally {
      await host.killAll();
      const stop = await trackSessionPrograms(randomUUID(), [], family);
      await stop();
    }
    expect(family.reapers.size).toBe(0);
    expect(events.filter((event) => event === 'exit 7')).toHaveLength(1);
  },
);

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

  it('ends a program of the terminal that never ran, and no other one', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'sessionhub-close-'));
    const script = join(folder, 'start.cjs');
    const protocol = fileURLToPath(new URL('../../../protocol/package.json', import.meta.url));
    // The script starts a program that waits before its first step, writes its id to a file,
    // and ends. Windows gives the program the output of the script, so a pipe stays open.
    writeFileSync(
      script,
      `const koffi = require('node:module').createRequire(${JSON.stringify(protocol)})('koffi');
      const create = koffi.load('kernel32.dll').func(
        'bool __stdcall CreateProcessW(void*, _Inout_ char16*, void*, void*, bool, uint32, void*, void*, uint8*, _Out_ uint8*)');
      const startup = Buffer.alloc(104);
      startup.writeUInt32LE(startup.length);
      const started = Buffer.alloc(24);
      const CREATE_SUSPENDED = 4;
      create(null, ['whoami.exe'], null, null, false, CREATE_SUSPENDED, null, null, startup, started);
      require('node:fs').writeFileSync(process.argv[2], String(started.readUInt32LE(16)));
      console.log('script done');`,
    );
    const idIn = (file: string) => Number(readFileSync(join(folder, file), 'utf8'));
    execFileSync(process.execPath, [script, join(folder, 'other')], { stdio: 'ignore' });
    const other = idIn('other');
    const host = new TerminalHost();
    try {
      const env = { SystemRoot: process.env.SystemRoot! };
      const args = ['/d', '/k', process.execPath, script, join(folder, 'own')];
      host.spawn({ id: 't', shell: 'cmd.exe', args, cwd: tmpdir(), env });
      // The prompt shows that the script ended.
      await expect.poll(() => host.buffer('t'), { timeout: 5000 }).toMatch(/script done[^]*>/);
      const own = idIn('own');
      expect([isAlive(own), isAlive(other)]).toEqual([true, true]);
      await host.killAll();
      await expect.poll(() => isAlive(own), { timeout: 500 }).toBe(false);
      expect(isAlive(other)).toBe(true);
    } finally {
      process.kill(other);
    }
  });
});
