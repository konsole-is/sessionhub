import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { resolvePaths } from '@sessionhub/protocol/node';
import { openDatabase } from '../../../packages/daemon/src/store/db.ts';
import { Store } from '../../../packages/daemon/src/store/store.ts';
import { prRead } from '../../../packages/daemon/test/fake-code-host.ts';
import {
  agentScript,
  gitRepo,
  startScriptSession,
  startTestDaemon,
} from '../../../test/e2e/harness.ts';
import { Inbox } from '../src/main/inbox.ts';
import { launchApp, type TestApp } from './app.ts';

test('a session question reaches the bell and opens its answer buttons', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const session = await startScriptSession(daemon, {
      cwd: gitRepo(daemon, 'widgets'),
      title: 'Search',
    });
    app = await launchApp(daemon);
    const page = app.window;
    await expect(page.getByRole('heading', { name: 'Search' })).toBeVisible();
    const hook = (event: string, payload: Record<string, unknown>) =>
      daemon.client.request('hooks.event', {
        agent: 'claude',
        event,
        payload,
        sessionEnv: session.id,
        configDir: null,
        ancestors: [],
        at: Date.now(),
      });
    await hook('UserPromptSubmit', { prompt: 'Improve search' });
    const agent = await agentScript(daemon, session.id);
    try {
      await agent.call('end_turn', {
        waiting_for: 'answer',
        question: 'Include archived sessions?',
        options: ['Include archives', 'Active only'],
      });
      await hook('Stop', { stop_hook_active: true });
    } finally {
      await agent.close();
    }
    await page.getByRole('button', { name: 'Notifications, 1 unread' }).click();
    const panel = page.getByRole('dialog', { name: 'Notifications' });
    await panel.getByRole('button', { name: /Include archived sessions/ }).click();
    const prompt = page.getByRole('region', { name: 'Needs you' });
    await expect(prompt.getByRole('button', { name: 'Include archives' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Notifications, 0 unread' })).toBeVisible();
  } finally {
    await app?.close();
    await daemon.stop();
  }
});

test('a proposed decision marks its project, and its alert opens the decision', async () => {
  const daemon = await startTestDaemon();
  const project = await daemon.client.request('projects.create', { name: 'Export' });
  let app: TestApp | undefined;
  try {
    const session = await startScriptSession(daemon, {
      cwd: gitRepo(daemon, 'widgets'),
      projectId: project.id,
      title: 'Format',
    });
    app = await launchApp(daemon);
    const page = app.window;
    await expect(page.getByRole('heading', { name: 'Format' })).toBeVisible();
    const row = page
      .getByRole('navigation', { name: 'Sessions' })
      .getByRole('group', { name: 'Export' });
    const dot = row.getByRole('img', { name: 'Unread alert' });
    await expect(dot).toBeHidden();

    const agent = await agentScript(daemon, session.id);
    await agent.call('publish_project', {
      request_id: 'initial',
      summary: 'Export the items of a session.',
      phases: [{ id: 'build', title: 'Build the export', step_ids: ['format'] }],
      sections: [{ id: 'file', title: 'Export file', body: 'The file holds one item.' }],
      steps: [{ id: 'format', title: 'Write the format', session_id: session.id }],
      links: [{ step_id: 'format', section_ids: ['file'], reason: 'Follow the format' }],
    });
    const propose = (title: string) =>
      agent.call('propose_decision', {
        title,
        reason: 'A second item is the backup.',
        alternatives: 'Keep one item.',
        consequences: 'The file grows.',
        sections: [],
        plan: [{ kind: 'add', title, after: null }],
        links: [],
      });
    try {
      await propose('Export two items');
      await propose('Sign the file');
    } finally {
      await agent.close();
    }
    await expect(dot).toBeVisible();
    await page.getByRole('button', { name: 'Notifications, 2 unread' }).click();
    const panel = page.getByRole('dialog', { name: 'Notifications' });
    await panel.getByRole('button', { name: /^Export: decision 001 waits for you/ }).click();
    await expect(page.getByRole('heading', { name: 'Export two items' })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Notifications, 1 unread' })).toBeVisible();
    await expect(dot).toBeVisible();

    // An answer outside this window clears the alert that the owner did not open.
    await daemon.client.request('projects.review', {
      projectId: project.id,
      command: { kind: 'reject', decisionId: '002', revision: 1 },
    });
    await expect(page.getByRole('button', { name: 'Notifications, 0 unread' })).toBeVisible();
    await expect(dot).toBeHidden();
  } finally {
    await app?.close();
    // The published files are read-only, and only the daemon removes them.
    await daemon.client.request('projects.delete', { projectId: project.id });
    await daemon.stop();
  }
});

test('resolving a discussion from Git clears its unread count without opening the bell', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const session = await startScriptSession(daemon, {
      cwd: gitRepo(daemon, 'widgets'),
      title: 'Review widgets',
    });
    const key = 'github:acme/widgets#5';
    const db = openDatabase(resolvePaths(daemon.env).database);
    try {
      const store = new Store(db);
      store.addArtifact(session.id, {
        kind: 'pr',
        title: '#5',
        url: 'https://github.com/acme/widgets/pull/5',
      });
      store.saveHostItem(key, { ...prRead(), fetchedAt: Date.now(), final: false });
      store.openDiscussion(key, 'T1', Date.now());
    } finally {
      db.close();
    }
    const profile = mkdtempSync(join(daemon.home, 'inbox-'));
    const inbox = new Inbox(join(profile, 'notifications.json'), () => {});
    inbox.receive({
      sessionId: session.id,
      key,
      entry: { kind: 'thread', id: 'C1', threadId: 'T1' },
      title: 'Review widgets',
      body: 'Please check the export.',
    });
    app = await launchApp(daemon, profile);
    const page = app.window;
    await expect(page.getByRole('button', { name: 'Notifications, 1 unread' })).toBeVisible();
    await page.getByRole('tab', { name: 'Git' }).click();
    await page.getByRole('tab', { name: 'Conversation' }).click();
    await page.getByRole('button', { name: 'Resolve discussion' }).click();
    await expect(page.getByRole('button', { name: 'Notifications, 0 unread' })).toBeVisible();
  } finally {
    await app?.close();
    await daemon.stop();
  }
});

for (const from of ['terminal', 'bell', 'terminal after an upgrade'] as const)
  test(`resolving from the ${from} clears Overview, the bell and Git together`, async () => {
    const daemon = await startTestDaemon();
    let app: TestApp | undefined;
    try {
      const cwd = gitRepo(daemon, 'widgets');
      const session = await startScriptSession(daemon, { cwd, title: 'Review widgets' });
      const key = 'github:acme/widgets#5';
      const url = 'https://github.com/acme/widgets/pull/5';
      const db = openDatabase(resolvePaths(daemon.env).database);
      let comment_id: number;
      try {
        const store = new Store(db);
        store.addArtifact(session.id, { kind: 'pr', title: '#5', url });
        store.saveHostItem(key, { ...prRead(), fetchedAt: Date.now(), final: false });
        comment_id = store.createThread({
          sessionId: session.id,
          root: cwd,
          path: 'export.ts',
          fromLine: 1,
          toLine: 1,
          host: { host: 'github', hostName: 'GitHub', threadId: 'T1', prUrl: url, outdated: false },
        });
      } finally {
        db.close();
      }
      const agent = await agentScript(daemon, session.id);
      try {
        const question = 'Export archived widgets?';
        await agent.call('report_status', { summary: 'Review the export.', phases: [] });
        await agent.call('ask_owner', { comment_id, question });
        const { pending_questions } = JSON.parse(await agent.call('read_status', {}));
        const { asked_at } = pending_questions[0];
        const profile = mkdtempSync(join(daemon.home, 'inbox-'));
        const legacy = from === 'terminal after an upgrade';
        if (legacy) {
          const items = await daemon.client.request('git.waiting', { keys: [key] });
          expect(items[0]?.offline).toBe(true);
        }
        new Inbox(join(profile, 'notifications.json'), () => {}).receive({
          sessionId: session.id,
          key,
          entry: {
            kind: 'thread',
            id: 'C1',
            threadId: 'T1',
            ...(legacy ? {} : { askedAt: asked_at }),
          },
          title: 'acme/widgets #5: the session asks you',
          body: question,
        });
        app = await launchApp(daemon, profile);
        const page = app.window;
        await page.getByRole('tab', { name: 'Overview' }).click();
        const request = page.getByRole('region', { name: 'Needs you' });
        await expect(request.getByText(question)).toBeVisible();
        await expect(page.getByRole('button', { name: 'Notifications, 1 unread' })).toBeVisible();
        if (from !== 'bell') await agent.call('resolve_owner_question', { comment_id, asked_at });
        else {
          await page.getByRole('button', { name: 'Notifications, 1 unread' }).click();
          const panel = page.getByRole('dialog', { name: 'Notifications' });
          await panel.getByRole('button', { name: 'Resolve discussion' }).click();
        }
        await expect(request).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Notifications, 0 unread' })).toBeVisible();
        await page.keyboard.press('Escape');
        await page.getByRole('tab', { name: 'Terminal', exact: true }).click();
        await page.getByRole('tab', { name: /Activity/ }).click();
        await expect(page.getByText(question, { exact: true })).toHaveCount(0);
        const view = await daemon.client.request('git.get', { sessionId: session.id });
        expect(view.items.find((item) => item.key === key)?.waiting).toEqual([]);
      } finally {
        await agent.close();
      }
    } finally {
      await app?.close();
      await daemon.stop();
    }
  });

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
    const sidebar = page.getByRole('navigation', { name: 'Sessions' });
    const bell = sidebar.getByRole('button', { name: 'Notifications, 2 unread' });
    await expect(bell).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath('sidebar.png'),
      clip: { x: 0, y: 32, width: 280, height: 88 },
    });
    await button(/^Notifications, 2/).click();
    const panel = page.getByRole('dialog', { name: 'Notifications' });
    const all = panel.getByRole('button', { name: 'All', exact: true });
    await expect(panel).toBeVisible();
    await expect(button(/^Notifications, 2/)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('all.png') });
    await button(/^Unread/).click();
    await expect(panel.getByText(/sam reviewed/)).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('unread.png') });
    await all.click();
    await button(/^Close notifications$/).click();
    await button(/^Settings$/).click();
    await bell.click();
    await all.focus();
    await page.keyboard.press('Control+f');
    await expect(all).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await button(/^Back to the session$/).click({ timeout: 2000 });
    const opened = page.context().waitForEvent('page', { timeout: 5000 });
    await button(/^Open the floating panel$/).click();
    const floating = await opened;
    const smallBell = floating.getByRole('button', { name: 'Notifications, 2 unread' });
    await expect(smallBell).toBeVisible();
    let clickedDuringReload = false;
    await page.route(
      '**/assets/index-*.js',
      async (route) => {
        await smallBell.click();
        clickedDuringReload = true;
        await route.continue();
      },
      { times: 1 },
    );
    await page.reload();
    expect(clickedDuringReload).toBe(true);
    await expect(panel).toBeVisible({ timeout: 2000 });
    await expect(page.getByRole('textbox', { name: 'Terminal input' }).first()).toBeAttached();
    await expect(bell).toBeFocused({ timeout: 2000 });
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await page.screenshot({ path: test.info().outputPath('main.png') });
    await button(/^Open a repo/).click();
    const launcher = page.getByRole('dialog', { name: 'Open a repo' });
    await expect(launcher).toBeVisible();
    await smallBell.click();
    await page.waitForFunction(() => document.hasFocus(), undefined, { timeout: 2500 });
    await page.keyboard.press('Tab');
    await expect(panel).toBeHidden({ timeout: 1000 });
    await page.keyboard.press('Escape');
    await expect(launcher).toBeHidden();
    await expect(panel).toBeVisible({ timeout: 2000 });
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await button(/^Minimize$/).click();
    await floating.screenshot({ path: test.info().outputPath('floating.png') });
    await smallBell.click();
    await expect(panel).toBeVisible();
    await expect(floating.getByRole('dialog', { name: 'Notifications' })).toHaveCount(0);
    await expect(bell).toBeVisible();
    await expect(panel.getByText(/erin commented/)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('from-panel.png') });
    await button(/^Mark as read .*erin/).click();
    await expect(floating.getByRole('button', { name: 'Notifications, 1 unread' })).toBeVisible();
    await button(/^acme.*session asks/).click();
    await expect(page.getByText('This pull request or issue is unavailable.')).toBeVisible();
    await button(/^Notifications, 1/).click();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden({ timeout: 2000 });
    await expect(page.getByText('This pull request or issue is unavailable.')).toBeVisible();
    await button(/^Notifications, 1/).click();
    await button(/^Mark as unread .*erin/).click();
    await expect(smallBell).toBeVisible();
    await button(/^acme.*erin/).click();
    await expect(page.getByText(/This session is unavailable/)).toBeVisible();
    await bell.click();
    await button(/^Unread/).click();
    await button(/^Mark as read .*session asks/).press('Enter');
    await expect(button(/^Mark as read .*erin/)).toBeFocused({ timeout: 2000 });
    await page.keyboard.press('Enter');
    await expect(button(/^Unread/)).toBeFocused({ timeout: 2000 });
    await button(/^View all$/).press('Enter');
    await expect(all).toBeFocused({ timeout: 2000 });
    await button(/^Mark as unread .*sam/).click();
    await expect(button(/^Notifications, 1/)).toBeVisible();
    await app.close();
    app = undefined;
    app = await launchApp(daemon, profile);
    const next = app.window;
    await next.getByRole('button', { name: /^Notifications, 1/ }).click();
    await expect(next.getByText(/erin commented/)).toBeVisible();
    await next.getByRole('button', { name: /^Unread/ }).click();
    await next.getByRole('button', { name: 'Mark all as read' }).press('Enter');
    await expect(next.getByRole('button', { name: /^Unread/ })).toBeFocused({ timeout: 2000 });
    await expect(next.getByText(/caught up/)).toBeVisible();
  } finally {
    await app?.close();
    await daemon.stop();
  }
});
