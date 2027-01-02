import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  gitRepo,
  startScriptSession,
  startTestDaemon,
  type TestDaemon,
} from '../../../test/e2e/harness.ts';
import { launchApp, type TestApp } from './app.ts';

/** Says a word to the agent of `sessionId` through the daemon alone, and waits for its answer. */
async function expectAgentAnswers(daemon: TestDaemon, sessionId: string, word: string) {
  const terminals = await daemon.client.request('terminals.list', { sessionId });
  const { id: terminalId } = terminals.find(({ kind }) => kind === 'agent')!;
  await daemon.client.request('terminals.write', { terminalId, data: `${word}\r` });
  await expect
    .poll(async () => {
      const { buffer } = await daemon.client.request('terminals.attach', { terminalId });
      await daemon.client.request('terminals.detach', { terminalId });
      return buffer;
    })
    .toContain(`got: ${word}`);
}

/** Makes the Linux desktop of the test say that it shows tray icons. */
function giveTray(daemon: TestDaemon): void {
  const bin = join(daemon.home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'dbus-send'), '#!/bin/sh\necho "   variant       boolean true"\n');
  chmodSync(join(bin, 'dbus-send'), 0o755);
  daemon.env.PATH = `${bin}${delimiter}${daemon.env.PATH}`;
}

const windowShown = ({ app }: TestApp) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()));

async function clickToClose(button: Locator) {
  const mouse = button.page().mouse;
  await expect(button).toBeEnabled();
  await button.hover();
  await mouse.down();
  // Electron can close the window before Playwright gets the reply to the mouse release.
  try {
    await mouse.up();
  } catch (error) {
    const closed = 'Target page, context or browser has been closed';
    if (!(error instanceof Error) || !error.message.includes(closed)) throw error;
  }
}

test('an agent works on after the app closed', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const config = await daemon.client.request('config.get', {});
    await daemon.client.request('config.set', { config: { ...config, closeToTray: false } });
    const session = await startScriptSession(daemon, { cwd: gitRepo(daemon, 'shop') });
    app = await launchApp(daemon);
    const ended = once(app.app.process(), 'exit');
    await app.window.getByRole('button', { name: 'Close', exact: true }).click();
    const notice = app.window.getByRole('dialog', { name: 'Your agent keeps working' });
    await clickToClose(notice.getByRole('button', { name: 'Close window' }));
    expect(await ended).toEqual([0, null]);
    await expectAgentAnswers(daemon, session.id, 'after-the-close');
  } finally {
    await app?.close().catch(() => {});
    await daemon.stop();
  }
});

test('the first close explains the tray, and the app goes on there', async () => {
  test.skip(
    process.platform === 'linux' && !process.env.DISPLAY,
    'Without a display, Electron cannot make a tray icon.',
  );
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    if (process.platform === 'linux') giveTray(daemon);
    const session = await startScriptSession(daemon, { cwd: gitRepo(daemon, 'shop') });
    app = await launchApp(daemon);
    const page = app.window;
    await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    const notice = page.getByRole('dialog', { name: /sessionhub stays in|keeps? working/ });
    await expect(notice).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('notice.png') });
    expect(await windowShown(app)).toBe(true);

    await notice.getByRole('button', { name: 'Close window' }).click();
    await expect.poll(() => windowShown(app!)).toBe(false);
    await expectAgentAnswers(daemon, session.id, 'in-the-tray');

    await app.startAgain();
    await expect.poll(() => windowShown(app!)).toBe(true);
    // The notice shows once.
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect.poll(() => windowShown(app!)).toBe(false);
    await expect(notice).toBeHidden();
  } finally {
    await app?.close();
    await daemon.stop();
  }
});

async function closeMain({ app }: TestApp, page: Page) {
  // The page can close before Electron tells the app to forget the old main window.
  const window = await app.browserWindow(page);
  const state = await window.evaluateHandle((window) => {
    const state = { closed: false };
    window.once('closed', () => (state.closed = true));
    return state;
  });
  await Promise.all([
    page.waitForEvent('close'),
    clickToClose(page.getByRole('button', { name: 'Close', exact: true })),
  ]);
  await expect
    .poll(() => state.jsonValue(), { message: 'Electron closed the main window' })
    .toEqual({ closed: true });
}

test('the floating panel and the Dock open a main window that closed', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const config = await daemon.client.request('config.get', {});
    await daemon.client.request('config.set', { config: { ...config, closeToTray: false } });
    const cwd = gitRepo(daemon, 'shop');
    await startScriptSession(daemon, { cwd, title: 'Fix cart' });
    await startScriptSession(daemon, { cwd, title: 'Add search' });
    const profile = mkdtempSync(join(daemon.home, 'profile-'));
    writeFileSync(join(profile, 'close-notice.json'), '{}');
    app = await launchApp(daemon, profile);
    const opened = app.app.waitForEvent('window');
    await app.window.getByRole('button', { name: 'Open the floating panel' }).click();
    const panel = await opened;

    let main = app.window;
    for (const title of ['Fix cart', 'Add search']) {
      const session = panel.getByRole('button', { name: title });
      await expect(session).toBeVisible();
      await closeMain(app, main);
      const next = app.app.waitForEvent('window');
      await session.click();
      main = await next;
      await expect(main.getByRole('heading', { name: title })).toBeVisible();
    }

    await closeMain(app, main);
    const next = app.app.waitForEvent('window');
    // Only macOS sends this event, for a click on the Dock icon.
    await app.app.evaluate(({ app }) => void app.emit('activate'));
    const reopened = await next;
    await expect(reopened.getByRole('button', { name: 'Open the floating panel' })).toBeVisible();
  } finally {
    await app?.close().catch(() => {});
    await daemon.stop();
  }
});
