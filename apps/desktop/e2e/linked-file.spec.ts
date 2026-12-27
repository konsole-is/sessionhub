import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import {
  agentScript,
  gitRepo,
  startScriptSession,
  startTestDaemon,
} from '../../../test/e2e/harness.ts';
import { launchApp, type TestApp } from './app.ts';

/**
 * Keeps the browser, the file manager, the viewers and the messages of the user closed, and
 * records what they would show.
 */
function recordOpened({ app }: TestApp) {
  return app.evaluateHandle(({ dialog, shell }) => {
    const opened: string[] = [];
    shell.openExternal = async (url) => void opened.push(url);
    shell.showItemInFolder = (path) => void opened.push(path);
    shell.openPath = async (path) => (opened.push(path), '');
    dialog.showErrorBox = (title) => void opened.push(title);
    return opened;
  });
}

test('the owner chooses where a linked file outside the session opens', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const config = await daemon.client.request('config.get', {});
    await daemon.client.request('config.set', {
      config: { ...config, editor: 'no-such-editor {file}' },
    });
    const report = join(daemon.home, 'report.html');
    writeFileSync(report, '<h1>Coverage</h1>\n');
    const session = await startScriptSession(daemon, { cwd: gitRepo(daemon, 'shop') });
    const agent = await agentScript(daemon, session.id);
    await agent.call('report_status', {
      summary: 'Measures the coverage.',
      phases: [{ title: 'Measure', state: 'doing', links: [report] }],
    });
    await agent.close();

    app = await launchApp(daemon);
    const page = app.window;
    const opened = await recordOpened(app);
    const link = page.getByRole('link', { name: 'report.html' });
    const choose = async (place: string) => {
      await link.click({ modifiers: ['ControlOrMeta'] });
      await page.getByRole('menuitem', { name: place }).click();
    };
    const menu = page.getByRole('menu', { name: 'Open report.html' });

    await choose('Open in browser');
    await expect(menu).toBeHidden();
    await choose('Show in folder');
    await expect(menu).toBeHidden();
    expect(await opened.jsonValue()).toEqual([pathToFileURL(report).href, report]);

    await choose('Open in editor');
    await expect(menu).toContainText('no-such-editor');
    await page.screenshot({ path: test.info().outputPath('menu.png') });

    await menu.getByRole('menuitem', { name: 'Read here' }).click();
    await expect(page.getByRole('main', { name: 'File reader' })).toContainText(
      '<h1>Coverage</h1>',
    );
    await page.screenshot({ path: test.info().outputPath('reader.png') });
  } finally {
    await app?.close(test.info().outputPath('trace.zip'));
    await daemon.stop();
  }
});

test('a click opens a picture, and on Windows not one on an unrelated share', async () => {
  const daemon = await startTestDaemon();
  let app: TestApp | undefined;
  try {
    const picture = join(realpathSync(daemon.home), 'chart.png');
    writeFileSync(picture, 'picture');
    const session = await startScriptSession(daemon, { cwd: gitRepo(daemon, 'shop') });
    const agent = await agentScript(daemon, session.id);
    await agent.call('add_artifact', { kind: 'file', title: 'Chart', path: picture });
    if (process.platform === 'win32')
      await agent.call('add_artifact', {
        kind: 'file',
        title: 'Remote',
        path: '\\\\other.invalid\\team\\chart.png',
      });
    await agent.close();

    app = await launchApp(daemon);
    const page = app.window;
    const opened = await recordOpened(app);
    await page.getByRole('tab', { name: /Artifacts/ }).click();
    if (process.platform === 'win32') {
      await page.getByRole('link', { name: 'Remote' }).click();
      await expect.poll(() => opened.jsonValue()).toEqual(['Could not open the path']);
      await opened.evaluate((list) => void list.splice(0));
    }
    await page.getByRole('link', { name: 'Chart' }).click();
    await expect.poll(() => opened.jsonValue()).toEqual([picture]);
  } finally {
    await app?.close(test.info().outputPath('trace.zip'));
    await daemon.stop();
  }
});
