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
