import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { realPath } from '../fs/folders.ts';
import { isHeldOpen, processFolders } from './folders-in-use.ts';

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
