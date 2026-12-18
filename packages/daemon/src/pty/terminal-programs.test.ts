import type { WindowsTerminalPrograms } from '@sessionhub/protocol/windows';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TerminalHost } from './terminal-host.ts';

const opened = vi.hoisted(() => ({
  shells: [] as { exit: () => void }[],
  programs: [] as WindowsTerminalPrograms[],
  /** Whether a program still runs in the terminals. */
  remain: (): boolean => false,
}));

vi.mock('node-pty', () => ({
  spawn: () => {
    let onExit: (event: { exitCode: number }) => void = () => {};
    opened.shells.push({ exit: () => onExit({ exitCode: 0 }) });
    return {
      kill: () => {},
      onData: () => {},
      onExit: (listener: typeof onExit) => (onExit = listener),
    };
  },
}));

vi.mock('@sessionhub/protocol/windows', async (original) => ({
  ...(await original<object>()),
  windowsTerminalPrograms: () => {
    const programs = { remain: () => opened.remain(), end: vi.fn(), close: vi.fn() };
    opened.programs.push(programs);
    return programs;
  },
}));

const { platform } = process;

beforeEach(() => {
  opened.shells = [];
  opened.programs = [];
  opened.remain = () => false;
  vi.useFakeTimers();
  Object.defineProperty(process, 'platform', { value: 'win32' });
});

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform });
  vi.useRealTimers();
});

it('ends the programs of a closed terminal after 6 seconds, also when its shell ended', () => {
  const host = new TerminalHost();
  for (const id of ['closed', 'open'])
    host.spawn({ id, shell: 'bash.exe', args: [], cwd: '/', env: {} });
  const [closed, open] = opened.programs;

  host.kill('closed');
  opened.shells[0]!.exit();
  vi.advanceTimersByTime(5999);
  expect(closed!.end).not.toHaveBeenCalled();
  expect(closed!.close).not.toHaveBeenCalled();

  vi.advanceTimersByTime(60_000);
  expect(closed!.end).toHaveBeenCalledOnce();
  expect(closed!.close).toHaveBeenCalledOnce();
  expect(open!.end).not.toHaveBeenCalled();
  expect(open!.close).not.toHaveBeenCalled();
});

it('ends again a program that starts while the rest of the programs end', async () => {
  vi.useRealTimers();
  const host = new TerminalHost();
  host.spawn({ id: 't', shell: 'bash.exe', args: [], cwd: '/', env: {} });
  const programs = opened.programs[0]!;
  const end = vi.mocked(programs.end);
  // The first two calls miss it.
  opened.remain = () => end.mock.calls.length < 3;

  const stopped = host.killAll();
  opened.shells[0]!.exit();
  await stopped;
  expect(opened.remain()).toBe(false);
  expect(programs.close).toHaveBeenCalledOnce();
});

it('opens no terminal once all terminals close', async () => {
  const host = new TerminalHost();
  const open = () => host.spawn({ id: 't', shell: 'bash.exe', args: [], cwd: '/', env: {} });
  const stopped = host.killAll();
  expect(open).toThrow('sessionhub is stopping');
  await stopped;
  expect(open).toThrow('sessionhub is stopping');
  expect(opened.shells).toEqual([]);
});
