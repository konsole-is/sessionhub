import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  agentScript,
  gitRepo,
  startScriptSession,
  startTestDaemon,
} from '../../../test/e2e/harness.ts';
import { launchApp } from './app.ts';

test('review a worktree artifact from the same panel in Terminal and Overview', async () => {
  const daemon = await startTestDaemon();
  try {
    const repo = gitRepo(daemon, 'widgets');
    const session = await startScriptSession(daemon, { cwd: repo, title: 'Export' });
    writeFileSync(join(repo, 'design.md'), '# Export design\n');
    const agent = await agentScript(daemon, session.id);
    try {
      await agent.call('add_artifact', { kind: 'file', title: 'Export design', path: 'design.md' });
    } finally {
      await agent.close();
    }
    const app = await launchApp(daemon);
    try {
      const page = app.window;
      const link = page.getByRole('link', { name: 'Export design' });
      await expect(link).toBeVisible();
      const bounds = await link.boundingBox();
      await page.getByRole('tab', { name: 'Overview' }).click();
      await expect(page.getByRole('region', { name: 'Summary' })).toBeVisible();
      await expect(link).toBeVisible();
      expect(await link.boundingBox()).toEqual(bounds);
      await link.click();
      await expect(page.getByRole('tab', { name: 'Changes', selected: true })).toBeVisible();
      await expect(page.getByRole('button', { name: /design\.md/ })).toHaveAttribute(
        'aria-current',
        'true',
      );
      await expect(page.getByRole('tablist', { name: 'Side column' })).toBeHidden();
      await page.keyboard.press('Shift+Backspace');
      await expect(page.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
      await expect(link).toBeFocused();
      await page.getByRole('tab', { name: 'Terminal' }).click();
      await expect(link).toBeVisible();
    } finally {
      await app.close();
    }
  } finally {
    await daemon.stop();
  }
});
