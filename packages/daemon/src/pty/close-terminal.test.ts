import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { TerminalHost } from './terminal-host.ts';

afterEach(() => void vi.restoreAllMocks());

it.runIf(process.platform === 'win32')(
  'ends no process by its id after a terminal closed, on Windows',
  async () => {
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
  },
);
