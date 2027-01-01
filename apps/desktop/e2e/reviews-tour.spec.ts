import { expect, test } from '@playwright/test';
import { startTestDaemon } from '../../../test/e2e/harness.ts';
import { launchApp, type TestApp } from './app.ts';

test('the empty Reviews section offers its tour once, and the tour knows the default agent', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const config = await daemon.client.request('config.get', {});
    await daemon.client.request('config.set', { config: { ...config, defaultAgent: 'codex' } });
    app = await launchApp(daemon);
    const page = app.window;
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });
    const offer = page.getByRole('button', { name: 'Take the reviews tour' });

    await page.getByRole('button', { name: 'Skip setup' }).click();
    await expect(offer).toBeVisible();
    await shot('offer');
    await offer.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Start', exact: true }).click();
    await expect(
      page.getByRole('dialog', { name: 'Review pull requests of others' }),
    ).toBeVisible();

    for (const title of [
      'Pick a pull request',
      'Know the change before the code',
      'Ask about the code',
      'Decide on each suggestion',
      'Send your review',
      'Follow your concerns',
    ]) {
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(page.getByRole('dialog', { name: title })).toBeVisible();
      if (title === 'Ask about the code') {
        await page
          .getByRole('button', { name: 'Select line 10', exact: true })
          .click({ trial: true });
        await expect(page.getByRole('tab', { name: 'Files', selected: true })).toBeVisible();
        await expect(page.getByRole('region', { name: 'Your new review' })).toBeHidden();
      }
      if (title === 'Decide on each suggestion') {
        const panel = page.getByRole('tablist', { name: 'Side column' });
        await expect(panel.getByRole('tab').first()).toHaveText('Files');
        const review = panel.getByRole('tab', { name: /Your review/, selected: true });
        await expect(review).toBeVisible();
        await page.getByRole('button', { name: /pay\.ts · line 6/ }).click();
        await expect(page.getByRole('article').getByText('src/checkout/pay.ts')).toBeVisible();
        await expect(review).toBeVisible();
      }
      await shot(title);
      if (title !== 'Send your review') continue;
      const browser = await app.app.browserWindow(page);
      const size = await browser.evaluate((window) => window.getSize());
      await browser.evaluate((window) => window.setSize(960, 800));
      await page.getByRole('button', { name: 'Submit review…' }).click();
      await expect(page.getByRole('menu')).toBeInViewport({ ratio: 1 });
      await page.getByRole('menuitem', { name: /Request changes/ }).click();
      await expect(page.getByText(/^Your review is on GitHub/)).toBeVisible();
      await browser.evaluate((window, [width, height]) => window.setSize(width!, height!), size);
    }

    await page.getByRole('button', { name: 'Open this setting' }).click();
    await expect(page.getByRole('heading', { name: 'Agents', level: 2 })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start a review' })).toBeVisible();
    await expect(offer).toHaveCount(0);
    expect(await daemon.client.request('sessions.list', {})).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await app?.close();
    await daemon.stop();
  }
});
