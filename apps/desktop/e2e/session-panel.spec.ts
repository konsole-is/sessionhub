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
    writeFileSync(
      join(repo, 'design.md'),
      [
        '# Export design',
        'A single export job writes each report to a **new file** before publishing it.',
        '## Output format',
        '| Field | Type |\n| --- | --- |\n| Account | String |\n| Total | Decimal |',
        '## Write the report',
        'The writer streams rows in batches to keep memory usage low.',
        '```ts\nawait exportRows({ format: "csv", batchSize: 500 });\n```',
        '## Recovery',
        'Retry interrupted jobs from the last checkpoint.',
      ].join('\n\n'),
    );
    const recoveryPlan = 'export-recovery-plan.md';
    writeFileSync(join(repo, recoveryPlan), '# Export recovery plan');
    const agent = await agentScript(daemon, session.id);
    try {
      await agent.call('add_artifact', { kind: 'file', title: 'Export design', path: 'design.md' });
      writeFileSync(join(repo, 'streaming.md'), '# Decoding �');
      await agent.call('add_artifact', {
        kind: 'file',
        title: 'Streaming notes',
        path: 'streaming.md',
      });
      await agent.call('report_status', {
        summary:
          'The export design is ready for review. The next step is to verify recovery after interrupted writes.',
        phases: [
          {
            title: 'Prepare the CSV export',
            state: 'doing',
            links: [
              'design.md',
              'src/export.ts',
              'format.md',
              'checkpoints.md',
              recoveryPlan,
              'streaming.md',
              'https://github.com/acme/widgets/pull/42',
              'https://github.com/acme/catalog/pull/17',
              'https://github.com/acme/widgets/issues/35',
              'https://example.com/format',
            ],
            items: [
              {
                title: 'Write the export design',
                state: 'done',
                links: ['design.md', 'streaming.md'],
              },
              {
                title: 'Check interrupted writes',
                state: 'doing',
                links: ['tests/export-recovery.test.ts', 'tests/streaming.test.ts'],
              },
              ...Array.from({ length: 25 }, (_, index) => ({
                title: `Verify export batch ${index + 1}`,
                state: 'next',
              })),
            ],
          },
        ],
      });
      await agent.call('show_artifacts', {
        artifacts: ['design.md'],
        note: 'Please check the recovery section.',
      });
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
      const overviewFiles = page.getByRole('group', { name: 'Files' }).first();
      await page.setViewportSize({ width: 2000, height: 900 });
      await expect(overviewFiles.getByRole('link', { name: 'streaming.md' })).toBeVisible();
      await expect(page.getByRole('link', { name: /\.ts$/ })).toHaveCount(0);
      const last = overviewFiles.getByRole('link', { name: 'streaming.md' });
      const duplicate = page
        .getByRole('group', { name: 'Files' })
        .nth(1)
        .getByRole('link', { name: 'streaming.md' });
      await duplicate.click();
      await expect(page.getByRole('heading', { name: 'Decoding �' })).toBeVisible();
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.keyboard.press('Escape');
      await expect(last).toBeHidden();
      await expect(duplicate).toBeFocused();
      await page.setViewportSize({ width: 2000, height: 900 });
      await last.click();
      await expect(page.getByRole('heading', { name: 'Decoding �' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'streaming.md' })).toBeVisible();
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.keyboard.press('Escape');
      await expect(last).toBeFocused();
      await overviewFiles.getByRole('button', { name: 'Show less' }).click();
      await expect(overviewFiles.getByRole('button', { name: /Show more/ })).toBeVisible();
      await link.click();
      await expect(page.getByRole('heading', { name: 'Export design' })).toBeVisible();
      await page.setViewportSize({ width: 720, height: 540 });
      await page.getByRole('button', { name: 'Recovery' }).click();
      await expect(page.getByRole('heading', { name: 'Recovery' })).toBeFocused();
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(page.getByRole('region', { name: 'design.md' })).toBeVisible();
      await page.keyboard.press('Shift+Backspace');
      await expect(page.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
      await expect(link).toBeFocused();
      const git = page.getByRole('tab', { name: /^Git/ });
      await git.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('tab', { name: /^Git/, selected: true })).toBeFocused();
      const panel = page.getByRole('tablist', { name: 'Side column' });
      const navigation = panel.getByRole('tab', { name: 'Navigation' });
      await expect(navigation).toHaveAttribute('aria-selected', 'true');
      const filters = page
        .getByRole('navigation', { name: 'Pull requests and issues' })
        .getByRole('radio');
      await expect(filters).toHaveCount(5);
      const rows = await filters.evaluateAll((items) =>
        items.map((item) => item.getBoundingClientRect().top),
      );
      expect(new Set(rows).size).toBe(1);
      const position = await navigation.boundingBox();
      expect(position!.x).toBeGreaterThan((await git.boundingBox())!.x);
      await panel.getByRole('tab', { name: 'Activity' }).click();
      await expect(filters.first()).toBeHidden();
      await expect(panel.getByRole('tab').first()).toHaveText('Navigation');
      await panel.getByRole('tab', { name: /Phases/ }).click();
      const gitFiles = page.getByRole('group', { name: 'Files' }).first();
      const planLink = gitFiles.getByRole('link', { name: recoveryPlan, exact: true });
      await expect(planLink).toBeHidden();
      await gitFiles.getByRole('button', { name: /Show more/ }).click();
      await planLink.click();
      await expect(page.getByRole('tab', { name: 'Changes', selected: true })).toBeVisible();
      const changedFiles = page.getByRole('navigation', { name: 'Changed files' });
      await expect(changedFiles.getByRole('button', { name: recoveryPlan })).toHaveAttribute(
        'aria-current',
        'true',
      );
      await page.keyboard.press('Shift+Backspace');
      await expect(panel.getByRole('tab', { name: /Phases/, selected: true })).toBeVisible();
      await expect(planLink).toBeFocused();
      const phases = page
        .getByRole('region', { name: 'Phases' })
        .locator('[data-list-scroller]:visible');
      await phases.evaluate((list) => {
        list.scrollTop = 96;
      });
      await expect(phases).toHaveJSProperty('scrollTop', 96);
      await page.getByRole('tab', { name: 'Changes' }).click();
      await expect(navigation).toHaveAttribute('aria-selected', 'true');
      await expect(changedFiles).toBeVisible();
      expect((await navigation.boundingBox())!.x).toBe(position!.x);
      await panel.getByRole('tab', { name: 'Phases' }).click();
      await expect(phases).toHaveJSProperty('scrollTop', 96);
      const overview = page.getByRole('tab', { name: 'Overview' });
      await overview.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('tab', { name: 'Overview', selected: true })).toBeFocused();
      await expect(link).toBeVisible();
      await page.getByRole('tab', { name: 'Terminal' }).click();
      await expect(link).toBeVisible();
      await expect(page.getByText('Opened', { exact: true })).toBeVisible();
      await page.getByRole('tab', { name: /Phases/ }).click();
      const files = page.getByRole('group', { name: 'Files' }).first();
      await files.getByRole('button', { name: /Show more/ }).click();
      const shared = files.getByRole('link', { name: 'design.md' });
      await shared.click();
      await expect(page.getByRole('heading', { name: 'Export design' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(shared).toBeFocused();
      await expect(files.getByRole('button', { name: 'Show less' })).toBeVisible();
      await files.getByRole('button', { name: 'Show less' }).click();
      await expect(files.getByRole('link', { name: 'streaming.md' })).toBeHidden();
      await shared.click();
      await page.getByRole('button', { name: /Close file/ }).click();
      await expect(shared).toBeFocused();
    } finally {
      await app.close();
    }
  } finally {
    await daemon.stop();
  }
});
