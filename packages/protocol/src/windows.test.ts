import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { windowsProcesses, windowsProcessFolder } from './windows.ts';

describe.runIf(process.platform === 'win32')('the processes on Windows', () => {
  it('lists this process with its parent and its name', () => {
    const own = windowsProcesses().find((entry) => entry.pid === process.pid);
    expect(own).toEqual({ pid: process.pid, ppid: process.ppid, name: 'node' });
  });

  it('gives the current folder of another process, with letters outside ASCII', async () => {
    const folder = mkdtempSync(join(realpathSync.native(tmpdir()), 'sessionhub Jón Þór '));
    const child = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], {
      cwd: folder,
    });
    try {
      await new Promise((done) => child.stdout.once('data', done));
      expect(resolve(windowsProcessFolder(child.pid!)!)).toBe(folder);
    } finally {
      child.kill();
    }
  });

  it('gives null for a process that does not exist', () => {
    expect(windowsProcessFolder(0xfffffff0)).toBeNull();
  });
});
