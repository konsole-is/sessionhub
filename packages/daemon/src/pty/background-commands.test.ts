import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as native from '@sessionhub/protocol/node';
import * as windows from '@sessionhub/protocol/windows';
import * as geminiProcess from '../agents/gemini-process.ts';
import {
  confirmAgy,
  linuxProcess,
  readProcesses,
  antigravityProcesses,
  runsBackgroundCommands,
  type ProcessRow,
} from './background-commands.ts';

const row = (pid: number, ppid: number, pgid: number, tpgid = 0, zombie = false): ProcessRow => ({
  pid,
  ppid,
  pgid,
  tpgid,
  zombie,
});

describe('antigravityProcesses', () => {
  it('only counts a live agy in the foreground group on Unix', () => {
    const shell = row(10, 1, 10, 20);
    const wrapper = row(20, 10, 20);
    const agy = { ...row(21, 20, 20), name: 'agy' };
    expect(antigravityProcesses([shell, wrapper, agy], 10, 'darwin')).toEqual([21]);
    expect(antigravityProcesses([shell, wrapper, { ...agy, pgid: 21 }], 10, 'linux')).toEqual([]);
    const zombie = { ...agy, zombie: true };
    expect(antigravityProcesses([shell, wrapper, zombie], 10, 'linux')).toEqual([]);
    expect(antigravityProcesses([], 10, 'linux')).toBeNull();
    expect(antigravityProcesses([shell], 10, 'linux')).toBeNull();
  });

  it('follows Windows launchers without crossing terminals or looping on reused ids', () => {
    const shell = row(10, 1, 0);
    const wrapper = row(20, 10, 0);
    const agy = { ...row(21, 20, 0), name: 'AGY' };
    expect(antigravityProcesses([shell, wrapper, agy], 10, 'win32')).toEqual([21]);
    expect(antigravityProcesses([shell, { ...wrapper, ppid: 21 }, agy], 10, 'win32')).toEqual([]);
  });

  it('ignores a Windows launcher that predates the shell even when agy started later', () => {
    const shell = { ...row(10, 1, 0), started: '134000000000000001' };
    const wrapper = { ...row(20, 10, 0), started: '134000000000000000' };
    const agy = { ...row(21, 20, 0), name: 'agy', started: '134000000000000002' };
    expect(antigravityProcesses([shell, wrapper, agy], 10, 'win32')).toEqual([]);
  });

  it('keeps a Windows agy that started at the same time as the shell', () => {
    const shell = { ...row(10, 1, 0), started: '10' };
    const agy = { ...row(21, 10, 0), name: 'agy', started: '10' };
    expect(antigravityProcesses([shell, agy], 10, 'win32')).toEqual([21]);
  });

  it('rejects a Windows agy older than a known ancestor across unreadable launchers', () => {
    const shell = { ...row(10, 1, 0), started: '10' };
    const client = { ...row(11, 10, 0), started: '134000000000000002' };
    const agy = { ...row(21, 20, 0), name: 'agy', started: '134000000000000001' };
    const rows = [shell, client, row(19, 11, 0), row(20, 19, 0), agy];
    expect(antigravityProcesses(rows, 10, 'win32')).toEqual([]);
  });
});

describe('runsBackgroundCommands', () => {
  const runs = (rows: ProcessRow[], shell: number) => runsBackgroundCommands(rows, shell, 'linux');

  // A terminal shell 10 runs the agent 20 as its foreground job. The agent's MCP server 21
  // stays in the agent's group.
  const agent = [row(10, 1, 10, 20), row(20, 10, 20, 20), row(21, 20, 20, 20)];

  it('is false for an agent with only its own helpers', () => {
    expect(runs(agent, 10)).toBe(false);
  });

  it('is true when the agent runs a command in a group of its own', () => {
    expect(runs([...agent, row(30, 20, 30), row(31, 30, 30)], 10)).toBe(true);
  });

  it('finds a command that a helper of the agent started', () => {
    expect(runs([...agent, row(40, 21, 40)], 10)).toBe(true);
  });

  it('does not count a process of the shell outside the agent, such as a prompt worker', () => {
    expect(runs([...agent, row(50, 10, 50), row(51, 50, 50)], 10)).toBe(false);
  });

  it('does not count a command that ended and waits for its parent', () => {
    expect(runs([...agent, row(60, 20, 60, 0, true)], 10)).toBe(false);
  });

  it('is false when the shell runs no job in the foreground, or is not in the list', () => {
    const idleShell = [row(10, 1, 10, 10), row(70, 10, 70)];
    expect(runs(idleShell, 10)).toBe(false);
    expect(runs(agent, 99)).toBe(false);
  });
});

describe('runsBackgroundCommands on Windows', () => {
  const named = (pid: number, ppid: number, name: string): ProcessRow => ({
    ...row(pid, ppid, 0),
    name,
  });
  // Git Bash 10 runs its real shell 11, which runs the agent 20 through 12. The agent has
  // an MCP server 22 that cmd 21 started.
  const agent = [
    named(10, 1, 'bash'),
    named(11, 10, 'bash'),
    named(12, 11, 'bash'),
    named(20, 12, 'claude'),
    named(21, 20, 'cmd'),
    named(22, 21, 'node'),
  ];

  it('counts a shell below the agent, and not its helpers or the shell of the terminal', () => {
    expect(runsBackgroundCommands(agent, 10, 'win32')).toBe(false);
    expect(runsBackgroundCommands([...agent, named(30, 20, 'bash')], 10, 'win32')).toBe(true);
    expect(runsBackgroundCommands([...agent, named(31, 22, 'pwsh')], 10, 'win32')).toBe(true);
    expect(runsBackgroundCommands(agent.slice(0, 2), 10, 'win32')).toBe(false);
  });

  it('ends when the id of a process that ended makes a ring of parents', () => {
    const ring = [named(10, 20, 'bash'), named(20, 10, 'claude')];
    expect(runsBackgroundCommands(ring, 10, 'win32')).toBe(false);
  });
});

describe('readProcesses', () => {
  it('lists this process with its parent', async () => {
    const own = (await readProcesses()).find((entry) => entry.pid === process.pid);
    expect(own?.ppid).toBe(process.ppid);
    expect(own?.name).toBeTruthy();
  });

  it('distinguishes Windows clients with a reused process id before typing', async () => {
    const platform = process.platform;
    const list = vi.spyOn(windows, 'windowsProcessesWithStartTimes');
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const agy = { pid: 22, ppid: 20, name: 'agy' };
      list.mockReturnValueOnce([{ ...agy, started: '100' }]);
      list.mockReturnValueOnce([{ ...agy, started: '200' }]);
      const before = await readProcesses(true);
      const after = await readProcesses(true);
      expect(before[0]?.started).toBe('100');
      expect(after[0]?.started).toBe('200');
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
      list.mockRestore();
    }
  });

  it('keeps a Windows agy when the launcher ID changes hands after the snapshot', async () => {
    const platform = process.platform;
    const processes = [
      { pid: 10, ppid: 1, name: 'bash', started: '10' },
      { pid: 20, ppid: 10, name: 'sh', started: '20' },
      { pid: 21, ppid: 20, name: 'agy', started: '21' },
    ];
    const list = vi.spyOn(windows, 'windowsProcessesWithStartTimes').mockReturnValue(processes);
    const start = vi
      .spyOn(windows, 'windowsProcessStart')
      .mockImplementation((pid) => (pid === 20 ? '30' : String(pid)));
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      expect(antigravityProcesses(await readProcesses(true), 10)).toEqual([21]);
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
      list.mockRestore();
      start.mockRestore();
    }
  });

  it('allows a membership check during a Windows snapshot for an unreadable start time', async () => {
    const platform = process.platform;
    const client = { pid: 21, ppid: 20, name: 'agy', started: undefined };
    const list = vi
      .spyOn(windows, 'windowsProcessesWithStartTimes')
      .mockImplementation((pinned) => {
        pinned?.(client);
        return [client];
      });
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const checked: number[] = [];
      const rows = await readProcesses(true, (row) => checked.push(row.pid));
      expect(checked).toEqual([21]);
      expect(rows).toEqual([{ ...client, pgid: 0, tpgid: 0 }]);
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
      list.mockRestore();
    }
  });

  it('uses the live macOS wrapper child for input without waiting for ps', async () => {
    const platform = process.platform;
    const reader = vi.spyOn(native, 'macProcessInfo');
    const list = vi.spyOn(native, 'macProcessIds');
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      const entries = [
        { ...row(10, 1, 10, 20), name: 'sh', started: '100' },
        { ...row(20, 10, 20, 20), name: 'wrapper', started: '200' },
        { ...row(22, 20, 20, 20), name: 'agy', started: '300' },
      ];
      list.mockReturnValue(entries.map((entry) => entry.pid));
      reader.mockImplementation((pid) => entries.find((entry) => entry.pid === pid));
      const rows = await readProcesses(true);
      expect(antigravityProcesses(rows, 10)).toEqual([22]);
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
      reader.mockRestore();
      list.mockRestore();
    }
  });

  it.runIf(process.platform === 'linux')('also reads the program name through ps', async () => {
    const platform = process.platform;
    const child = spawn('sleep', ['30']);
    try {
      await new Promise((resolve) => child.once('spawn', resolve));
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      const row = (await readProcesses()).find((entry) => entry.pid === child.pid);
      expect(row).toMatchObject({ name: 'sleep', ppid: process.pid });
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
      child.kill();
    }
  });

  /** Ends a process group, also one that ended already. */
  const end = (group: number) => {
    try {
      process.kill(-group, 'SIGKILL');
    } catch {
      // It ended already.
    }
  };

  // Windows has no process groups.
  it.skipIf(process.platform === 'win32')(
    'lists the parent and the process group of each process',
    async () => {
      // A parent that starts a sleep in a process group of its own, and waits.
      const starter =
        "require('node:child_process').spawn('sleep', ['30'], { detached: true, stdio: 'ignore' }); setInterval(() => {}, 1000);";
      const shell = spawn(process.execPath, ['-e', starter], { detached: true, stdio: 'ignore' });
      let sleep: ProcessRow | undefined;
      try {
        await vi.waitFor(
          async () => {
            // A child can start its own group before it runs sleep.
            sleep = (await readProcesses(true)).find((row) => row.ppid === shell.pid);
            expect(sleep).toBeDefined();
            expect(sleep!.pgid).toBe(sleep!.pid);
            expect(sleep!.name).toBe('sleep');
          },
          { timeout: 10_000 },
        );
        expect(sleep!.pgid).toBe(sleep!.pid);
        expect(sleep!.pgid).not.toBe(shell.pid);
        expect(sleep!.zombie).toBe(false);
      } finally {
        if (sleep) end(sleep.pgid);
        end(shell.pid!);
      }
    },
  );
});

describe.runIf(process.platform === 'linux')('confirmAgy', () => {
  /** Starts a script named agy that runs `next` after a line of input, and gives its process entry. */
  async function startAgy(args: string[], next: string) {
    const dir = mkdtempSync(join(tmpdir(), 'agy-'));
    const file = join(dir, 'agy');
    writeFileSync(file, `#!/bin/sh\necho ready\nread line\n${next}\n`, { mode: 0o755 });
    const child = spawn(file, args);
    await once(child.stdout, 'data');
    return {
      child,
      listed: linuxProcess(child.pid!)!,
      async [Symbol.asyncDispose]() {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
          await once(child, 'exit');
        }
        rmSync(dir, { recursive: true });
      },
    };
  }

  it('tells a status check from a client', async () => {
    await using check = await startAgy(['server', 'status'], 'exit');
    await using client = await startAgy(['--server'], 'exit');
    expect(await confirmAgy(check.listed)).toMatchObject({ name: 'agy', agyCheck: true });
    expect(await confirmAgy(client.listed)).toMatchObject({ name: 'agy', agyCheck: false });
  });

  it('gives the program that a process became after it was listed as agy', async () => {
    await using agy = await startAgy(['server', 'status'], 'exec sleep 30');
    agy.child.stdin.write('go\n');
    await vi.waitFor(() => expect(linuxProcess(agy.child.pid!)?.name).toBe('sleep'));
    const row = await confirmAgy(agy.listed);
    expect(row).toMatchObject({ pid: agy.child.pid, name: 'sleep' });
    expect(row).not.toHaveProperty('agyCheck');
  });

  it('gives nothing for a process that ended after it was listed', async () => {
    await using agy = await startAgy(['server', 'status'], 'exit');
    agy.child.stdin.write('go\n');
    await once(agy.child, 'exit');
    expect(await confirmAgy(agy.listed)).toBeUndefined();
  });

  it.each([
    ['a client', 'a status check', ['--server'], false],
    ['a status check', 'another program', ['server', 'status'], true],
  ])('gives %s that %s became in the same process', async (_next, _first, command, agyCheck) => {
    await using agy = await startAgy(command, 'exit');
    const args = vi.spyOn(geminiProcess, 'isGeminiCheck').mockReturnValueOnce(!agyCheck);
    try {
      expect(await confirmAgy(agy.listed)).toMatchObject({ name: 'agy', agyCheck });
    } finally {
      args.mockRestore();
    }
  });

  it('checks each agy of a scan before it waits for unreadable arguments', async () => {
    await using first = await startAgy(['server', 'status'], 'exit');
    await using second = await startAgy(['server', 'status'], 'exit');
    const beforeWait = new Set<number>();
    let waited = false;
    const args = vi.spyOn(geminiProcess, 'isGeminiCheck').mockImplementation((pid) => {
      if (!waited) beforeWait.add(pid);
      setImmediate(() => (waited = true));
      return undefined;
    });
    try {
      await readProcesses(true);
      for (const { child } of [first, second]) expect(beforeWait).toContain(child.pid);
    } finally {
      args.mockRestore();
    }
  });

  it('counts a live agy with unreadable arguments as a client', async () => {
    await using agy = await startAgy(['server', 'status'], 'exit');
    const args = vi.spyOn(geminiProcess, 'isGeminiCheck').mockReturnValue(undefined);
    try {
      expect(await confirmAgy(agy.listed)).toMatchObject({ name: 'agy', agyCheck: false });
    } finally {
      args.mockRestore();
    }
  });
});
