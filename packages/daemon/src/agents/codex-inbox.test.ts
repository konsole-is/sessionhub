import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { CodexInbox } from './codex-inbox.ts';

it.each([
  ['the program does not exist', 'no-such-codex-program', 'Fix it'],
  ['the program fails', '/bin/false', 'Fix it'],
  ['the message cannot go on a command line', process.execPath, 'Fix\0it'],
])('does not deliver when %s', async (_, program, text) => {
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  try {
    const options = { program, threadId: 'T', cwd: process.cwd(), env: process.env };
    const inbox = await new CodexInbox(options).open();
    expect(await inbox.send(text)).toBe(false);
    expect(stderr.mock.calls.join()).toMatch(/codex queue failed: \w+\n$/);
    expect(stderr.mock.calls.join()).not.toContain('Fix');
  } finally {
    stderr.mockRestore();
  }
});

it.each([
  ['timeout', 'setInterval(() => {}, 1000)'],
  ...(process.platform === 'win32'
    ? []
    : [['termination', 'process.kill(process.pid, "SIGTERM")']]),
])(
  'reports uncertain delivery after queue %s without exposing the message',
  async (failure, script) => {
    const cwd = mkdtempSync(join(tmpdir(), 'codex-queue-'));
    writeFileSync(join(cwd, 'queue'), script!);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      const options = { program: process.execPath, threadId: 'T', cwd, env: process.env };
      const inbox = await new CodexInbox(options).open();
      if (failure === 'timeout') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const delivery = inbox.send('private message');
      if (failure === 'timeout') vi.runOnlyPendingTimers();
      await expect(delivery).rejects.toThrow(/^codex queue delivery is uncertain$/);
      expect(stderr.mock.calls.join()).not.toContain('private message');
    } finally {
      vi.useRealTimers();
      stderr.mockRestore();
    }
  },
);

it('explains why a batch launcher cannot queue a multiline message without logging it', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'codex-queue-'));
  writeFileSync(join(cwd, 'codex.cmd'), '@echo %*');
  const { platform } = process;
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const options = { program: 'codex', threadId: 'T', cwd, env: { PATH: cwd } };
    const inbox = await new CodexInbox(options).open();
    expect(await inbox.send('private\nmessage')).toBe(false);
    expect(stderr.mock.calls.join()).toContain('codex.exe');
    expect(stderr.mock.calls.join()).not.toContain('private');
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
    stderr.mockRestore();
  }
});
