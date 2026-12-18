import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { isAlive } from '../../test/helpers.ts';
import { spawnTree, stopTree } from './stop-tree.ts';

const WAIT = 'setInterval(() => {}, 1000)';

/** Starts a program that starts another one, prints its id, and then runs `then`. */
async function startTwo(stdio: 'ignore' | 'inherit', then: string) {
  // On Windows, Node.js ends its children with itself, unless they are detached.
  const detached = process.platform === 'win32';
  const script = `const child = require('node:child_process').spawn(process.execPath, ['-e', '${WAIT}'], { stdio: '${stdio}', detached: ${detached} }); child.unref(); process.stdout.write(child.pid + '\\n', () => { ${then} });`;
  const child = spawnTree(process.execPath, ['-e', script], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const exited = once(child, 'exit');
  const [line] = (await once(child.stdout!, 'data')) as [Buffer];
  return { child, exited, second: Number(line.toString()) };
}

describe('stopTree', () => {
  it('ends a program and the program that it started', async () => {
    const { child, second } = await startTwo('ignore', WAIT);
    expect(isAlive(second)).toBe(true);
    const closed = once(child, 'close');
    stopTree(child);
    await closed;
    await expect.poll(() => isAlive(second), { timeout: 4000 }).toBe(false);
    stopTree(child);
  });

  it('ends a program that still holds the output after the one that started it ended', async () => {
    const { child, exited, second } = await startTwo('inherit', 'process.exit(0)');
    const closed = once(child, 'close');
    await exited;
    expect(isAlive(second)).toBe(true);
    stopTree(child);
    await closed;
    await expect.poll(() => isAlive(second), { timeout: 4000 }).toBe(false);
  });
});
