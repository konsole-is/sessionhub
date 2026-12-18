import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { realPath } from '../fs/folders.ts';
import { processFolders } from './folders-in-use.ts';

it('lists the current folder of another process, and not the one of this process', async () => {
  const folder = join(realPath(mkdtempSync(join(tmpdir(), 'sessionhub-cwd-'))), 'a b');
  mkdirSync(folder);
  const child = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], {
    cwd: folder,
  });
  try {
    await once(child.stdout, 'data');
    expect(await processFolders()).toContain(folder);
  } finally {
    const closed = once(child, 'close');
    child.kill();
    await closed;
  }
  expect(await processFolders()).not.toContain(folder);
});
