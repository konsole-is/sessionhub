import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { stopTree, TREE_OPTIONS } from './stop-tree.ts';

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('stopTree', () => {
  it('ends a program and the program that it started', async () => {
    const wait = 'setInterval(() => {}, 1000)';
    const script = `const child = require('node:child_process').spawn(process.execPath, ['-e', '${wait}'], { stdio: 'ignore' }); console.log(child.pid); ${wait}`;
    const child = spawn(process.execPath, ['-e', script], {
      ...TREE_OPTIONS,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const [line] = (await once(child.stdout, 'data')) as [Buffer];
    const grandchild = Number(line.toString());
    expect(isAlive(grandchild)).toBe(true);
    const closed = once(child, 'close');
    stopTree(child);
    await closed;
    await expect.poll(() => isAlive(grandchild), { timeout: 4000 }).toBe(false);
    stopTree(child);
  });
});
