import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type Page } from '@playwright/test';
import { cliBin, startTestDaemon } from '../../../test/e2e/harness.ts';
import { launchApp, type TestApp } from './app.ts';

const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());

test('a theme stays after a restart, and one command brings the default look back', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const profile = mkdtempSync(join(daemon.home, 'profile-'));
    app = await launchApp(daemon, profile);
    let page = app.window;
    await expect.poll(() => background(page)).toBe('#0e0e10');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Themes', exact: true }).click();
    await page.getByRole('button', { name: 'Apply Daylight' }).click();
    await expect(page.getByRole('button', { name: 'Daylight is in use' })).toBeVisible();
    const daylight = await background(page);
    expect(daylight).not.toBe('#0e0e10');
    await app.close();
    app = undefined;

    app = await launchApp(daemon, profile);
    page = app.window;
    await expect.poll(() => background(page)).toBe(daylight);

    await promisify(execFile)(process.execPath, [cliBin, 'theme', 'reset'], { env: daemon.env });
    await expect.poll(() => background(page)).toBe('#0e0e10');
  } finally {
    await app?.close();
    await daemon.stop();
  }
});
