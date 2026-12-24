import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { gitRepo, startTestDaemon } from '../../../test/e2e/harness.ts';
import { launchApp, type TestApp } from './app.ts';

test('a new user goes through setup once, and the app keeps what they chose', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    gitRepo(daemon, 'code/widgets');
    const profile = mkdtempSync(join(daemon.home, 'profile-'));
    app = await launchApp(daemon, profile);
    let page = app.window;
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });
    const next = page.getByRole('button', { name: 'Continue', exact: true });

    await expect(page.getByRole('heading', { name: 'Welcome to sessionhub' })).toBeVisible();
    await shot('welcome');
    await page.getByRole('button', { name: 'Set up sessionhub' }).click();
    await expect(page.getByRole('group', { name: 'Claude Code' })).toBeVisible();
    await shot('agents');

    await next.click();
    await expect(page.getByText(/found no repository yet/)).toBeVisible();
    await page.getByRole('button', { name: 'Add ~/code' }).click();
    await expect(page.getByText('1 repository in total')).toBeVisible();
    await shot('folders');

    await next.click();
    const autoFix = page.getByRole('switch', { name: 'Send new review feedback to the agent' });
    await autoFix.click();
    await expect(autoFix).toBeChecked();
    await expect
      .poll(async () => (await daemon.client.request('config.get', {})).reviews.autoFix)
      .toBe(true);
    await shot('settings');

    await next.click();
    await expect(page.getByRole('button', { name: 'Take the sessions tour' })).toBeVisible();
    await shot('done');
    await page.getByRole('main').getByRole('button', { name: 'Open a repo' }).click();
    await expect(page.getByRole('dialog').getByText('widgets', { exact: true })).toBeVisible();
    expect((await daemon.client.request('config.get', {})).roots).toContain('~/code');
    expect(errors).toEqual([]);

    await app.close();
    app = await launchApp(daemon, profile);
    page = app.window;
    await expect(page.getByText('No session is open.')).toBeVisible();
  } finally {
    await app?.close();
    await daemon.stop();
  }
});
