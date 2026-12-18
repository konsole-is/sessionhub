import type { WindowsTerminalPrograms } from '@sessionhub/protocol/windows';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TerminalHost } from './terminal-host.ts';

const opened = vi.hoisted(() => ({
  shells: [] as { exit: () => void }[],
  programs: [] as WindowsTerminalPrograms[],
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
    const programs = { remain: () => false, end: vi.fn(), close: vi.fn() };
    opened.programs.push(programs);
    return programs;
  },
}));

const { platform } = process;

beforeEach(() => {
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
