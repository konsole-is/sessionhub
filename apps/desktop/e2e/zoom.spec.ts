import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startTestDaemon } from '../../../test/e2e/harness.ts';
import { launchApp, type TestApp } from './app.ts';

/** The zoom and the width of each window, by the title of its page. */
const windows = ({ app }: TestApp) =>
  app.evaluate(({ BrowserWindow }) =>
    Object.fromEntries(
      BrowserWindow.getAllWindows().map((window) => [
        window.webContents.getURL().includes('panel') ? 'panel' : 'main',
        {
          zoom: Math.round(window.webContents.getZoomFactor() * 100),
          width: window.getBounds().width,
        },
      ]),
    ),
  );

/** The factor that the page gets for the parts that keep their size. */
const factor = (page: Page) =>
  page.evaluate(() => document.documentElement.style.getPropertyValue('--zoom'));

/** Saves a picture of a window. A screenshot of Playwright cuts off a page that is zoomed. */
async function takePicture({ app }: TestApp, page: Page, name: string): Promise<void> {
  const window = await app.browserWindow(page);
  const png = await window.evaluate(async ({ webContents }) =>
    (await webContents.capturePage()).toPNG().toString('base64'),
  );
  writeFileSync(test.info().outputPath(name), Buffer.from(png, 'base64'));
}

test('the zoom changes every window at once and stays after a restart', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const profile = mkdtempSync(join(daemon.home, 'profile-'));
    app = await launchApp(daemon, profile);
    let page = app.window;
    const opened = app.app.waitForEvent('window');
    await page.getByRole('button', { name: 'Open the floating panel' }).click();
    const panel = await opened;
    await expect(panel.getByRole('button', { name: 'Open the main window' })).toBeVisible();
    expect(await windows(app)).toMatchObject({
      main: { zoom: 100 },
      panel: { zoom: 100, width: 320 },
    });

    const full = await page.evaluate(() => window.innerWidth);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    for (let click = 0; click < 5; click++)
      await page.getByRole('button', { name: 'Zoom in' }).click();
    await expect
      .poll(() => windows(app!))
      .toMatchObject({
        main: { zoom: 125 },
        panel: { zoom: 125, width: 400 },
      });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(Math.round(full / 1.25));
    expect(await factor(page)).toBe('1.25');
    await takePicture(app, page, 'settings-125.png');
    await takePicture(app, panel, 'panel-125.png');

    await page.keyboard.press('ControlOrMeta+Equal');
    await expect.poll(() => windows(app!)).toMatchObject({ main: { zoom: 130 } });
    await expect(page.getByRole('group', { name: 'Zoom' }).getByRole('status')).toHaveText('130%');
    await panel.keyboard.press('ControlOrMeta+Minus');
    await expect
      .poll(() => windows(app!))
      .toMatchObject({
        main: { zoom: 125 },
        panel: { zoom: 125, width: 400 },
      });
    await app.close();
    app = undefined;

    app = await launchApp(daemon, profile);
    page = app.window;
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
    expect(await windows(app)).toMatchObject({ main: { zoom: 125 } });
    await expect.poll(() => factor(page)).toBe('1.25');
    await page.keyboard.press('ControlOrMeta+0');
    await expect.poll(() => windows(app!)).toMatchObject({ main: { zoom: 100 } });

    // The way back stays in reach at the largest zoom in the smallest window.
    const config = await daemon.client.request('config.get', {});
    await daemon.client.request('config.set', { config: { ...config, zoom: 200 } });
    await expect.poll(() => windows(app!)).toMatchObject({ main: { zoom: 200 } });
    await (await app.app.browserWindow(page)).evaluate((window) => window.setSize(960, 600));
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Zoom out' }).hover();
    await takePicture(app, page, 'settings-200-small.png');
    await page.getByRole('button', { name: 'Reset zoom' }).click();
    await expect.poll(() => windows(app!)).toMatchObject({ main: { zoom: 100 } });
  } finally {
    await app?.close();
    await daemon.stop();
  }
});
