import { expect, it, vi } from 'vitest';
import { trackSessionPrograms } from './session-programs.ts';

const programs = vi.hoisted(() => [
  { pid: process.pid, ppid: 0, started: '1' },
  { pid: 101, ppid: process.pid, started: '10' },
  { pid: 102, ppid: 101, started: '11' },
  { pid: 103, ppid: 101, started: '9' },
  { pid: 104, ppid: 101, started: '12' },
  { pid: 105, ppid: 101, started: '13' },
]);

vi.mock('@sessionhub/protocol/windows', () => ({
  windowsProgramsAtStop: () => programs,
  windowsProcessEnvironment: (pid: number) => {
    if (pid === 101) return ['SESSIONHUB_PROCESS_OWNER=own'];
    if (pid === 104) return ['SESSIONHUB_PROCESS_OWNER=other'];
    return [];
  },
  endWindowsProgram: (pid: number, started: string) => {
    const index = programs.findIndex((row) => row.pid === pid && row.started === started);
    if (index >= 0) programs.splice(index, 1);
  },
}));

it('remembers Windows descendants across terminal exit and skips reused ids and other sessions', async () => {
  const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    const stop = await trackSessionPrograms('own', [101], new Map());
    programs.splice(1, 1);
    programs.find((row) => row.pid === 105)!.started = '20';
    await stop();
    expect(programs.map((row) => row.pid)).toEqual([process.pid, 103, 104, 105]);
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
  }
});
