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
      'See what the author answers',
    ]) {
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(page.getByRole('dialog', { name: title })).toBeVisible();
      await shot(title);
      if (title !== 'Send your review') continue;
      await page.getByRole('button', { name: 'Submit review…' }).click();
      await page.getByRole('menuitem', { name: /Request changes/ }).click();
      await expect(
        page.getByRole('article', { name: /^Changes requested/ }).getByText('Changes requested'),
      ).toBeVisible();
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
