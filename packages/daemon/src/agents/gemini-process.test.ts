import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { isGeminiCheck } from './gemini-process.ts';

it.each([
  ['agy', 'server', true],
  ['agy', 'chat', false],
  ['custom', 'agy', false],
] as const)('identifies a status check in the live job %s %s', async (argv0, script, check) => {
  const cwd = mkdtempSync(join(tmpdir(), 'agy-job-'));
  writeFileSync(join(cwd, script), 'console.log("ready"); setInterval(() => {}, 1000)');
  const args = script === 'server' ? ['status'] : ['server', 'status'];
  const child = spawn(process.execPath, [script, ...args], { cwd, argv0 });
  try {
    await once(child.stdout, 'data');
    expect(isGeminiCheck(child.pid!)).toBe(check);
  } finally {
    child.kill();
  }
});
