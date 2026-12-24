import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import {
  gitRepo,
  startScriptSession,
  startTestDaemon,
  type TestDaemon,
  waitFor,
} from '../../../test/e2e/harness.ts';
import { launchApp, type TestApp } from './app.ts';

async function terminalColumns({ client }: TestDaemon, terminalId: string) {
  const { cols } = await client.request('terminals.attach', { terminalId, latest: true });
  await client.request('terminals.detach', { terminalId });
  if (!cols || cols < 1) throw new Error('The active terminal has no width.');
  return cols;
}

test('answer terminal queries once and return to the shell after resizing and reopening an editor', async () => {
  const script = fileURLToPath(new URL('../../../test/e2e/terminal-screen.mjs', import.meta.url));
  const daemon = await startTestDaemon(script);
  let app: TestApp | undefined;
  try {
    const { id: sessionId } = await startScriptSession(daemon, { cwd: gitRepo(daemon, 'editor') });
    const terminals = await daemon.client.request('terminals.list', { sessionId });
    const terminalId = terminals.find((term) => term.kind === 'agent')!.id;
    const columns = () => terminalColumns(daemon, terminalId);
    app = await launchApp(daemon);
    const page = app.window;
    const terminal = page.getByRole('region', { name: 'Agent terminal' });
    const screen = terminal.locator('.xterm-screen');
    const visible = async () => {
      const rows = await terminal.locator('.xterm-rows > div').allTextContents();
      return rows.map((row) => row.trimEnd()).filter(Boolean);
    };
    const shell = (typed = '') => [
      'fake agent ready',
      'shell>',
      ...(process.platform === 'win32'
        ? ['ESC[3;7R' + typed]
        : [
            'ESC[3;7R',
            expect.stringMatching(/^ESC\]11;rgb:[\da-f]{4}\/[\da-f]{4}\/[\da-f]{4}$/),
            'ESC\\',
            'ESC[0n' + typed,
          ]),
    ];
    const editor = (typed = '') => ['editor', 'draft>', 'ESC[4;7R' + typed];
    await expect.poll(visible).toEqual(shell());
    await screen.click();
    await page.keyboard.type('+');
    await expect.poll(visible).toEqual(editor());
    const initial = await columns();
    await page.getByRole('separator', { name: 'Agent terminal width' }).press('Shift+ArrowLeft');
    await expect.poll(columns).toBeLessThan(initial);
    await expect.poll(visible).toEqual(editor());
    await page.reload();
    await expect.poll(visible).toEqual(editor());
    await screen.click();
    await page.keyboard.type('live');
    await expect.poll(visible).toEqual(editor('live'));
    await page.keyboard.type('-');
    await expect.poll(visible).toEqual(shell());
    await page.keyboard.type('done');
    await expect.poll(visible).toEqual(shell('done'));
  } finally {
    await app?.close();
    await daemon.stop();
  }
});

test('reopen both terminal screens and keep the reading position through a resize and reset', async () => {
  test.skip(process.platform === 'win32', 'ConPTY translates the raw terminal control sequences.');
  const echo = fileURLToPath(new URL('../../../test/e2e/terminal-echo.mjs', import.meta.url));
  const daemon = await startTestDaemon(echo);
  let app: TestApp | undefined;
  try {
    const { client } = daemon;
    const { id: sessionId } = await startScriptSession(daemon, { cwd: gitRepo(daemon, 'screens') });
    const terminals = await client.request('terminals.list', { sessionId });
    const terminalId = terminals.find((term) => term.kind === 'agent')!.id;
    const write = (data: string) => client.request('terminals.write', { terminalId, data });
    const columns = () => terminalColumns(daemon, terminalId);
    app = await launchApp(daemon);
    const page = app.window;
    const terminal = page.getByRole('region', { name: 'Agent terminal' });
    const rows = terminal.locator('.xterm-rows');
    const lines = rows.locator(':scope > div');
    const visible = () => lines.allTextContents();
    const reopen = async (history?: string[]) => {
      const before = await visible();
      const originalCols = await columns();
      await page.reload();
      await expect(async () => {
        const cols = await columns();
        const after = await visible();
        if (!history || cols === originalCols) {
          expect(after).toEqual(before);
          return;
        }
        // Fitting the saved pane can change its width by one cell. The prompt stays on the last row.
        const wrapped: string[] = [];
        for (const line of history) {
          for (let x = 0; x < line.length; x += cols) wrapped.push(line.slice(x, x + cols));
        }
        expect(after).toEqual([...wrapped, before.at(-1)!].slice(-before.length));
      }).toPass({ timeout: 10_000 });
    };
    const reset = async (name: string, charset = '') => {
      const cols = await columns();
      const output = Array.from(
        { length: 510 },
        (_, i) => (name + '-' + i).padEnd(cols - 1, '.') + '!',
      );
      await write(
        '\x1bc' + name + ' start\r\n' + output.join('\r\n') + '\r\n' + name + ' prompt>' + charset,
      );
      await expect(rows).toContainText(name + ' prompt>');
      return output;
    };
    const resizeWhileReading = async (name: string) => {
      const screen = terminal.locator('.xterm-screen');
      await screen.click();
      await expect(async () => {
        await page.keyboard.press('Shift+PageUp');
        await expect(rows).toContainText(name + ' start', { timeout: 100 });
      }).toPass({ intervals: [100], timeout: 15_000 });
      await page.keyboard.press('Shift+PageDown');
      const first = lines.first();
      await expect(first).toContainText(name + '-');
      const anchor = (await first.innerText()).split('.')[0]!;
      const initial = await columns();
      const handle = page.getByRole('separator', { name: 'Agent terminal width' });
      await handle.press('Shift+ArrowLeft');
      await expect.poll(columns).toBeLessThan(initial);
      await expect(lines.nth(1)).toHaveText(/^\.*!$/);
      await expect(first).toContainText(anchor + '.');
    };

    await expect(rows).toContainText('fake agent ready');
    const history = await reset('shell', '\x1b(A');
    await reopen(history);
    await write('#\x1b(B');
    await expect(rows).toContainText('shell prompt>£');
    const shell = await visible();
    await write('\x1b[?1049h\x1b[Heditor\x1b[4;3Hdraft:');
    await expect(rows).toContainText('draft:');
    await reopen();
    await write('live');
    await expect(rows).toContainText('draft:live');
    await write('\x1b[?1049l');
    await expect.poll(visible).toEqual(shell);
    await resizeWhileReading('shell');
    await terminal.locator('.xterm-screen').click();
    await page.keyboard.type('more');
    await expect(rows).toContainText('shell prompt>£more');
    await reopen(history);
    await reset('reset');
    await resizeWhileReading('reset');
  } finally {
    await app?.close();
    await daemon.stop();
  }
});

test('read older terminal output and Activity without losing the live prompt', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const { client } = daemon;
    const { id: sessionId } = await startScriptSession(daemon, {
      cwd: gitRepo(daemon, 'history'),
      title: 'History',
    });
    const [agent] = await client.request('terminals.list', { sessionId });
    const terminalId = agent!.id;
    const data = Array.from({ length: 420 }, (_, i) => 'marker-' + i + '\r').join('');
    await client.request('terminals.write', { terminalId, data });
    await waitFor(async () => {
      const result = await client.request('terminals.attach', { terminalId, latest: true });
      await client.request('terminals.detach', { terminalId });
      return result.buffer.includes('got: marker-419');
    }, 'the agent did not finish writing history');
    for (let i = 0; i < 54; i++) {
      await client.request('hooks.event', {
        agent: 'claude',
        event: 'UserPromptSubmit',
        payload: { prompt: 'Request ' + i },
        sessionEnv: sessionId,
        configDir: null,
        ancestors: [],
        at: Date.now(),
      });
    }
    app = await launchApp(daemon);
    const page = app.window;
    const terminal = page.getByRole('region', { name: 'Agent terminal' });
    const rows = terminal.locator('.xterm-rows');
    await expect(rows).toContainText('marker-419');
    await page.getByRole('tab', { name: /Activity/ }).click();
    await page.getByRole('button', { name: 'My messages' }).click();
    await expect(page.getByText('Request 53', { exact: true })).toBeVisible();
    const first = page.getByText('Request 0', { exact: true });
    await expect(first).toHaveCount(0);
    await page.getByRole('button', { name: 'Show older' }).click();
    await expect(first).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show older' })).toHaveCount(0);
    await terminal.locator('.xterm-screen').click();
    await expect(async () => {
      await page.keyboard.press('Shift+PageUp');
      await expect(rows).toContainText('fake agent ready', { timeout: 100 });
    }).toPass({ intervals: [100], timeout: 20_000 });
    await page.keyboard.type('still-live');
    await page.keyboard.press('Enter');
    await expect(rows).toContainText('got: still-live');
  } finally {
    await app?.close();
    await daemon.stop();
  }
});
