import { describe, expect, it } from 'vitest';
import { TerminalHost } from './terminal-host.ts';

const spawnSleep = (host: TerminalHost, id: string, seconds: number) =>
  host.spawn({
    id,
    shell: '/bin/sh',
    args: ['-c', `sleep ${seconds}`],
    cwd: process.cwd(),
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
  });

describe('TerminalHost', () => {
  it('keeps a new process when the old process with the same id exits late', async () => {
    const host = new TerminalHost();
    const exits: string[] = [];
    host.on('exit', (id) => exits.push(id));
    spawnSleep(host, 'shell-1', 0.3);
    spawnSleep(host, 'shell-1', 30);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(host.isAlive('shell-1')).toBe(true);
    expect(exits).toEqual([]);
    host.kill('shell-1');
    await host.waitForExit('shell-1', 2000);
    expect(host.isAlive('shell-1')).toBe(false);
    expect(exits).toEqual(['shell-1']);
  });
});
