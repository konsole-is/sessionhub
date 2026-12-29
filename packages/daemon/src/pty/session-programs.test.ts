import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { windowsProgramRuns, windowsProgramsAtStop } from '@sessionhub/protocol/windows';
import {
  macProcessIds,
  macProcessInfo,
  macProcessVariable,
  watchMacForks,
} from '@sessionhub/protocol/node';
import * as processList from './background-commands.ts';
import { ProcessFamily, trackSessionPrograms } from './session-programs.ts';

const daemon = { pid: process.pid, ppid: 0, started: '1' };
const launcher = { pid: 101, ppid: process.pid, started: '10' };
const programs = vi.hoisted(() => [] as { pid: number; ppid: number; started: string }[]);

vi.mock('@sessionhub/protocol/windows', () => ({
  windowsProcesses: () => programs.map((row) => ({ ...row, name: 'bash' })),
  windowsProgramsAtStop: vi.fn(() => programs),
  windowsProcessStart: (pid: number) => programs.find((row) => row.pid === pid)?.started,
  windowsProgramRuns: vi.fn((pid: number, started: string) =>
    programs.some((row) => row.pid === pid && row.started === started),
  ),
  windowsProcessEnvironment: (pid: number) => {
    if (pid === 101 || pid === 107)
      return ['SESSIONHUB_PROCESS_OWNER=own', 'SESSIONHUB_TERMINAL=t'];
    if (pid === 102) return ['SESSIONHUB_PROCESS_OWNER='];
    if (pid === 104) return ['SESSIONHUB_PROCESS_OWNER=other'];
    if (pid === 106) return null;
    return [];
  },
  endWindowsProgram: (pid: number, started: string) => {
    const index = programs.findIndex((row) => row.pid === pid && row.started === started);
    if (index >= 0) programs.splice(index, 1);
  },
}));

vi.mock('node:fs', async (original) => ({ ...(await original<object>()), readFileSync: vi.fn() }));

vi.mock('node:child_process', async (original) => ({
  ...(await original<object>()),
  execFile: (
    _name: string,
    _args: string[],
    _options: object,
    callback: (error: Error, stdout: string) => void,
  ) => callback(new Error('timeout'), `${process.pid} 1 1 1 S Mon Jan 1 10:00:00 2024 node`),
}));

vi.mock('@sessionhub/protocol/node', () => ({
  macProcessIds: vi.fn(() => programs.map((row) => row.pid)),
  macProcessInfo: vi.fn((pid: number) => programs.find((row) => row.pid === pid)),
  macProcessVariable: vi.fn(() => 'SESSIONHUB_PROCESS_OWNER=own'),
  watchMacForks: vi.fn(),
}));

const ids = (...rows: { pid: number }[]) => rows.map((row) => row.pid);

/** Each scan returns the next list. The last list also answers every later scan. */
function mockUnixScans(...scans: processList.ProcessRow[][]) {
  const last = scans.pop()!;
  const read = vi.spyOn(processList, 'readProcesses');
  for (const rows of scans) {
    read.mockResolvedValueOnce(rows);
    vi.mocked(macProcessIds).mockReturnValueOnce(ids(...rows));
  }
  read.mockResolvedValue(last);
  vi.mocked(macProcessIds).mockReturnValue(ids(...last));
}

const platform = process.platform;
beforeEach(() => {
  programs.splice(0, programs.length, daemon, launcher);
  Object.defineProperty(process, 'platform', { value: 'win32' });
});

afterEach(() => {
  vi.mocked(readFileSync).mockReset();
  vi.mocked(macProcessIds).mockReset();
  vi.mocked(macProcessInfo).mockReset();
  vi.mocked(macProcessVariable).mockReset();
  vi.mocked(watchMacForks).mockReset();
  Object.defineProperty(process, 'platform', { value: platform });
  vi.restoreAllMocks();
});

it.each(['linux', 'darwin', 'win32'])(
  'spares a reparented child when a replacement supplied the owner marker on %s',
  async (platform) => {
    Object.defineProperty(process, 'platform', { value: platform });
    const self = { ...daemon, pgid: 1, tpgid: 1 };
    const parent = { ...launcher, pgid: 2, tpgid: 2 };
    const child = { ...parent, pid: 102, ppid: parent.pid, started: '11' };
    const orphan = { ...child, ppid: 1 };
    const replacement = { ...parent, started: '12' };
    const marker = 'SESSIONHUB_PROCESS_OWNER=own';
    programs.splice(1, 1, replacement, orphan);
    if (platform === 'win32')
      vi.mocked(windowsProgramsAtStop).mockReturnValueOnce([self, parent, child]);
    vi.mocked(macProcessInfo)
      .mockReturnValueOnce(self)
      .mockReturnValueOnce(parent)
      .mockReturnValueOnce(child);
    vi.mocked(macProcessVariable).mockImplementation((pid) =>
      pid === parent.pid ? marker : undefined,
    );
    vi.mocked(readFileSync).mockImplementation((path) => {
      if (path === '/proc/101/environ') return Buffer.from(marker + '\0');
      if (path === '/proc/101/stat')
        return '101 (replacement) S ' + '0 '.repeat(18) + replacement.started;
      return Buffer.alloc(0);
    });
    mockUnixScans([self, parent, child], [self, orphan], [self, orphan], [self]);
    const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
    const family = new ProcessFamily();
    const stop = await trackSessionPrograms('own', [], family);
    programs.splice(1, 1);
    await stop();
    expect(family.known.has(child.pid)).toBe(false);
    expect(family.known.has(parent.pid)).toBe(false);
    expect(programs).toContain(orphan);
    expect(signal).not.toHaveBeenCalled();
  },
);

it('remembers Windows descendants across terminal exit and skips reused ids and other sessions', async () => {
  programs.push(
    { pid: 102, ppid: 101, started: '11' },
    { pid: 103, ppid: 101, started: '9' },
    { pid: 104, ppid: 101, started: '12' },
    { pid: 105, ppid: 101, started: '13' },
  );
  const stop = await trackSessionPrograms('own', [launcher], new ProcessFamily());
  programs.splice(1, 1);
  programs.find((row) => row.pid === 105)!.started = '20';
  await stop();
  expect(programs.map((row) => row.pid)).toEqual([process.pid, 103, 104, 105]);
});

it.each([
  ['linux', 'open'],
  ['linux', 'closed'],
  ['darwin', 'open'],
  ['darwin', 'closed'],
])(
  'ignores a daemon child that reused the shell PID before the initial scan on %s with the tab %s',
  async (platform, tab) => {
    Object.defineProperty(process, 'platform', { value: platform });
    const self = { ...daemon, pgid: 1, tpgid: 1 };
    const shell = { ...launcher, pid: 8000001 };
    const replacement = { ...shell, started: '11', pgid: 2, tpgid: 2 };
    programs.push(replacement);
    vi.mocked(macProcessVariable).mockReturnValue(undefined);
    vi.spyOn(processList, 'linuxProcess').mockReturnValue(replacement);
    mockUnixScans([self, replacement], [self, replacement], [self, replacement], [self]);
    const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
    const family = new ProcessFamily();
    if (tab === 'closed') family.closedShells.set(shell.pid, shell.started);
    const stop = await trackSessionPrograms('own', tab === 'open' ? [shell] : [], family);
    await stop();
    expect(signal).not.toHaveBeenCalled();
    expect(family.known.has(shell.pid)).toBe(false);
  },
);

it.each(['known', 'shell', 'descendant'])(
  'spares a reparented child when an unmarked %s PID changed hands mid-scan',
  async (source) => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const self = { ...daemon, pgid: 1, tpgid: 1 };
    const root = { ...launcher, pgid: 2, tpgid: 2 };
    const parent = {
      ...root,
      pid: 102,
      ppid: source === 'descendant' ? root.pid : process.pid,
      started: '11',
    };
    const replacement = { ...parent, started: '12' };
    const child = { ...parent, pid: 103, ppid: parent.pid, started: '13' };
    const orphan = { ...child, ppid: 1 };
    vi.mocked(readFileSync).mockReturnValue(Buffer.alloc(0));
    vi.spyOn(processList, 'linuxProcess').mockImplementation((pid) =>
      [root, replacement, orphan].find((row) => row.pid === pid),
    );
    vi.spyOn(processList, 'readProcesses')
      .mockResolvedValueOnce([self, root, parent, child])
      .mockResolvedValueOnce([self, orphan])
      .mockResolvedValueOnce([self, orphan])
      .mockResolvedValue([self]);
    const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
    const family = new ProcessFamily();
    if (source === 'known') family.known.set(parent.pid, parent.started);
    const shells = source === 'shell' ? [parent] : [root];
    const stop = await trackSessionPrograms('own', shells, family);
    await stop();
    expect(family.known.has(child.pid)).toBe(false);
    expect(signal).not.toHaveBeenCalled();
  },
);

it.each(['linux', 'darwin'])(
  'skips an older process after its parent ID was reused on %s',
  async (platform) => {
    Object.defineProperty(process, 'platform', { value: platform });
    const self = { ...daemon, pgid: 1, tpgid: 1 };
    const parent = { ...launcher, pid: 8000001, pgid: 2, tpgid: 2 };
    const older = { ...parent, pid: 8000002, ppid: parent.pid, started: '9' };
    const child = { ...parent, pid: 8000003, ppid: parent.pid };
    programs.push(older, child, parent);
    vi.spyOn(processList, 'linuxProcess').mockImplementation((pid) =>
      [older, child, parent].find((row) => row.pid === pid),
    );
    vi.mocked(macProcessVariable).mockReturnValue(undefined);
    mockUnixScans([self, older, child, parent]);
    const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
    const stop = await trackSessionPrograms('own', [parent], new ProcessFamily());
    older.ppid = 1;
    child.ppid = 1;
    mockUnixScans([self, older, child], [self, older, child], [self]);
    await stop();
    expect(signal.mock.calls).toEqual([[child.pid, 'SIGTERM']]);
  },
);

it('catches a marked Windows program that appeared between snapshots', async () => {
  const stop = await trackSessionPrograms('own', [launcher], new ProcessFamily());
  programs.splice(1, 1, { ...launcher, started: '20' });
  vi.mocked(windowsProgramsAtStop).mockReturnValueOnce([daemon]);
  await stop();
  expect(programs).toEqual([daemon]);
});

it('tracks both Git Bash processes at launch without attaching another terminal', () => {
  programs.push(
    { pid: 107, ppid: 101, started: '11' },
    { pid: 104, ppid: process.pid, started: '12' },
  );
  const family = new ProcessFamily();
  const add = vi.fn(() => true);
  family.job = { add, includes: () => false, remain: () => false, close: vi.fn() };
  expect(family.attachWindowsShell(107, 'SESSIONHUB_TERMINAL=t')).toBe(true);
  expect(add.mock.calls).toEqual([
    [101, '10'],
    [107, '11'],
  ]);
});

it('skips an unreadable Bash environment but keeps that shell blocked', () => {
  programs.unshift({ pid: 106, ppid: process.pid, started: '12' });
  const family = new ProcessFamily();
  const add = vi.fn(() => true);
  family.job = { add, includes: () => false, remain: () => false, close: vi.fn() };
  expect(family.attachWindowsShell(101, 'SESSIONHUB_TERMINAL=t')).toBe(true);
  expect(add).toHaveBeenCalledExactlyOnceWith(101, '10');
  expect(family.attachWindowsShell(106, 'SESSIONHUB_TERMINAL=t')).toBe(false);
  expect(add).not.toHaveBeenCalledWith(106, '12');
});

it('keeps startup blocked when only the Git Bash launcher joins the job', () => {
  programs.push({ pid: 107, ppid: 101, started: '11' });
  const family = new ProcessFamily();
  family.job = {
    add: (pid) => pid === 101,
    includes: () => false,
    remain: () => false,
    close: vi.fn(),
  };
  expect(family.attachWindowsShell(107, 'SESSIONHUB_TERMINAL=t')).toBe(false);
  expect(family.attachWindowsShell(101, 'SESSIONHUB_TERMINAL=other')).toBe(false);
});

it('keeps waiting when a Windows job still has a process missing from both scans', async () => {
  const family = new ProcessFamily();
  const child = { pid: 108, ppid: launcher.pid, started: '12' };
  const remain = vi.fn(() => programs.includes(child));
  family.job = { add: () => true, includes: (pid) => pid === child.pid, remain, close: vi.fn() };
  const stop = await trackSessionPrograms('own', [launcher], family);
  programs.splice(1, 1, child);
  vi.mocked(windowsProgramsAtStop).mockReturnValueOnce([daemon]).mockReturnValueOnce([daemon]);
  await stop();
  expect(programs).toEqual([daemon]);
});

it('keeps a Windows launcher alive for retry when it cannot join the job', async () => {
  const family = new ProcessFamily();
  family.job = { add: () => false, includes: () => false, remain: () => false, close: vi.fn() };
  await expect(trackSessionPrograms('own', [], family)).rejects.toMatchObject({
    code: 'unavailable',
  });
  expect(programs).toContain(launcher);
});

it('closes when a program exits before it can join the job and its start time stays readable', async () => {
  const family = new ProcessFamily();
  family.job = { add: () => false, includes: () => false, remain: () => false, close: vi.fn() };
  vi.mocked(windowsProgramRuns).mockReturnValueOnce(false);
  const stop = await trackSessionPrograms('own', [], family);
  await stop();
  expect(programs).toEqual([daemon]);
});

it('checks for exit after the final wait before reporting a timeout', async () => {
  const stop = await trackSessionPrograms('own', [launcher], new ProcessFamily());
  vi.mocked(windowsProgramsAtStop)
    .mockReturnValueOnce([daemon, launcher])
    .mockReturnValueOnce([daemon, launcher]);
  vi.spyOn(performance, 'now')
    .mockReturnValueOnce(0)
    .mockReturnValueOnce(1999)
    .mockReturnValue(2050);
  await stop();
  expect(programs).toEqual([daemon]);
});

it('tracks macOS programs when ps fails', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  await expect(processList.readProcesses()).resolves.toEqual([]);
  const family = new ProcessFamily();
  await trackSessionPrograms('own', [], family);
  expect([...family.known]).toEqual([[launcher.pid, launcher.started]]);
});

it.each([[[]], [[launcher.pid]]])(
  'rejects a macOS process list without the daemon (%j)',
  async (list) => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    vi.mocked(macProcessIds).mockClear().mockReturnValue(list);
    const family = new ProcessFamily();
    await expect(trackSessionPrograms('own', [], family)).rejects.toThrow(
      'Could not list processes',
    );
    expect(macProcessIds).toHaveBeenCalledTimes(2);
    expect(family.known.size).toBe(0);
  },
);

it('discards an incomplete macOS scan and tracks only the fresh result', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const self = { ...daemon, pgid: 1, tpgid: 1 };
  const stale = { ...launcher, pgid: 2, tpgid: 2 };
  const child = { ...stale, pid: 102 };
  programs.push(child);
  vi.mocked(macProcessIds).mockReturnValueOnce(ids(stale)).mockReturnValueOnce(ids(self, child));
  const family = new ProcessFamily();
  await trackSessionPrograms('own', [], family);
  expect([...family.known]).toEqual([[child.pid, child.started]]);
});

it('rechecks an empty Unix scan when the parent exits as its child starts', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const self = { ...daemon, pgid: 1, tpgid: 1 };
  const child = { ...launcher, pgid: 2, tpgid: 2 };
  vi.mocked(macProcessIds)
    .mockReturnValueOnce(ids(self))
    .mockReturnValueOnce(ids(self))
    .mockReturnValueOnce(ids(self, child))
    .mockReturnValueOnce(ids(self, child))
    .mockReturnValue(ids(self));
  const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
  const stop = await trackSessionPrograms('own', [], new ProcessFamily());
  await stop();
  expect(signal).toHaveBeenCalledWith(child.pid, 'SIGTERM');
});

it('attempts termination even when a slow process scan takes the entire timeout', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const self = { ...daemon, pgid: 1, tpgid: 1 };
  const child = { ...launcher, pgid: 2, tpgid: 2 };
  vi.mocked(macProcessIds)
    .mockReturnValueOnce(ids(self, child))
    .mockReturnValueOnce(ids(self, child))
    .mockReturnValueOnce(ids(self, child))
    .mockReturnValueOnce(ids(self, child))
    .mockReturnValueOnce(ids(self, child))
    .mockReturnValue(ids(self));
  const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
  const stop = await trackSessionPrograms('own', [launcher], new ProcessFamily());
  vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(2100);
  await stop();
  expect(signal.mock.calls).toEqual([
    [child.pid, 'SIGTERM'],
    [child.pid, 'SIGKILL'],
  ]);
});

it('accepts a Unix exit during the last scan at the timeout', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const self = { ...daemon, pgid: 1, tpgid: 1 };
  const child = { ...launcher, pgid: 2, tpgid: 2 };
  const read = vi.mocked(macProcessIds);
  for (let i = 0; i < 6; i++) read.mockReturnValueOnce(ids(self, child));
  read.mockReturnValue(ids(self));
  vi.spyOn(process, 'kill').mockReturnValue(true);
  const stop = await trackSessionPrograms('own', [launcher], new ProcessFamily());
  vi.spyOn(performance, 'now')
    .mockReturnValueOnce(0)
    .mockReturnValueOnce(600)
    .mockReturnValue(2100);
  await stop();
});

it('retains the identity of an unmarked job missing from one snapshot', async () => {
  programs.push({ pid: 102, ppid: 101, started: '11' });
  const stop = await trackSessionPrograms('own', [launcher], new ProcessFamily());
  programs.splice(1, 1);
  vi.mocked(windowsProgramsAtStop).mockReturnValueOnce([daemon]);
  await stop();
  expect(programs).toEqual([daemon]);
});

it.each(['SIGTERM', 'SIGKILL'])(
  'spares a Linux PID reused after the last scan before %s',
  async (signal) => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const self = { ...daemon, pgid: 1, tpgid: 1 };
    const child = { ...launcher, ppid: 1, pgid: 2, tpgid: 2 };
    const replacement = { ...child, started: '11' };
    const read = vi.spyOn(processList, 'readProcesses');
    const current = vi.spyOn(processList, 'linuxProcess');
    read.mockResolvedValueOnce([self, child]);
    if (signal === 'SIGKILL') {
      read.mockResolvedValueOnce([self, child]).mockResolvedValueOnce([self, child]);
      current.mockReturnValueOnce(child);
    }
    read
      .mockResolvedValueOnce([self, child])
      .mockResolvedValueOnce([self, child])
      .mockResolvedValue([self, replacement]);
    current.mockReturnValue(replacement);
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const family = new ProcessFamily();
    family.known.set(child.pid, child.started);
    const stop = await trackSessionPrograms('own', [], family);
    vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(600);
    await stop();
    expect(kill.mock.calls).toEqual(signal === 'SIGTERM' ? [] : [[child.pid, 'SIGTERM']]);
  },
);

it.each([1, 2, 3, 4])(
  'skips a macOS pid reused within one second after read %i',
  async (reuseAfter) => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const self = { ...daemon, pgid: 1, tpgid: 1 };
    const child = { ...launcher, ppid: 1, pgid: 2, tpgid: 2 };
    let reads = 0;
    vi.mocked(macProcessInfo).mockImplementation((pid) => {
      if (pid === process.pid) return daemon;
      return { ...child, started: ++reads <= reuseAfter ? '10000001' : '10000002' };
    });
    vi.mocked(macProcessVariable)
      .mockReturnValueOnce('SESSIONHUB_PROCESS_OWNER=own')
      .mockReturnValue(undefined);
    vi.mocked(macProcessIds)
      .mockReturnValueOnce(ids(self, child))
      .mockReturnValueOnce(ids(self, child))
      .mockReturnValueOnce(ids(self, child))
      .mockReturnValue(ids(self));
    const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
    const stop = await trackSessionPrograms('own', [], new ProcessFamily());
    await stop();
    expect(signal).not.toHaveBeenCalled();
  },
);

it('remembers a child first seen while checking the launcher before a signal', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const self = { ...daemon, pgid: 1, tpgid: 1 };
  const parent = { ...launcher, pgid: 2, tpgid: 2 };
  const worker = { ...parent, pid: 102, ppid: parent.pid, started: '11' };
  const orphan = { ...worker, ppid: 1 };
  programs.push(worker);
  vi.mocked(macProcessVariable).mockImplementation((pid) =>
    pid === parent.pid ? 'SESSIONHUB_PROCESS_OWNER=own' : undefined,
  );
  vi.mocked(macProcessIds)
    .mockReturnValueOnce(ids(self, parent))
    .mockReturnValueOnce(ids(self, parent))
    .mockReturnValueOnce(ids(self, parent, worker))
    .mockReturnValueOnce(ids(self, orphan))
    .mockReturnValueOnce(ids(self, orphan))
    .mockReturnValue(ids(self));
  const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
  const stop = await trackSessionPrograms('own', [], new ProcessFamily());
  await stop();
  expect(signal).toHaveBeenCalledWith(worker.pid, 'SIGTERM');
});

it('tracks an orphan by its original macOS parent and ignores a different parent with the same PID', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const self = { ...daemon, pgid: 1, tpgid: 1 };
  const parent = { ...launcher, pgid: 2, tpgid: 2, uniqueId: 55n };
  const orphan = { ...parent, pid: 102, ppid: 1, started: '12', uniqueId: 57n, parentId: 55n };
  const other = { ...orphan, pid: 103, uniqueId: 58n, parentId: 56n };
  vi.mocked(macProcessVariable).mockReturnValue(undefined);
  programs.splice(1, 1, parent);
  const read = vi.mocked(macProcessIds).mockReturnValueOnce(ids(self, parent));
  const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
  const stop = await trackSessionPrograms('own', [parent], new ProcessFamily());
  programs.splice(1, 1, orphan, other);
  read
    .mockReturnValueOnce(ids(self, orphan, other))
    .mockReturnValueOnce(ids(self, orphan, other))
    .mockReturnValue(ids(self, other));
  await stop();
  expect(signal.mock.calls).toEqual([[orphan.pid, 'SIGTERM']]);
});

it('retains a macOS launcher observed between shell startup and Stop', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const self = { ...daemon, pgid: 1, tpgid: 1 };
  const shell = { ...launcher, pgid: 2, tpgid: 2, uniqueId: 55n };
  const intermediate = { ...shell, pid: 102, ppid: shell.pid, uniqueId: 56n, parentId: 55n };
  const orphan = { ...shell, pid: 103, ppid: 1, started: '12', uniqueId: 57n, parentId: 56n };
  const other = { ...orphan, pid: 104, uniqueId: 59n, parentId: 58n };
  const family = new ProcessFamily();
  const close = vi.fn();
  vi.mocked(watchMacForks).mockReturnValue(close);
  vi.mocked(macProcessVariable).mockReturnValue(undefined);
  programs.splice(1, 1, shell, intermediate);
  family.attachMacShell(shell.pid, shell.uniqueId, 'own');
  const fork = vi.mocked(watchMacForks).mock.calls[0]![2];
  fork(intermediate.pid, shell.uniqueId);
  const replacement = { ...intermediate, uniqueId: 58n, parentId: 60n };
  programs.splice(2, 1, replacement);
  fork(intermediate.pid, shell.uniqueId);
  programs.splice(2, 1, orphan, other);
  vi.mocked(macProcessIds)
    .mockReturnValueOnce(ids(self, shell, orphan, other))
    .mockReturnValueOnce(ids(self, orphan, other))
    .mockReturnValueOnce(ids(self, orphan, other))
    .mockReturnValue(ids(self, other));
  const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
  const stop = await trackSessionPrograms('own', [shell], family);
  await stop();
  family.close();
  expect(signal.mock.calls).toEqual([[orphan.pid, 'SIGTERM']]);
  expect(close).toHaveBeenCalled();
});

it('shares a fresh process list across concurrent stops on macOS', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const self = { ...daemon, pgid: 1, tpgid: 1 };
  const other = { ...launcher, pgid: 2, tpgid: 2 };
  vi.mocked(macProcessVariable).mockClear();
  const read = vi.mocked(macProcessIds).mockReturnValue(ids(self, other));
  const stops = await Promise.all(
    Array.from({ length: 100 }, (_, id) =>
      trackSessionPrograms(String(id), [], new ProcessFamily()),
    ),
  );
  expect(read).toHaveBeenCalledTimes(1);
  await Promise.all(stops.map((stop) => stop()));
  expect(read).toHaveBeenCalledTimes(3);
  expect(macProcessVariable).toHaveBeenCalledTimes(3);
});
