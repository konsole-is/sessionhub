import { expect, test, type Page } from '@playwright/test';
import { gitRepo, startScriptSession, startTestDaemon } from '../../../test/e2e/harness.ts';
import type { Bridge } from '../src/shared/bridge.ts';
import { launchApp, type TestApp } from './app.ts';

const storageOf = (page: Page) => page.evaluate(() => ({ ...localStorage }));

async function startFromSettings(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Start the sessions tour' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Open a repository' })).toBeVisible();
}

test('the sessions tour shows demo data only, and gives the app back as it was', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const session = await startScriptSession(daemon, {
      cwd: gitRepo(daemon, 'widgets'),
      title: 'Search',
    });
    app = await launchApp(daemon);
    const page = app.window;
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const own = page.getByRole('heading', { name: 'Search' });
    const demo = page.getByRole('heading', { name: 'Keep the cart after sign-in' });
    await expect(own).toBeVisible();
    const config = await daemon.client.request('config.get', {});
    const storage = await storageOf(page);
    const steps = await page.evaluate(() => history.length);

    await startFromSettings(page);
    await expect(page.getByText('Demo data. Nothing here is real.')).toBeVisible();
    await expect(page.getByText('Search', { exact: true })).toHaveCount(0);
    for (const title of [
      'All your sessions',
      'Answer your agent',
      'See where the work stands',
      'Review the code',
      'Follow the pull request',
      'Let the agent handle reviews',
    ]) {
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(page.getByRole('dialog', { name: title })).toBeVisible();
      await page.screenshot({ path: test.info().outputPath(`${title}.png`) });
      if (title === 'Review the code') {
        await page
          .getByRole('button', { name: 'Select line 16', exact: true })
          .click({ trial: true });
      }
      if (title !== 'Answer your agent') continue;
      await page.getByRole('button', { name: '30 days' }).click();
      await expect(page.getByRole('button', { name: '30 days' })).toHaveCount(0);
    }
    await page.getByRole('button', { name: 'Open this setting' }).click();
    await expect(page.getByRole('heading', { name: 'Auto-fix', level: 2 })).toBeVisible();
    await page.getByRole('button', { name: 'Back to the session' }).click();
    await expect(own).toBeVisible();
    expect(await storageOf(page)).toEqual({ ...storage, 'walkthrough.tour.sessions': 'taken' });

    // The back button of a mouse finds no address of a tour.
    expect(await page.evaluate(() => history.length)).toBe(steps);

    // A click in the floating panel ends the tour and shows what it asks for.
    const opened = page.context().waitForEvent('page');
    await page.getByRole('button', { name: 'Open the floating panel' }).click();
    const panel = await opened;
    await startFromSettings(page);
    await panel.getByRole('button', { name: /^Notifications/ }).click();
    await expect(page.getByRole('dialog', { name: 'Notifications' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(own).toBeVisible();
    await startFromSettings(page);
    await panel.evaluate(
      (id) => (window as unknown as { sessionhub: Bridge }).sessionhub.showSession(id),
      session.id,
    );
    await expect(own).toBeVisible();
    await expect(demo).toHaveCount(0);

    // Escape leaves too, and the daemon saw nothing of any tour.
    await startFromSettings(page);
    await page.keyboard.press('Escape');
    await expect(own).toBeVisible();
    expect(await daemon.client.request('config.get', {})).toEqual(config);
    expect((await daemon.client.request('sessions.list', {})).map(({ id }) => id)).toEqual([
      session.id,
    ]);
    expect(errors).toEqual([]);
  } finally {
    await app?.close();
    await daemon.stop();
  }
});

test('the empty window offers the sessions tour', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    app = await launchApp(daemon);
    const page = app.window;
    await page.getByRole('button', { name: 'Skip setup' }).click();
    await page.getByRole('button', { name: 'Take the sessions tour' }).click();
    await expect(page.getByRole('dialog', { name: 'Open a repository' })).toBeVisible();
    await page.getByRole('button', { name: 'Leave tour' }).first().click();
    await expect(page.getByText('No session is open.')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('empty.png') });
  } finally {
    await app?.close();
    await daemon.stop();
  }
});
