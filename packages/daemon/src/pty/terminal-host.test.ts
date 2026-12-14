import { describe, expect, it, vi } from 'vitest';

interface FakePty {
  pid: number;
  killed: string[];
  output: (data: string) => void;
  exit: (exitCode: number) => void;
}

const ptys: FakePty[] = [];

vi.mock('node-pty', () => ({
  spawn: () => {
    const fake: FakePty = { pid: ptys.length + 1, killed: [], output: () => {}, exit: () => {} };
    ptys.push(fake);
    return {
      pid: fake.pid,
      onData: (listener: (data: string) => void) => (fake.output = listener),
      onExit: (listener: (event: { exitCode: number }) => void) =>
        (fake.exit = (exitCode) => listener({ exitCode })),
      kill: (signal: string) => fake.killed.push(signal),
      write: () => {},
      resize: () => {},
    };
  },
}));

vi.mock('./spawn-helper.ts', () => ({ makeSpawnHelperExecutable: () => {} }));

const { TerminalHost } = await import('./terminal-host.ts');

describe('TerminalHost', () => {
  it('kills the old process of a reused id and ignores its late output and exit', () => {
    const host = new TerminalHost();
    const events: string[] = [];
    host.on('data', (id, data) => events.push(`data ${id} ${data}`));
    host.on('exit', (id) => events.push(`exit ${id}`));
    const options = { id: 'shell-1', shell: '/bin/sh', args: [], cwd: '/', env: {} };
    host.spawn(options);
    host.spawn(options);
    const [old, current] = ptys.slice(-2);
    expect(old!.killed).toEqual(['SIGKILL']);

    old!.output('old output');
    old!.exit(0);
    expect(events).toEqual([]);
    expect(host.isAlive('shell-1')).toBe(true);
    expect(host.buffer('shell-1')).toBe('');

    current!.output('new output');
    current!.exit(0);
    expect(events).toEqual(['data shell-1 new output', 'exit shell-1']);
    expect(host.isAlive('shell-1')).toBe(false);
  });
});
