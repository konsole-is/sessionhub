import xterm from '@xterm/headless';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as windows from '@sessionhub/protocol/windows';
import type * as SessionPrograms from './session-programs.ts';
import { currentStart } from './session-programs.ts';
import * as shellState from './shell-state.ts';

interface FakePty {
  input?: string;
  deferResize?: boolean;
  pid: number;
  killed: string[];
  output: (data: string) => void;
  exit: (exitCode: number) => void;
}

const ptys: FakePty[] = [];

vi.mock('node-pty', () => ({
  spawn: (_file: string, _args: string[], options: { cols: number; rows: number }) => {
    const fake: FakePty = { pid: ptys.length + 1, killed: [], output: () => {}, exit: () => {} };
    ptys.push(fake);
    return {
      pid: fake.pid,
      cols: options.cols,
      rows: options.rows,
      onData: (listener: (data: string) => void) => (fake.output = listener),
      onExit: (listener: (event: { exitCode: number }) => void) =>
        (fake.exit = (exitCode) => listener({ exitCode })),
      kill: (signal: string) => fake.killed.push(signal),
      write: (data: string) => {
        fake.input = data;
      },
      pause: () => {},
      resume: () => {},
      resize(cols: number, rows: number) {
        if (fake.deferResize) return;
        this.cols = cols;
        this.rows = rows;
      },
    };
  },
}));

vi.mock('./spawn-helper.ts', () => ({ makeSpawnHelperExecutable: () => {} }));
vi.mock('./session-programs.ts', () => ({ currentStart: vi.fn(() => '10') }));

const { TerminalHost } = await import('./terminal-host.ts');

const { TerminalReplays } = await import('./terminal-replays.ts');

describe('TerminalHost', () => {
  afterEach(() => void vi.restoreAllMocks());

  it('keeps the interactive Bash identity from startup until the terminal exits', async () => {
    const { ProcessFamily } =
      await vi.importActual<typeof SessionPrograms>('./session-programs.ts');
    const family = new ProcessFamily();
    family.job = {
      add: () => true,
      includes: () => true,
      membership: () => true,
      counts: () => null,
      remain: () => true,
      close: vi.fn(),
    };
    const shell = { pid: 107, started: '11' };
    vi.spyOn(family, 'attachWindowsShell').mockReturnValueOnce(false).mockReturnValue(shell);
    vi.spyOn(shellState, 'allowShellStartup').mockImplementation((_file, _mark, attach) =>
      attach(shell.pid),
    );
    vi.spyOn(shellState, 'removeShellState').mockImplementation(() => {});
    vi.spyOn(windows, 'windowsTerminalPrograms').mockReturnValue(null);
    const platform = process.platform;
    vi.useFakeTimers();
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const host = new TerminalHost();
      host.spawn({
        id: 'shell',
        shell: 'bash',
        args: [],
        cwd: '/',
        env: {},
        family,
        stateFile: 'state',
      });
      vi.advanceTimersByTime(25);
      expect(host.windowsShell('shell')).toBeUndefined();
      vi.advanceTimersByTime(25);
      expect(host.interactivePid('shell')).toBe(shell.pid);
      expect(host.windowsShell('shell')).toEqual(shell);
      ptys.at(-1)!.exit(0);
      expect(host.windowsShell('shell')).toBeUndefined();
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
      vi.useRealTimers();
    }
  });

  it('opens at the prompt and lets two panes read earlier rows independently', async () => {
    const host = new TerminalHost();
    host.spawn({ id: 'shell', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    const child = ptys.at(-1)!;
    const lines = Array.from({ length: 3600 }, (_, i) => 'row ' + i + ' ' + 'x'.repeat(60));
    const text = lines.join('\r\n') + '\r\nshell> ';
    child.output(text);
    const opening = host.snapshot('shell', undefined, true);
    child.output('typed');
    const screen = await opening;
    expect(screen.end).toBe(text.length);
    expect(screen.buffer).toContain('shell> ');
    expect(screen.buffer).not.toContain('typed');
    expect(screen.buffer.length).toBeLessThan(32_000);
    expect(screen.replayId).toBeUndefined();
    expect(screen.older).toBeDefined();
    const second = await host.snapshot('shell', undefined, true);
    expect(second.buffer).toContain('shell> typed');
    const firstPage = host.older('shell', screen.older!);
    expect(host.older('shell', second.older!)).toEqual(firstPage);
    let rows: string[] = screen.buffer.match(/row \d+ x+/g)!;
    let before = screen.older;
    while (before) {
      const page = host.older('shell', before);
      expect(page.rows).toBeLessThanOrEqual(256);
      rows = [...page.buffer.match(/row \d+ x+/g)!, ...rows];
      before = page.older;
    }
    expect(rows).toEqual(lines);
    child.output('\x1b[3J');
    expect((await host.snapshot('shell', undefined, true)).older).toBeUndefined();
    expect(host.older('shell', screen.older!).expired).toBe(true);
  });

  it('restores a full-screen prompt, partial escape and underlying shell after redraws', async () => {
    const host = new TerminalHost();
    host.spawn({ id: 'shell', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    const child = ptys.at(-1)!;
    child.output('shell> run\r\n\x1b[?1049h\x1b[?1003h\x1b[?1006h');
    host.resize('shell', 80, 20);
    child.output('\x1b[20;1Hdraft' + '\x1b[Hworking'.repeat(12000) + '\x1b[20;');
    const screen = await host.snapshot('shell', undefined, true);
    expect(screen.buffer.length).toBeLessThan(4096);
    expect(screen.older).toBeUndefined();
    const term = new xterm.Terminal({ cols: 80, rows: 20, allowProposedApi: true });
    const write = (value: string) => new Promise<void>((done) => term.write(value, done));
    await write(screen.buffer + '6H!');
    expect(term.buffer.active.type).toBe('alternate');
    expect(term.buffer.active.getLine(19)?.translateToString(true)).toBe('draft!');
    expect(term.modes.mouseTrackingMode).toBe('any');
    await write('\x1b[?1049lshell> ');
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe('shell> run');
    expect(term.buffer.active.getLine(1)?.translateToString(true)).toBe('shell> ');
    term.dispose();
  });

  it('keeps only unanswered queries when opening at the latest screen', async () => {
    const host = new TerminalHost();
    host.spawn({ id: 'shell', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    const child = ptys.at(-1)!;
    child.output('old\x1b[6n');
    const first = await host.snapshot('shell', undefined, true);
    expect(first.pendingReplies).toEqual(['\x1b[1;4R']);
    host.acknowledge('shell', { generation: first.generation!, end: first.end! });
    child.output('row\r\n'.repeat(3000) + '\x1b[Hnew\x1b[6');
    const partial = await host.snapshot('shell', undefined, true);
    expect(partial.pendingReplies).toEqual([]);
    host.acknowledge('shell', { generation: first.generation!, end: partial.end! });
    child.output('n\x1b]10;#ff0000;?\x07\x1b[5ntext');
    const opening = host.snapshot('shell', undefined, true);
    child.output('\x1b[6n');
    const next = await opening;
    expect(next.pendingReplies).toEqual(['\x1b[1;4R', null, '\x1b[0n']);
    expect(next.buffer).toContain('\x1b]11;?');
    expect(next.buffer).toContain('\x1b]10;#ff0000');
    expect(next.buffer.length).toBeLessThan(4000);
    host.acknowledge('shell', { generation: first.generation!, end: next.end! });
    const last = await host.snapshot('shell', undefined, true);
    expect(last.pendingReplies).toEqual(['\x1b[1;8R']);
    expect(last.buffer).not.toContain('\x1b]11;?');
    expect(last.buffer).toContain('\x1b]10;#ff0000');
  });

  it('requires a shell response even when the terminal echoes the readiness command', async () => {
    const host = new TerminalHost();
    host.spawn({ id: 'shell', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    const child = ptys.at(-1)!;
    const ready = host.confirmShellReady('shell', 25);
    child.output(child.input!);
    await expect(ready).resolves.toBe(false);
    expect(host.listenerCount('data')).toBe(0);
    expect(host.listenerCount('exit')).toBe(0);
  });

  it('stops waiting for shell readiness when the terminal exits', async () => {
    const host = new TerminalHost();
    host.spawn({ id: 'shell', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    const ready = host.confirmShellReady('shell', 20_000);
    ptys.at(-1)!.exit(1);
    await expect(ready).resolves.toBe(false);
  });

  it('can attach another pane when many previous replays are still draining', async () => {
    const replays = new TerminalReplays();
    for (let i = 0; i < 100; i++) {
      const { buffer, replayId } = await replays.start(
        'agent',
        Promise.resolve({ pages: ['old', 'new'].values() }),
      );
      expect(buffer).toBe(replayId ? 'old' : 'oldnew');
    }
    replays.detach('agent');
  });

  it('discards an unfinished snapshot when the client detaches before serialization', async () => {
    const host = new TerminalHost();
    const replays = new TerminalReplays();
    host.spawn({ id: 'agent', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    ptys.at(-1)!.output('x'.repeat(160_000));
    const abandoned = host.snapshot('agent', replays);
    replays.detach('agent');
    const fresh = host.snapshot('agent', replays);
    expect((await abandoned).replayId).toBeUndefined();
    expect((await fresh).replayId).toBeDefined();
    replays.detach('agent');
  });

  it('replays a fixed snapshot for two panes while more output arrives', async () => {
    const host = new TerminalHost();
    const replays = new TerminalReplays();
    host.spawn({ id: 'agent', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    const child = ptys.at(-1)!;
    const output = '星'.repeat(160_000);
    child.output(output);
    const first = await host.snapshot('agent', replays);
    const second = await host.snapshot('agent', replays);
    expect(first.buffer.length).toBeLessThan(output.length);
    expect(first.end).toBe(output.length);
    child.output('another line');
    expect(first.buffer + replays.read('agent', first.replayId!).buffer).toBe(output);
    expect(() => replays.read('agent', first.replayId!)).toThrow();
    expect(() => new TerminalReplays().read('agent', second.replayId!)).toThrow();
    expect(() => replays.read('other', second.replayId!)).toThrow();
    replays.detach('agent');
    expect(() => replays.read('agent', second.replayId!)).toThrow();
    expect((await host.snapshot('agent')).buffer).toBe(output + 'another line');
  });

  it('restores a full-screen prompt drawn once before many partial updates', async () => {
    const host = new TerminalHost();
    host.spawn({ id: 'agent', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    const child = ptys.at(-1)!;
    child.deferResize = true;
    host.resize('agent', 155, 57);
    const prompt = '\x1b[?1049h\x1b[54;1H\x1b[48;5;235m› draft\x1b[0m\x1b[57;1Hshortcuts';
    const updates = '\x1b[1;1Hworking\x1b[54;8H'.repeat(110_000);
    child.output(prompt);
    child.output(updates);
    const snapshot = host.snapshot('agent');
    child.output('!');
    const { buffer, cols, rows, end, sizes } = await snapshot;
    expect(sizes).toEqual([{ offset: 0, cols: 155, rows: 57 }]);
    expect(end).toBe(prompt.length + updates.length);
    const terminal = new xterm.Terminal({ cols, rows, allowProposedApi: true });
    await new Promise<void>((resolve) => terminal.write(buffer + '!', resolve));
    const screen = terminal.buffer.active;
    expect(screen.getLine(53)?.translateToString(true)).toBe('› draft!');
    expect(screen.getLine(53)?.getCell(0)?.getBgColor()).toBe(235);
    expect(screen.getLine(56)?.translateToString(true)).toBe('shortcuts');
    expect(screen.getLine(0)?.translateToString(true)).toBe('working');
    terminal.dispose();
  });

  it('restores full-screen mouse reporting when a client reattaches after output was trimmed', async () => {
    const host = new TerminalHost();
    host.spawn({ id: 'agent', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    const child = ptys.at(-1)!;
    const modes = '\x1b[?1049h\x1b[?1003h\x1b[?1006h';
    child.output(modes.slice(0, 5));
    child.output(modes.slice(5));
    const output = 'a'.repeat(2_000_000);
    child.output(output);
    const snapshot = await host.snapshot('agent');
    const terminal = new xterm.Terminal({ cols: 120, rows: 32, allowProposedApi: true });
    await new Promise<void>((resolve) => terminal.write(snapshot.buffer, resolve));
    expect(terminal.buffer.active.type).toBe('alternate');
    expect(terminal.modes.mouseTrackingMode).toBe('any');
    expect(snapshot.buffer).toContain('\x1b[?1006h');
    terminal.dispose();
    expect(snapshot.end).toBe(modes.length + output.length);
    expect(host.buffer('agent')).toBe(output);
    child.output('\x1b[?1006l\x1b[?1003l\x1b[?1049l');
    child.output(output);
    expect((await host.snapshot('agent')).buffer).toBe(output);
  });

  it.skipIf(process.platform === 'win32')(
    'does not signal a reused shell PID while the exit event is pending',
    async () => {
      const host = new TerminalHost();
      host.spawn({ id: 'shell', shell: '/bin/sh', args: [], cwd: '/', env: {} });
      const shell = ptys.at(-1)!;
      vi.mocked(currentStart).mockReturnValueOnce('11').mockReturnValueOnce('11');
      expect(host.shellIdentity('shell')).toEqual({ pid: shell.pid, started: '10' });
      host.kill('shell');
      await host.waitForExit('shell', 10);
      expect(shell.killed).toEqual([]);
      shell.exit(0);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'does not use a later process to fill in an unreadable shell identity',
    () => {
      const host = new TerminalHost();
      vi.mocked(currentStart).mockReturnValueOnce(undefined);
      host.spawn({ id: 'shell', shell: '/bin/sh', args: [], cwd: '/', env: {} });
      const shell = ptys.at(-1)!;
      expect(host.shellIdentity('shell')).toBeNull();
      host.kill('shell');
      expect(shell.killed).toEqual([]);
      shell.exit(0);
    },
  );

  it('kills the old process of a reused id and ignores its late output and exit', () => {
    const host = new TerminalHost();
    const events: string[] = [];
    host.on('data', (id, data) => events.push(`data ${id} ${data}`));
    host.on('exit', (id) => events.push(`exit ${id}`));
    const options = { id: 'shell-1', shell: '/bin/sh', args: [], cwd: '/', env: {} };
    host.spawn(options);
    host.spawn(options);
    const [old, current] = ptys.slice(-2);
    expect(old!.killed).toEqual([process.platform === 'win32' ? undefined : 'SIGKILL']);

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

  it.runIf(process.platform === 'win32')(
    'closes a terminal once on Windows, and ends no process by its id',
    async () => {
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
      const host = new TerminalHost();
      host.spawn({ id: 'shell-1', shell: 'bash.exe', args: [], cwd: '/', env: {} });
      const shell = ptys.at(-1)!;
      host.kill('shell-1');
      host.kill('shell-1');
      await host.waitForExit('shell-1', 10);
      expect(shell.killed).toEqual([undefined]);
      expect(kill).not.toHaveBeenCalled();
    },
  );

  it('gives each output its start position, and the buffer its end position', async () => {
    const host = new TerminalHost();
    const starts: number[] = [];
    host.on('data', (_id, _data, start) => starts.push(start));
    host.spawn({ id: 'shell-2', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    const pty = ptys.at(-1)!;
    pty.output('ab');
    pty.output('cde');
    expect(starts).toEqual([0, 2]);
    expect(await host.snapshot('shell-2')).toMatchObject({ buffer: 'abcde', end: 5 });
  });

  it('distinguishes unanswered startup queries from history for each shell process', async () => {
    const host = new TerminalHost();
    const shell = { id: 'shell', shell: '/bin/sh', args: [], cwd: '/', env: {} };
    host.spawn(shell);
    host.write('shell', 'start\r');
    ptys.at(-1)!.output('\x1b[6n');
    const first = await host.snapshot('shell');
    expect(first.replyFrom).toBe(0);
    ptys.at(-1)!.output('new\x1b[6n');
    expect(host.acknowledge('shell', { generation: first.generation!, end: 4 })).toBe(true);
    host.acknowledge('shell', { generation: first.generation!, end: 1 });
    expect((await host.snapshot('shell', new TerminalReplays())).replyFrom).toBe(4);
    ptys.at(-1)!.exit(0);
    host.spawn(shell);
    ptys.at(-1)!.output('\x1b[6n');
    expect(host.acknowledge('shell', { generation: first.generation!, end: 4 })).toBe(false);
    expect((await host.snapshot('shell')).replyFrom).toBe(0);
  });

  it('keeps only the unanswered query after trimming old redraws', async () => {
    const host = new TerminalHost();
    host.spawn({ id: 'shell', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    const child = ptys.at(-1)!;
    child.output('redraw\r'.repeat(100));
    child.output('x'.repeat(1_999_950) + 'old\x1b[6n');
    const first = await host.snapshot('shell');
    host.acknowledge('shell', { generation: first.generation!, end: first.end! });
    const pending = 'new\x1b]11;?\x07';
    child.output(pending);
    const next = await host.snapshot('shell');
    expect(next.replayStart).toBeGreaterThan(0);
    expect(next.buffer.slice(next.replyFrom)).toBe(pending);
    expect(next.replayStart! + next.replyFrom!).toBe(first.end);
  });

  it('skips restored focus tracking even when the last reply predates retained output', async () => {
    const host = new TerminalHost();
    host.spawn({ id: 'shell', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    const child = ptys.at(-1)!;
    child.output('\x1b[?1004h');
    const first = await host.snapshot('shell');
    host.acknowledge('shell', { generation: first.generation!, end: first.end! });
    child.output('redraw\r'.repeat(100));
    const retained = '\x1b[6n' + 'x'.repeat(1_999_950) + '\x1b[?1004l';
    child.output(retained);
    const next = await host.snapshot('shell');
    expect(next.buffer.slice(0, next.replyFrom)).toContain('\x1b[?1004h');
    expect(next.buffer.slice(next.replyFrom)).toBe(retained);
  });

  it('gives the current size of the terminal with its snapshot', async () => {
    const host = new TerminalHost();
    host.spawn({ id: 'shell-3', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    expect(await host.snapshot('shell-3')).toMatchObject({ cols: 120, rows: 32 });
    host.resize('shell-3', 147, 47);
    expect(await host.snapshot('shell-3')).toMatchObject({ cols: 147, rows: 47 });
  });

  it('identifies the shell that produced each snapshot, exit and output after a restart', async () => {
    const host = new TerminalHost();
    const options = { id: 'shell', shell: '/bin/sh', args: [], cwd: '/', env: {} };
    const generations: number[] = [];
    host.on('data', (_id, _data, _start, generation) => generations.push(generation));
    host.on('exit', (_id, _code, generation) => generations.push(generation));
    host.spawn(options);
    ptys.at(-1)!.output('old');
    const first = host.snapshot('shell');
    ptys.at(-1)!.exit(0);
    host.spawn(options);
    ptys.at(-1)!.output('new');
    const old = (await first).generation!;
    const current = (await host.snapshot('shell')).generation!;
    expect(current).toBeGreaterThan(old);
    expect(generations).toEqual([old, old, current]);
  });

  it('answers from the last batched read of the foreground groups, as on macOS', async () => {
    const groups = new Map<number, number>();
    const reads: number[][] = [];
    const host = new TerminalHost({
      readForegroundGroups: async (pids) => {
        reads.push(pids);
        return new Map(groups);
      },
    });
    const options = { shell: '/bin/sh', args: [], cwd: '/', env: {} };
    host.spawn({ ...options, id: 'agent-1' });
    host.spawn({ ...options, id: 'agent-2' });
    const [first, second] = [host.pid('agent-1')!, host.pid('agent-2')!];
    expect(host.runsJob('agent-1')).toBeNull();
    groups.set(first, first).set(second, second + 100);
    await host.refreshForeground();
    expect(reads.at(-1)).toEqual([first, second]);
    expect([host.runsJob('agent-1'), host.runsJob('agent-2')]).toEqual([false, true]);
    // The agent exits, but the cache still says it runs until the next read.
    groups.set(second, second);
    expect(host.runsJob('agent-2')).toBe(true);
    await host.refreshForeground();
    expect(host.runsJob('agent-2')).toBe(false);
    groups.clear();
    await host.refreshForeground();
    expect(host.runsJob('agent-1')).toBeNull();
  });

  it('reads the foreground groups again after a failed read', async () => {
    let failures = 1;
    const host = new TerminalHost({
      readForegroundGroups: async ([pid]) => (failures-- > 0 ? null : new Map([[pid!, pid! + 1]])),
    });
    host.spawn({ id: 'agent-1', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    await host.refreshForeground();
    expect(host.runsJob('agent-1')).toBe(true);
  });

  it('forgets the foreground group when each read fails', async () => {
    let fails = false;
    const host = new TerminalHost({
      readForegroundGroups: async ([pid]) => (fails ? null : new Map([[pid!, pid! + 1]])),
    });
    host.spawn({ id: 'agent-1', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    await host.refreshForeground();
    fails = true;
    await host.refreshForeground();
    expect(host.runsJob('agent-1')).toBeNull();
  });

  it('keeps a repeated read when a read that started before it ends later', async () => {
    const pending: Array<(groups: Map<number, number> | null) => void> = [];
    const asked: number[][] = [];
    const host = new TerminalHost({
      readForegroundGroups: (pids) => {
        asked.push(pids);
        return new Promise((resolve) => pending.push(resolve));
      },
    });
    const options = { shell: '/bin/sh', args: [], cwd: '/', env: {} };
    host.spawn({ ...options, id: 'agent-1' });
    const first = host.pid('agent-1')!;
    const repeated = host.refreshForeground();
    host.spawn({ ...options, id: 'agent-2' });
    const second = host.pid('agent-2')!;
    const other = host.refreshForeground();
    pending[0]!(null);
    await vi.waitFor(() => expect(pending).toHaveLength(3));
    expect(asked[2]).toEqual([first, second]);
    // Both agents exited before the repeated read.
    pending[2]!(
      new Map([
        [first, first],
        [second, second],
      ]),
    );
    await repeated;
    pending[1]!(
      new Map([
        [first, first + 1],
        [second, second + 1],
      ]),
    );
    await other;
    expect([host.runsJob('agent-1'), host.runsJob('agent-2')]).toEqual([false, false]);
  });

  it('keeps the newer read when an older read ends later', async () => {
    const pending: Array<(groups: Map<number, number>) => void> = [];
    const host = new TerminalHost({
      readForegroundGroups: () => new Promise((resolve) => pending.push(resolve)),
    });
    host.spawn({ id: 'agent-1', shell: '/bin/sh', args: [], cwd: '/', env: {} });
    const pid = host.pid('agent-1')!;
    const older = host.refreshForeground();
    const newer = host.refreshForeground();
    pending[1]!(new Map([[pid, pid]]));
    await newer;
    pending[0]!(new Map([[pid, pid + 1]]));
    await older;
    expect(host.runsJob('agent-1')).toBe(false);
  });
});
