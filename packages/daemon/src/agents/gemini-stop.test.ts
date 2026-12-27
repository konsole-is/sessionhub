import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { stopGemini } from './gemini-stop.ts';
import { writeProgram } from '../../test/fake-program.ts';

function example() {
  const cwd = mkdtempSync(join(tmpdir(), 'stop-agy-'));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, PATH: cwd + delimiter + process.env.PATH };
  const conversationId = 'first';
  const idle = { conversationId, agentState: 'idle', taskCount: 0, toolConfirmationPending: false };
  const stopped = join(cwd, 'stopped');
  writeProgram(
    cwd,
    'agy',
    `
if [ "$1" = server ] && [ "$2" = status ]; then
  test ! -f offline || exit 1
  printf 'Status: running\\nMode: local\\nAuth: ok\\nActive turns: 1\\n'
  exit
fi
test "$*" = '--server --conversation first' || exit 1
test -z "$SESSIONHUB_SESSION" || exit 1
stty raw -echo
printf 'esc to cancel'
test "$(dd bs=1 count=1 2>/dev/null)" = "$(printf '\\033')" && touch stopped
`,
  );
  return { cwd, stopped, idle, options: { env, cwd, conversationId, timeoutMs: 1000 } };
}

describe('stopping a shared Gemini conversation', () => {
  it('requires a current matching conversation', async () => {
    const { options, idle } = example();
    expect(await stopGemini(options, () => undefined)).toBe(false);
    expect(await stopGemini(options, () => ({ ...idle, conversationId: 'fork' }))).toBe(false);
  });

  it('accepts a confirmed idle conversation even when another turn is running', async () => {
    const { options, idle, stopped } = example();
    expect(await stopGemini(options, () => idle)).toBe(true);
    expect(existsSync(stopped)).toBe(false);
  });

  it('keeps the worktree when the server is unavailable', async () => {
    const { options, idle, cwd } = example();
    writeFileSync(join(cwd, 'offline'), '');
    expect(await stopGemini(options, () => idle)).toBe(false);
  });

  it('does not trust idle while a background task is running or an approval waits', async () => {
    const { options, idle } = example();
    expect(await stopGemini(options, () => ({ ...idle, taskCount: 1 }))).toBe(false);
    expect(await stopGemini(options, () => ({ ...idle, toolConfirmationPending: true }))).toBe(
      false,
    );
  });

  it.skipIf(process.platform === 'win32')(
    'cancels the selected turn through a separate terminal and waits for idle',
    async () => {
      const { options, idle, stopped } = example();
      expect(
        await stopGemini(options, () =>
          existsSync(stopped) ? idle : { ...idle, agentState: 'working' },
        ),
      ).toBe(true);
      expect(existsSync(stopped)).toBe(true);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'leaves shutdown unconfirmed if interruption never reaches idle',
    async () => {
      const { options, idle } = example();
      expect(
        await stopGemini({ ...options, timeoutMs: 300 }, () => ({
          ...idle,
          agentState: 'working',
        })),
      ).toBe(false);
    },
  );
});
