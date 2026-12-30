import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

const module = new URL('./free-memory.ts', import.meta.url).href;

/** The MB that a process still holds after it freed 200 MB in small blocks. */
function heldAfterFree(returns: boolean): number {
  const script = `
    import { readFileSync } from 'node:fs';
    import { createRequire } from 'node:module';
    const { returnFreedMemory } = await import(${JSON.stringify(module)});
    const libc = createRequire(${JSON.stringify(module)})('koffi').load(null);
    const malloc = libc.func('void *malloc(size_t)');
    const memset = libc.func('void *memset(void *, int, size_t)');
    const free = libc.func('void free(void *)');
    const held = () => Number(/RssAnon:\\s+(\\d+)/.exec(readFileSync('/proc/self/status', 'utf8'))[1]) / 1024;
    const before = held();
    const blocks = Array.from({ length: 2000 }, () => memset(malloc(100_000), 1, 100_000));
    const last = malloc(100_000);
    for (const block of blocks) free(block);
    if (${returns}) returnFreedMemory(10);
    await new Promise((resolve) => setTimeout(resolve, 200));
    process.stdout.write(String(held() - before));
  `;
  return Number(
    execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }),
  );
}

const onGlibc =
  process.platform === 'linux' &&
  'glibcVersionRuntime' in (process.report.getReport() as { header: object }).header;

it.runIf(onGlibc)('gives freed memory back to the system', () => {
  expect(heldAfterFree(false)).toBeGreaterThan(150);
  expect(heldAfterFree(true)).toBeLessThan(50);
});
