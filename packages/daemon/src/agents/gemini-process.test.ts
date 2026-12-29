import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as windows from '@sessionhub/protocol/windows';
import { isGeminiCheck, isProfileCheck } from './gemini-process.ts';

it.each([
  ['tool.exe', false],
  ['"C:\\Program Files\\tool.exe"', false],
  ['"C:\\Program Files\\tool.exe" "--version"', true],
  ['tool.exe --model "custom --help model"', false],
  ['tool.exe --model="custom --help model"', false],
  ['tool.exe "other words" --help', true],
  ['tool.exe -- "--version"', false],
  ['"C:\\Program Files\\node.exe" -v', true],
  ['node.exe --no-warnings --version', true],
  ['python3.exe -V', true],
  ['python3.exe -v', false],
  ['python3.exe -c "input()" --help', false],
  ['python.exe -m client --version', false],
  ['node.exe agent.js --help', false],
  ['node.exe -- -v', false],
  ['codex.exe -V', true],
  ['claude.exe -v', true],
  ['tool.exe "unfinished', undefined],
  ['tool.exe "escaped \\" quote"', undefined],
] as const)('distinguishes a Windows probe from a quoted argument (%s)', (line, expected) => {
  const platform = process.platform;
  const command = vi.spyOn(windows, 'windowsProcessCommand').mockReturnValue(line);
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    expect(isProfileCheck(20)).toBe(expected);
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
    command.mockRestore();
  }
});

it.each([
  ['--help', true],
  ['--version', true],
  ['--help', false],
  ['--version', false],
] as const)('checks whether %s is a probe (literal prompt %s)', async (text, literal) => {
  const cwd = mkdtempSync(join(tmpdir(), 'profile-'));
  writeFileSync(join(cwd, 'claude'), 'console.log("ready"); process.stdin.resume()');
  const child = spawn(
    process.execPath,
    ['claude', ...(literal ? ['--'] : []), text, '--no-daemon'],
    { cwd },
  );
  try {
    await once(child.stdout, 'data');
    expect(isProfileCheck(child.pid!)).toBe(!literal);
  } finally {
    child.kill();
  }
});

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
