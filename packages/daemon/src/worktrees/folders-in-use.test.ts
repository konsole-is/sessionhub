import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as windows from '@sessionhub/protocol/windows';
import { expect, it, vi } from 'vitest';
import { realPath } from '../fs/folders.ts';
import { isHeldOpen, processFolders } from './folders-in-use.ts';

vi.mock('node:child_process', { spy: true });

it('ignores a Windows observer and its own wrappers while counting a different terminal', async () => {
  const platform = process.platform;
  const cwd = realPath(process.cwd());
  const rows = vi.spyOn(windows, 'windowsProcesses').mockReturnValue([
    { pid: 50001, ppid: process.pid, name: 'cmd' },
    { pid: 50002, ppid: 50001, name: 'node' },
    { pid: 50003, ppid: 50002, name: 'agy' },
    { pid: 50004, ppid: 50001, name: 'sh' },
  ]);
  const folder = vi.spyOn(windows, 'windowsProcessFolder').mockReturnValue(cwd);
  const env = vi
    .spyOn(windows, 'windowsProcessEnvironment')
    .mockImplementation((pid) => [
      'SESSIONHUB_TERMINAL=' + (pid === 50004 ? 'editor' : 'observer'),
    ]);
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    expect(await processFolders(undefined, new Set([50001]))).toEqual([cwd]);
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
    rows.mockRestore();
    folder.mockRestore();
    env.mockRestore();
  }
});

it.each([
  [null, true],
  [{ code: 1 }, true],
  [{ code: 2 }, false],
  [{ code: 1, killed: true }, false],
  [{ code: 1, signal: 'SIGTERM' }, false],
  [{ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }, false],
] as const)('uses lsof output only for completed scans (%j)', async (failure, accepted) => {
  const platform = process.platform;
  vi.mocked(execFile).mockImplementationOnce(
    vi.fn((_command, _args, _options, finish) => finish(failure, 'p12345678\nn/occupied\n')),
  );
  try {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    if (accepted) await expect(processFolders()).resolves.toEqual(['/occupied']);
    else await expect(processFolders()).rejects.toEqual(failure);
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
  }
});

it('lists the current folder of another process, and not the one of this process', async () => {
  const folder = join(realPath(mkdtempSync(join(tmpdir(), 'sessionhub-cwd-'))), 'a b');
  mkdirSync(folder);
  const child = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], {
    cwd: folder,
  });
  try {
    await once(child.stdout, 'data');
    expect(await processFolders()).toContain(folder);
    expect(await processFolders(child.pid)).not.toContain(folder);
  } finally {
    const closed = once(child, 'close');
    child.kill();
    await closed;
  }
  expect(await processFolders()).not.toContain(folder);
});

it.runIf(process.platform === 'win32')(
  'sees on Windows that a program works in a folder of the worktree, and keeps the name',
  async () => {
    const parent = realPath(mkdtempSync(join(tmpdir(), 'sessionhub-held-')));
    const worktree = join(parent, 'worktree');
    mkdirSync(join(worktree, 'src'), { recursive: true });
    expect(isHeldOpen(worktree)).toBe(false);
    const child = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], {
      cwd: join(worktree, 'src'),
    });
    try {
      await once(child.stdout, 'data');
      expect(isHeldOpen(worktree)).toBe(true);
    } finally {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
    await expect.poll(() => isHeldOpen(worktree)).toBe(false);
    expect(readdirSync(parent)).toEqual(['worktree']);
  },
);
