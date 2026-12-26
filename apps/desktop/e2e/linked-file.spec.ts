import { writeFileSync } from 'node:fs';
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

/** Keeps the browser and the file manager of the user closed, and records what they would open. */
function recordOpened({ app }: TestApp) {
  return app.evaluateHandle(({ shell }) => {
    const opened: string[] = [];
    shell.openExternal = async (url) => void opened.push(url);
    shell.showItemInFolder = (path) => void opened.push(path);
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
