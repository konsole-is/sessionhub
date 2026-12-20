import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { gitRepo, startScriptSession, startTestDaemon } from '../../../test/e2e/harness.ts';
import { Inbox } from '../src/main/inbox.ts';
import { launchApp, type TestApp } from './app.ts';

test('notification history and read state survive closing the desktop app', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const session = await startScriptSession(daemon, {
      cwd: gitRepo(daemon, 'widgets'),
      title: 'Improve search',
    });
    const profile = mkdtempSync(join(daemon.home, 'inbox-'));
    const inbox = new Inbox(join(profile, 'notifications.json'), () => {});
    const source = {
      sessionId: session.id,
      key: 'widgets',
      entry: { kind: 'comment' as const, id: 'one', threadId: null },
    };
    const earlier = inbox.receive({
      ...source,
      title: 'acme/widgets #12: sam reviewed',
      body: 'The new filters look good.',
    });
    inbox.mark([earlier], true);
    inbox.receive({
      ...source,
      sessionId: 'gone',
      title: 'acme/widgets #17: erin commented',
      body: 'Could we keep the last search when switching tabs?',
    });
    inbox.receive({
      ...source,
      title: 'acme/widgets #23: the session asks you',
      body: 'Should the search include archived sessions?',
    });
    app = await launchApp(daemon, profile);
    const page = app.window;
    const button = (name: RegExp) => page.getByRole('button', { name });
    await page.getByText('Improve search', { exact: true }).first().waitFor();
    await button(/^Notifications, 2/).click();
    const panel = page.getByRole('dialog', { name: 'Notifications' });
    await expect(panel).toBeVisible();
    await expect(button(/^Notifications, 2/)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('all.png') });
    await button(/^Unread/).click();
    await expect(panel.getByText(/sam reviewed/)).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('unread.png') });
    await button(/^Mark as read .*erin/).click();
    await expect(button(/^Notifications, 1/)).toBeVisible();
    await button(/^All$/).click();
    await button(/^Mark as unread .*erin/).click();
    await button(/^acme.*erin/).click();
    await expect(page.getByText(/This session is unavailable/)).toBeVisible();
    await button(/^Notifications, 1/).click();
    await button(/^acme.*session asks/).click();
    await expect(page.getByText('This pull request or issue is unavailable.')).toBeVisible();
    await button(/^Notifications, 0/).click();
    await button(/^Mark as unread .*sam/).click();
    await expect(button(/^Notifications, 1/)).toBeVisible();
    await app.close();
    app = undefined;
    app = await launchApp(daemon, profile);
    const next = app.window;
    await next.getByRole('button', { name: /^Notifications, 1/ }).click();
    await expect(next.getByText(/erin commented/)).toBeVisible();
    await next.getByRole('button', { name: 'Mark all as read' }).click();
    await next.getByRole('button', { name: /^Unread/ }).click();
    await expect(next.getByText(/caught up/)).toBeVisible();
  } finally {
    await app?.close();
    await daemon.stop();
  }
});
