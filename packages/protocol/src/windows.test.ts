import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  startedInTerminal,
  windowsJob,
  windowsPathEntries,
  windowsProcessEnvironment,
  windowsProcesses,
  windowsProcessFolder,
} from './windows.ts';

it('splits Windows search paths only outside quotes', () => {
  expect(windowsPathEntries('"//server/tools; bin";D:/bin')).toEqual([
    '//server/tools; bin',
    'D:/bin',
  ]);
  expect(windowsPathEntries('"/c/one two":/d/bin', ':')).toEqual(['/c/one two', '/d/bin']);
  expect(windowsPathEntries('C:/bin;"D:/open')).toEqual(['C:/bin', '']);
});

describe('startedInTerminal', () => {
  it('takes no program that is older than the terminal, such as winlogon', () => {
    expect(startedInTerminal(99n, 100n)).toBe(false);
    expect(startedInTerminal(100n, 100n)).toBe(true);
    expect(startedInTerminal(101n, 100n)).toBe(true);
  });

  it('takes no program whose start Windows does not tell', () => {
    expect(startedInTerminal(null, 100n)).toBe(false);
  });
});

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

  it('gives the environment of another process', async () => {
    const env = { ...process.env, SESSIONHUB_TEST: 'Jón Þór = 1' };
    const child = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], {
      env,
    });
    try {
      await new Promise((done) => child.stdout.once('data', done));
      expect(windowsProcessEnvironment(child.pid!)).toContain('SESSIONHUB_TEST=Jón Þór = 1');
    } finally {
      child.kill();
    }
  });

  it('gives null for a process that does not exist', () => {
    expect(windowsProcessFolder(0xfffffff0)).toBeNull();
    expect(windowsProcessEnvironment(0xfffffff0)).toBeNull();
  });

  it('puts a program in a job with the program that it started before', async () => {
    const wait = 'setInterval(() => {}, 1000)';
    const script = `const helper = require('node:child_process').spawn(process.execPath, ['-e', '${wait}'], { detached: true }); console.log(helper.pid); ${wait}`;
    const child = spawn(process.execPath, ['-e', script]);
    const line = await new Promise<Buffer>((done) => child.stdout.once('data', done));
    const helper = Number(line.toString());
    const isListed = (pid: number) => windowsProcesses().some((entry) => entry.pid === pid);
    expect(isListed(helper)).toBe(true);
    const job = windowsJob();
    job.add(child.pid!);
    job.end();
    job.close();
    await expect.poll(() => isListed(helper) || isListed(child.pid!)).toBe(false);
  });
});
