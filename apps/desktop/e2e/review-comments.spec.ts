import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { resolvePaths } from '@sessionhub/protocol/node';
import { openDatabase } from '../../../packages/daemon/src/store/db.ts';
import { NO_HOST_DATA, Store } from '../../../packages/daemon/src/store/store.ts';
import { reviewRecord } from '../../../packages/daemon/test/helpers.ts';
import { gitRepo, startScriptSession, startTestDaemon } from '../../../test/e2e/harness.ts';
import { Inbox } from '../src/main/inbox.ts';
import { launchApp, type TestApp } from './app.ts';

test('a notification about a new comment opens it in the review, and every count clears', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const cwd = gitRepo(daemon, 'widgets');
    const session = await startScriptSession(daemon, { cwd, title: 'Review faster export' });
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
    const db = openDatabase(resolvePaths(daemon.env).database);
    try {
      new Store(db).insertReview(
        reviewRecord({
          sessionId: session.id,
          mainCheckout: cwd,
          head,
          notifiedHead: head,
          base: head,
          hostData: {
            ...NO_HOST_DATA,
            viewer: 'owner',
            comments: [
              {
                id: 'IC_1',
                author: { login: 'mona', bot: false },
                body: 'The export now streams.',
                url: 'https://github.com/acme/widgets/pull/7#issuecomment-1',
                createdAt: Date.now(),
                editedAt: null,
              },
            ],
          },
        }),
      );
    } finally {
      db.close();
    }
    const profile = mkdtempSync(join(daemon.home, 'inbox-'));
    new Inbox(join(profile, 'notifications.json'), () => {}).receive({
      sessionId: session.id,
      review: { comments: [{ id: 'IC_1', entry: { kind: 'others' } }] },
      title: 'acme/widgets #7: mona commented',
      body: 'The export now streams.',
    });
    app = await launchApp(daemon, profile);
    const page = app.window;
    await expect(page.getByRole('tab', { name: /^Reviews.*1 new comment/ })).toBeVisible();
    await page.getByRole('button', { name: 'Notifications, 1 unread' }).click();
    const panel = page.getByRole('dialog', { name: 'Notifications' });
    await panel.getByRole('button', { name: /^acme.*mona commented/ }).click();
    const reviews = page.getByRole('tabpanel', { name: /^Reviews/ });
    await expect(reviews.getByText('The export now streams.')).toBeVisible();
    await expect(reviews.getByText('New', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Notifications, 0 unread' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Reviews', exact: true })).toBeVisible();
  } finally {
    await app?.close();
    await daemon.stop();
  }
});
