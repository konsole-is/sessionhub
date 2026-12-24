import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type Page } from '@playwright/test';
import { resolvePaths } from '@sessionhub/protocol/node';
import { cliBin, startTestDaemon } from '../../../test/e2e/harness.ts';
import type { Bridge } from '../src/shared/bridge.ts';
import { launchApp, type TestApp } from './app.ts';

const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());

/** The color that Electron shows beside the page, in lower case. */
const beside = ({ app }: TestApp) =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.getBackgroundColor().toLowerCase(),
  );

const drawingOf = (page: Page, scope: string) =>
  page
    .locator(`${scope} [data-section="sidebar"]`)
    .first()
    .evaluate((section) => getComputedStyle(section).backgroundImage);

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
    // The page knows its theme before the daemon answers, so it starts in the right look.
    const atStart = await page.evaluate(
      () => (window as unknown as { sessionhub: Bridge }).sessionhub.startTheme,
    );
    expect(atStart).toMatchObject({ use: 'daylight' });

    expect(await beside(app)).toBe(daylight);
    await app.close();
    app = undefined;

    // The daemon keeps its configuration while the file is broken, and both colors follow it.
    const { config: file } = resolvePaths(daemon.env);
    const saved = readFileSync(file, 'utf8');
    writeFileSync(file, '{"theme":');
    app = await launchApp(daemon, profile);
    page = app.window;
    await expect.poll(() => background(page)).toBe(daylight);
    await expect.poll(() => beside(app!)).toBe(daylight);
    writeFileSync(file, saved);

    await promisify(execFile)(process.execPath, [cliBin, 'theme', 'reset'], { env: daemon.env });
    await expect.poll(() => background(page)).toBe('#0e0e10');
    await expect.poll(() => beside(app!)).toBe('#0e0e10');
  } finally {
    await app?.close();
    await daemon.stop();
  }
});

test('the drawings of the theme in use stay out of the pictures of other themes', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    app = await launchApp(daemon, mkdtempSync(join(daemon.home, 'profile-')));
    const page = app.window;
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Themes', exact: true }).click();
    await page.getByRole('button', { name: 'Apply Christmas' }).click();
    await expect.poll(() => drawingOf(page, '#root')).toContain('data:image/svg+xml');
    const picture = (name: string) => `li:has(button[aria-label*="${name}"])`;
    expect(await drawingOf(page, picture('Christmas'))).toContain('data:image/svg+xml');
    expect(await drawingOf(page, picture('Midnight'))).toBe('none');
  } finally {
    await app?.close();
    await daemon.stop();
  }
});
