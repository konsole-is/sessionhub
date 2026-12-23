import { expect, test } from '@playwright/test';
import {
  gitRepo,
  startScriptSession,
  startTestDaemon,
  waitFor,
} from '../../../test/e2e/harness.ts';
import { launchApp, type TestApp } from './app.ts';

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
