import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  agentScript,
  gitRepo,
  saveLogOnFailure,
  startScriptSession,
  startTestDaemon,
  type TestDaemon,
} from '../../../test/e2e/harness.ts';
import { launchApp, type TestApp } from './app.ts';

let daemon: TestDaemon;
/** The daemon that afterEach stops: only one that this test started. */
let started: TestDaemon | undefined;
let app: TestApp | undefined;

test.beforeEach(async () => {
  started = undefined;
  daemon = await startTestDaemon();
  started = daemon;
});

// Playwright reads the fixtures of a hook from its first parameter, which must be an object
// pattern. These specs use no fixture: a page fixture would start a browser.
// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo) => {
  const failed = testInfo.status !== testInfo.expectedStatus;
  try {
    // CI keeps the picture: it is how a person sees the app on a system that they do not have.
    if (process.env.CI) await app?.window.screenshot({ path: testInfo.outputPath('window.png') });
  } catch {
    // The window of a failed test can be gone, and the trace below still says why.
  }
  try {
    await app?.close(failed ? testInfo.outputPath('trace.zip') : undefined);
  } finally {
    app = undefined;
    saveLogOnFailure(started, {
      name: testInfo.title,
      result: { state: failed ? 'fail' : 'pass' },
    });
    await started?.stop();
  }
});

/** Opens the project called `name` from its row in the sidebar, and returns its view. */
async function openProject(window: Page, name: string) {
  const group = window.getByRole('navigation', { name: 'Sessions' }).getByRole('group', { name });
  await group.getByRole('button', { name: new RegExp(`^${name}`) }).click();
  return window.getByRole('region', { name });
}

test('create a project from a session and see its plan', async () => {
  const repo = gitRepo(daemon, 'widgets');
  const session = await startScriptSession(daemon, { cwd: repo, title: 'Export' });
  const agent = await agentScript(daemon, session.id);
  await agent.call('report_status', {
    summary: 'Building the export.',
    phases: [
      { title: 'Write the parser', state: 'done' },
      { title: 'Write the command', state: 'doing' },
    ],
  });
  await agent.close();
  app = await launchApp(daemon);
  const { window } = app;

  await window.getByRole('button', { name: 'More' }).click();
  await window.getByRole('menuitem', { name: 'New project from this session' }).click();
  const dialog = window.getByRole('dialog', { name: 'New project from Export' });
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toBeHidden();
  // The Phases column beside the terminal can show the plan of the new project.
  await window
    .getByRole('radiogroup', { name: 'Show' })
    .getByRole('radio', { name: 'Project' })
    .check();
  await expect(
    window.getByRole('list', { name: 'Project plan' }).locator('[data-step-id]'),
  ).toHaveCount(2);

  const view = await openProject(window, 'Export');
  const plan = view.getByRole('region', { name: 'Plan' });
  await expect(plan.getByRole('button', { name: /^Remove "/ })).toHaveCount(2);
  await expect(plan.getByRole('button', { name: 'Remove "Write the parser"' })).toBeVisible();
  await expect(plan.getByRole('button', { name: 'Remove "Write the command"' })).toBeVisible();
});

test('confirm a stopped change and see the step leave the plan', async () => {
  const repo = gitRepo(daemon, 'widgets');
  const project = await daemon.client.request('projects.create', { name: 'Export' });
  const holder = await startScriptSession(daemon, {
    cwd: repo,
    projectId: project.id,
    title: 'Parser (Sam)',
  });
  await daemon.client.request('projects.changePlan', {
    projectId: project.id,
    changes: [{ kind: 'add', title: 'Parser', after: null, sessionId: null }],
  });
  const [step] = (await daemon.client.request('projects.get', { projectId: project.id })).steps;
  const agent = await agentScript(daemon, holder.id);
  await agent.call('report_status', {
    summary: 'Writing the parser.',
    phases: [{ title: 'Write the parser', state: 'doing', step_id: step!.id }],
  });
  await agent.close();
  app = await launchApp(daemon);
  const { window } = app;

  const view = await openProject(window, 'Export');
  const plan = view.getByRole('region', { name: 'Plan' });
  await plan.getByRole('button', { name: 'Remove "Parser"' }).click();
  const dialog = window.getByRole('dialog', { name: 'Confirm the plan change' });
  await expect(dialog).toContainText(
    'Step "Parser" is held by Parser (Sam). It is doing: 0 of 1 phases done.',
  );
  await dialog
    .getByRole('textbox', { name: 'Reason' })
    .fill('The parser moves to the next release.');
  await dialog.getByRole('button', { name: 'Confirm' }).click();

  await expect(dialog).toBeHidden();
  await expect(plan).toContainText('The plan has no steps yet.');
  expect((await daemon.client.request('projects.get', { projectId: project.id })).steps).toEqual(
    [],
  );
});

test('launches into a project and deletes the project without losing its session', async () => {
  const { client } = daemon;
  const repo = gitRepo(daemon, 'widgets');
  const config = await client.request('config.get', {});
  await client.request('config.set', { config: { ...config, pinned: [repo] } });
  const project = await client.request('projects.create', { name: 'Export' });
  app = await launchApp(daemon);
  const { window } = app;
  const view = await openProject(window, 'Export');
  await window.keyboard.press('Control+Space');
  const picker = window.getByRole('dialog', { name: 'Open a repo' });
  await expect(picker.getByRole('combobox', { name: 'Project' })).toHaveValue(project.id);
  await expect(picker.getByRole('combobox', { name: 'Repo name or path' })).toBeFocused();
  await picker
    .getByRole('option', { name: /widgets/ })
    .first()
    .click();
  await expect
    .poll(async () => (await client.request('sessions.list', {}))[0]?.projectId)
    .toBe(project.id);
  const [session] = await client.request('sessions.list', {});
  await expect(view).toBeHidden();
  await window.keyboard.press('Control+Space');
  await expect(picker.getByRole('combobox', { name: 'Project' })).toHaveValue(project.id);
  await window.keyboard.press('Escape');
  await window.getByRole('button', { name: /^Export/ }).click({ button: 'right' });
  await expect(window.getByRole('menuitem', { name: 'Delete project' })).toBeVisible();
  await window.keyboard.press('Control+Space');
  await expect(picker).toBeVisible();
  await expect(window.getByRole('menuitem', { name: 'Delete project' })).toBeHidden();
  await window.keyboard.press('Escape');
  await window.getByRole('button', { name: /^Export/ }).click({ button: 'right' });
  await window.getByRole('menuitem', { name: 'Delete project' }).click();
  const dialog = window.getByRole('dialog', { name: /Delete “Export”/ });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await openProject(window, 'Export');
  await view.getByRole('button', { name: 'More' }).click();
  await view.getByRole('menuitem', { name: 'Delete project' }).click();
  await dialog.getByRole('button', { name: 'Delete project' }).click();
  await expect(dialog).toBeHidden();
  await expect(view).toBeHidden();
  await expect(window.getByRole('group', { name: 'Export' })).toHaveCount(0);
  expect(await client.request('projects.list', {})).toEqual([]);
  expect(await client.request('sessions.list', {})).toMatchObject([
    { id: session!.id, projectId: null },
  ]);
});

test('offers Codex setup before opening the first session', async () => {
  test.skip(
    process.platform === 'win32',
    'sessionhub does not connect Codex on Windows yet (#289)',
  );
  const { client, home } = daemon;
  const repo = gitRepo(daemon, 'widgets');
  const command = join(home, 'codex');
  writeFileSync(
    command,
    [
      '#!/bin/sh',
      'set -e',
      'test -f "$HOME/.codex/hooks.json"',
      'test -f "$HOME/.codex/config.toml"',
      'test -f "$HOME/.agents/skills/sessionhub/SKILL.md"',
      'test -f "$HOME/.agents/skills/sessionhub-project/SKILL.md"',
      'touch "$HOME/ready"',
      'read -r line',
    ].join('\n') + '\n',
    { mode: 0o700 },
  );
  const config = await client.request('config.get', {});
  await client.request('config.set', {
    config: {
      ...config,
      pinned: [repo],
      agents: { codex: { command, resume: null } },
      defaultAgent: 'codex',
    },
  });
  app = await launchApp(daemon);
  const { window } = app;
  await window.getByRole('button', { name: /Open a repo/ }).click();
  await window.getByRole('option', { name: /widgets/ }).click();
  const setup = window.getByRole('dialog', { name: 'Connect Codex?' });
  await expect(setup).toBeVisible();
  expect(await client.request('sessions.list', {})).toHaveLength(0);
  expect(existsSync(join(home, '.codex/hooks.json'))).toBe(false);
  await setup.getByRole('button', { name: 'Connect and start' }).click();
  await expect.poll(() => existsSync(join(home, 'ready'))).toBe(true);
  expect(await client.request('sessions.list', {})).toMatchObject([{ agent: 'codex', cwd: repo }]);
});

test('accept a decision once and read the changed requirement from the guide session', async () => {
  const repo = gitRepo(daemon, 'operator');
  const project = await daemon.client.request('projects.create', { name: 'Cache operator' });
  const session = await startScriptSession(daemon, {
    cwd: repo,
    projectId: project.id,
    title: 'Guide',
  });
  const guide = await agentScript(daemon, session.id);
  try {
    const path = join(session.cwd, 'sketch.md');
    writeFileSync(path, '# Original cache sketch');
    await guide.call('share_project_file', { path });
    writeFileSync(path, 'Overwritten after sharing');
    await guide.call('publish_project', {
      request_id: 'initial',
      summary: 'Manage cache clusters',
      sections: [{ id: 'api', title: 'CacheCluster API', body: 'Default to Rolling' }],
      steps: [{ id: 'docs', title: 'Write the guide', session_id: session.id }],
      links: [{ step_id: 'docs', section_ids: ['api'], reason: 'Explain the default' }],
    });
    const read = async () => JSON.parse(await guide.call('read_project', {}));
    const { steps, design, unread_changes: initial } = await read();
    for (const change_id of initial) await guide.call('read_change', { change_id });
    await guide.call('propose_decision', {
      title: 'Require opt in',
      reason: 'Prevent surprise restarts',
      alternatives: 'Keep automatic updates',
      consequences: 'Teams must opt in',
      sections: [
        {
          section_id: design[0].id,
          base_revision: 1,
          title: 'CacheCluster API',
          body: 'Default to Manual',
        },
      ],
    });
    app = await launchApp(daemon);
    const view = await openProject(app.window, project.name);
    await view.getByRole('button', { name: /sketch.md · v1/ }).click();
    await expect(app.window.getByText('Original cache sketch')).toBeVisible();
    await app.window.getByRole('button', { name: 'Close file' }).click();
    await view.getByRole('button', { name: /Require opt in/ }).click();
    await view.getByRole('textbox', { name: 'Discussion comment' }).fill('Keep both modes');
    await view.getByRole('button', { name: 'Accept with comment' }).click();
    await expect(view.getByText('Keep both modes')).toBeVisible();
    const { unread_changes } = await read();
    expect(unread_changes).toHaveLength(1);
    const change = JSON.parse(await guide.call('read_change', { change_id: unread_changes[0] }));
    expect(change.sections[0].before.body).toBe('Default to Rolling');
    expect(change.sections[0].after.body).toBe('Default to Manual');
    const step = JSON.parse(await guide.call('read_step', { step_id: steps[0].id }));
    expect(step.sections[0].body).toBe('Default to Manual');
    expect(step.decisions[0].title).toBe('Require opt in');
  } finally {
    await guide.close();
    await daemon.client.request('projects.delete', { projectId: project.id });
  }
});
