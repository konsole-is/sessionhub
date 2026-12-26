import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type Page } from '@playwright/test';
import { resolvePaths } from '@sessionhub/protocol/node';
import {
  agentScript,
  cliBin,
  gitRepo,
  startScriptSession,
  startTestDaemon,
} from '../../../test/e2e/harness.ts';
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

/** Presses "Keep". The window can close before Playwright gets the answer to the mouse release. */
async function pressKeep(ask: Page) {
  const closed = ask.waitForEvent('close');
  await ask.getByRole('button', { name: 'Keep', exact: true }).hover();
  await ask.mouse.down();
  ask.mouse.up().catch(() => {});
  await closed;
}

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

test('a theme that the owner makes stays after a restart, and an agent can update it', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const profile = mkdtempSync(join(daemon.home, 'profile-'));
    const session = await startScriptSession(daemon, {
      cwd: gitRepo(daemon, 'widgets'),
      title: 'Restyle',
    });
    app = await launchApp(daemon, profile);
    let page = app.window;
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Themes', exact: true }).click();
    await page.getByRole('button', { name: 'Customize Midnight' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Deep water');
    await page.getByLabel('Background, as text').fill('#061826');
    await page.getByLabel('Panels, as text').fill('#0a2236');
    expect(await background(page)).toBe('#0e0e10');
    await page.getByRole('button', { name: 'Save and apply' }).click();
    await expect(page.getByRole('button', { name: 'Deep water is in use' })).toBeVisible();
    await app.close();
    app = undefined;

    app = await launchApp(daemon, profile);
    page = app.window;
    await expect.poll(() => background(page)).toBe('#061826');

    const agent = await agentScript(daemon, session.id);
    try {
      const { in_use } = JSON.parse(await agent.call('read_theme', {}));
      const opened = page.context().waitForEvent('page');
      const outcome = agent.call('propose_theme', {
        changes: { base: { background: '#0a1f12', panel: '#0f2a19' } },
        update: in_use.id,
      });
      const ask = await opened;
      await expect(ask.getByRole('heading', { name: 'Update “Deep water”?' })).toBeVisible();
      await pressKeep(ask);
      expect(await outcome).toContain('the saved theme "Deep water" has it');
      await expect.poll(() => background(page)).toBe('#0a1f12');
    } finally {
      await agent.close();
    }
  } finally {
    await app?.close();
    await daemon.stop();
  }
});

test('a look of an agent goes away by itself, and stays after Keep', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const session = await startScriptSession(daemon, {
      cwd: gitRepo(daemon, 'widgets'),
      title: 'Restyle',
    });
    app = await launchApp(daemon);
    const page = app.window;
    await expect(page.getByRole('heading', { name: 'Restyle' })).toBeVisible();
    const agent = await agentScript(daemon, session.id);
    const changes = { name: 'Deep water', base: { background: '#061826', panel: '#0a2236' } };
    const propose = async () => {
      const opened = page.context().waitForEvent('page');
      const outcome = agent.call('propose_theme', { changes });
      const ask = await opened;
      await expect(ask.getByText('From the session “Restyle”')).toBeVisible();
      await expect.poll(() => background(page)).toBe('#061826');
      return { ask, outcome };
    };
    try {
      const ignored = await propose();
      await expect(ignored.ask.getByText('8 seconds')).toBeVisible();
      // A page that starts during the trial shows the look too.
      await page.reload();
      await expect.poll(() => background(page)).toBe('#061826');
      expect(await ignored.outcome).toContain('did not press "Keep"');
      await expect.poll(() => background(page)).toBe('#0e0e10');

      const kept = await propose();
      await pressKeep(kept.ask);
      expect(await kept.outcome).toContain('kept the look');
      await expect
        .poll(async () => (await daemon.client.request('config.get', {})).theme.use)
        .toBe('kept');
      expect(await background(page)).toBe('#061826');
    } finally {
      await agent.close();
    }
  } finally {
    await app?.close();
    await daemon.stop();
  }
});

test('a drawing of an agent moves in the app, also after a restart without its file', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const profile = mkdtempSync(join(daemon.home, 'profile-'));
    const cwd = gitRepo(daemon, 'widgets');
    const session = await startScriptSession(daemon, { cwd, title: 'Restyle' });
    app = await launchApp(daemon, profile);
    let page = app.window;
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(page.getByRole('heading', { name: 'Restyle' })).toBeVisible();
    const sidebar = () =>
      page
        .locator('[data-section="sidebar"]')
        .first()
        .evaluate((element) => decodeURIComponent(getComputedStyle(element).backgroundImage));
    const file = join(cwd, 'rain.svg');
    writeFileSync(
      file,
      '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><title>rain</title></svg>',
    );
    const agent = await agentScript(daemon, session.id);
    try {
      const opened = page.context().waitForEvent('page');
      const scene = { sections: ['sidebar'], place: 'fill', file: 'rain.svg', opacity: 0.4 };
      const outcome = agent.call('propose_theme', { changes: { scenes: [scene] } });
      const ask = await opened;
      await expect.poll(sidebar).toContain('<title>rain</title>');
      await pressKeep(ask);
      expect(await outcome).toContain('kept the look');
    } finally {
      await agent.close();
    }
    rmSync(file);
    await app.close();
    app = undefined;

    app = await launchApp(daemon, profile);
    page = app.window;
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect.poll(sidebar).toContain('<title>rain</title>');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(sidebar).not.toContain('<title>rain</title>');
  } finally {
    await app?.close();
    await daemon.stop();
  }
});
