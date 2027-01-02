import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  agentScript,
  gitRepo,
  saveLogOnFailure,
  startScriptSession,
  startTestDaemon,
  waitForScriptAgent,
  type TestDaemon,
} from '../../../test/e2e/harness.ts';
import { shellQuote } from '@sessionhub/protocol/node';
import { slashed } from '../../../test/platform.ts';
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

  await window.getByRole('button', { name: 'More', exact: true }).click();
  await window.getByRole('menuitem', { name: 'New project from this session' }).click();
  const dialog = window.getByRole('dialog', { name: 'New project from Export' });
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toBeHidden();
  // The Phases side beside the terminal shows where the session is in the new project.
  const track = window.getByRole('group', { name: 'Steps of the project' });
  await expect(track.getByRole('button')).toHaveCount(2);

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

test('renames a project from its page and from the sidebar', async () => {
  await daemon.client.request('projects.create', { name: 'Export' });
  app = await launchApp(daemon);
  const { window } = app;
  const sessions = window.getByRole('navigation', { name: 'Sessions' });
  const dialog = window.getByRole('dialog', { name: 'Rename project' });

  const view = await openProject(window, 'Export');
  await view.getByRole('button', { name: 'More', exact: true }).click();
  await view.getByRole('menuitem', { name: 'Rename project' }).click();
  await window.keyboard.type('Backup');
  await window.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(window.getByRole('heading', { name: 'Backup', level: 1 })).toBeVisible();

  await sessions.getByRole('button', { name: /^Backup/ }).click({ button: 'right' });
  await window.getByRole('menuitem', { name: 'Rename project' }).click();
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Restore');
  await dialog.getByRole('button', { name: 'Rename' }).click();
  await expect(dialog).toBeHidden();
  await expect(sessions.getByRole('group', { name: 'Restore' })).toBeVisible();
  await expect(window.getByRole('heading', { name: 'Restore', level: 1 })).toBeVisible();
  expect(await daemon.client.request('projects.list', {})).toMatchObject([{ name: 'Restore' }]);
});

test('launches into a project and deletes the project without losing its session', async () => {
  const { client } = daemon;
  const repo = gitRepo(daemon, 'widgets');
  const config = await client.request('config.get', {});
  await client.request('config.set', { config: { ...config, pinned: [repo] } });
  const project = await client.request('projects.create', { name: 'Export' });
  app = await launchApp(daemon);
  const { window } = app;
  const sessions = window.getByRole('navigation', { name: 'Sessions' });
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
  await sessions.getByRole('button', { name: /^Export/ }).click({ button: 'right' });
  await expect(window.getByRole('menuitem', { name: 'Delete project' })).toBeVisible();
  await window.keyboard.press('Control+Space');
  await expect(picker).toBeVisible();
  await expect(window.getByRole('menuitem', { name: 'Delete project' })).toBeHidden();
  await window.keyboard.press('Escape');
  await sessions.getByRole('button', { name: /^Export/ }).click({ button: 'right' });
  await window.getByRole('menuitem', { name: 'Delete project' }).click();
  const dialog = window.getByRole('dialog', { name: /Delete “Export”/ });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await openProject(window, 'Export');
  await view.getByRole('button', { name: 'More', exact: true }).click();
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
  const { client, home } = daemon;
  const repo = gitRepo(daemon, 'widgets');
  const command = slashed(join(home, 'codex'));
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
    cwd: gitRepo(daemon, 'operator-guide'),
    projectId: project.id,
    title: 'Guide',
  });
  const author = await startScriptSession(daemon, {
    cwd: repo,
    projectId: project.id,
    title: 'Define the API',
  });
  const planner = await agentScript(daemon, author.id);
  const guide = await agentScript(daemon, session.id);
  try {
    const path = join(author.cwd, 'sketch.md');
    writeFileSync(path, '# Original cache sketch');
    await planner.call('share_project_file', { path });
    writeFileSync(path, 'Overwritten after sharing');
    await planner.call('publish_project', {
      request_id: 'initial',
      summary:
        'Let teams run a cache in their Kubernetes namespace by declaring one CacheCluster resource.',
      phases: [{ id: 'build', title: 'Build the operator', step_ids: ['docs'] }],
      sections: [{ id: 'api', title: 'CacheCluster API', body: 'Default to Rolling' }],
      steps: [{ id: 'docs', title: 'Write the guide', session_id: session.id }],
      links: [{ step_id: 'docs', section_ids: ['api'], reason: 'Explain the default' }],
    });
    const read = async () => JSON.parse(await guide.call('read_project', {}));
    const { steps, design, shared_files, unread_changes: initial } = await read();
    expect(shared_files[0].session_id).toBe(author.id);
    let directory = '';
    await expect
      .poll(async () => {
        const location = await read();
        directory = location.directory ?? '';
        return directory;
      })
      .toBeTruthy();
    const index = join(directory, 'index.json');
    const file = JSON.parse(readFileSync(index, 'utf8')).files[0];
    expect(file.id).toBe(shared_files[0].id);
    await expect.poll(() => existsSync(join(directory, file.path))).toBe(true);
    expect(readFileSync(join(directory, file.path), 'utf8')).toBe('# Original cache sketch');
    for (const change_id of initial) await guide.call('read_change', { change_id });
    await planner.call('propose_decision', {
      title: 'Make rolling updates opt-in',
      reason:
        'An image change restarted a production cache during peak traffic. Require teams to opt in to rolling updates.',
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
    const pending = (await read()).decisions[0];
    await guide.call('comment_on_decision', {
      decision_id: pending.id,
      revision: pending.revision,
      text: 'Do existing caches keep their saved policy?',
    });
    app = await launchApp(daemon);
    const view = await openProject(app.window, project.name);
    await view.getByRole('tab', { name: /Artifacts/ }).click();
    await view.getByRole('button', { name: /sketch.md · v1/ }).click();
    await expect(app.window.getByText('Original cache sketch')).toBeVisible();
    await app.window.keyboard.press('Shift+Backspace');
    await expect(app.window.getByRole('main', { name: 'File reader' })).toBeHidden();
    const shared = view.getByRole('button', { name: /sketch.md · v1/ });
    await expect(shared).toBeFocused();
    await shared.click();
    await expect(app.window.getByText('Original cache sketch')).toBeVisible();
    await app.window.getByRole('button', { name: 'Close file' }).click();
    await view.getByRole('button', { name: /Make rolling updates opt-in/ }).click();
    await expect(view.getByText('Do existing caches keep their saved policy?')).toBeVisible();
    await view.getByRole('textbox', { name: 'Discussion comment' }).fill('Keep both modes');
    await view.getByRole('button', { name: 'Accept with comment' }).click();
    await expect(view.getByText('Keep both modes')).toBeVisible();
    await view.getByRole('tab', { name: 'Design' }).click();
    await expect(view.getByText('Default to Manual').first()).toBeVisible();
    const sections = view.getByRole('navigation', { name: 'Design sections' });
    await expect(sections.getByRole('button', { name: /CacheCluster API/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await app.window.keyboard.press('Shift+Backspace');
    const decisions = view.getByRole('navigation', { name: 'Decisions' });
    await expect(
      decisions.getByRole('button', { name: /Make rolling updates opt-in/ }),
    ).toHaveAttribute('aria-current', 'true');
    await expect(view.getByText('Keep both modes')).toBeVisible();
    const { unread_changes } = await read();
    expect(unread_changes).toHaveLength(1);
    const change = JSON.parse(await guide.call('read_change', { change_id: unread_changes[0] }));
    expect(change.sections[0].before.body).toBe('Default to Rolling');
    expect(change.sections[0].after.body).toBe('Default to Manual');
    const step = JSON.parse(await guide.call('read_step', { step_id: steps[0].id }));
    expect(step.sections[0].body).toBe('Default to Manual');
    expect(step.decisions[0].title).toBe('Make rolling updates opt-in');
  } finally {
    await planner.close();
    await guide.close();
    await daemon.client.request('projects.delete', { projectId: project.id });
  }
});

test('command edits wait for Save and only apply after confirmation in Sessionhub', async () => {
  app = await launchApp(daemon);
  const { window } = app;
  const readCommand = async () =>
    (await daemon.client.request('config.get', {})).agents.script!.command;
  const original = await readCommand();
  const changed = original + ' --no-alt-screen <test> & "quotes"';
  await window.getByRole('button', { name: 'Settings', exact: true }).click();
  await window
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('button', { name: 'Agents' })
    .click();
  await window.getByRole('button', { name: 'script', exact: true }).click();
  const field = window.getByRole('textbox', { name: 'Start command' });
  for (const action of ['Cancel', 'Escape', 'Save']) {
    await field.fill(changed);
    await field.press('Tab');
    const opened = window.context().waitForEvent('page');
    await window.getByRole('button', { name: 'Save Start command' }).click();
    const confirm = await opened;
    await expect(confirm.getByRole('heading', { name: 'Save a changed command?' })).toBeVisible();
    await expect(confirm.getByText(original, { exact: true })).toBeVisible();
    await expect(confirm.getByText(changed, { exact: true })).toBeVisible();
    expect(await readCommand()).toBe(original);
    const closed = confirm.waitForEvent('close');
    if (action === 'Escape') {
      await confirm.keyboard.down('Escape');
      // The dialog can close on Escape keyup before Playwright acknowledges it.
      try {
        await confirm.keyboard.up('Escape');
      } catch (error) {
        const targetClosed = 'Target page, context or browser has been closed';
        if (!(error instanceof Error) || !error.message.includes(targetClosed)) throw error;
      }
    } else {
      const cancel = confirm.getByRole('button', { name: 'Cancel' });
      await expect(cancel).toBeFocused();
      await confirm.keyboard.press('ArrowRight');
      await expect(confirm.getByRole('button', { name: 'Save' })).toBeFocused();
      if (action === 'Cancel') {
        await confirm.keyboard.press('ArrowLeft');
        await expect(cancel).toBeFocused();
      }
      // Enter closes the window on keydown, before Playwright can send keyup.
      await confirm.keyboard.down('Enter');
    }
    await closed;
    if (action !== 'Save') await expect(field).toHaveValue(original);
  }
  await expect.poll(readCommand).toBe(changed);
});

test('selected terminal text stays visible above the highlight', async () => {
  await startScriptSession(daemon, { cwd: gitRepo(daemon, 'terminal') });
  app = await launchApp(daemon);
  await terminalRow(app.window, 'fake agent ready').dblclick(onFirstWord);
  await expectReadableSelection(app.window);
});

test('a short Claude conversation stays just above the fixed prompt', async () => {
  test.skip(process.platform === 'win32', 'The fake Claude program uses a Unix executable script.');
  const script = join(daemon.home, 'claude');
  writeFileSync(
    script,
    String.raw`#!/usr/bin/env node
    const fs = require('node:fs');
    process.stdin.setRawMode(true);
    process.stdin.on('data', data => fs.appendFileSync(process.argv[1] + '.input', data));
    process.stdout.write('\x1b[?1049h\x1b[?1000h\x1b[?1006h');
    function draw() {
      process.stdout.write('\x1b[2J\x1b[Hfake agent ready\x1b[999;1H\x1b[3A────\r\n❯\u00a0draft\r\n────');
    }
    process.stdout.on('resize', draw);
    draw();
  `,
    { mode: 0o755 },
  );
  const config = await daemon.client.request('config.get', {});
  const command = shellQuote(script);
  await daemon.client.request('config.set', {
    config: { ...config, agents: { script: { command, resume: null } } },
  });
  await startScriptSession(daemon, { cwd: gitRepo(daemon, 'claude-layout') });
  app = await launchApp(daemon);
  const terminal = app.window.getByRole('region', { name: 'Agent terminal' });
  const welcome = terminal.getByText('fake agent ready', { exact: true });
  const prompt = terminal.getByText(/draft/);
  const display = terminal.locator('.xterm');
  await expect(prompt).toBeVisible();
  const position = async () => {
    const top = await welcome.boundingBox();
    const input = await prompt.boundingBox();
    const pane = await display.boundingBox();
    if (!top || !input || !pane) return null;
    return {
      top: top.y,
      input: input.y,
      promptCenter: [input.x + input.width / 2, input.y + input.height / 2] as const,
      distance: Math.round((input.y - top.y) / top.height),
      below: Math.round((pane.y + pane.height - input.y - input.height) / input.height),
    };
  };
  const layout = { distance: 3, below: 2 };
  let before!: NonNullable<Awaited<ReturnType<typeof position>>>;
  await expect
    .poll(async () => {
      const current = await position();
      if (current) before = current;
      return current;
    })
    .toMatchObject(layout);
  await app.window.mouse.move(...before.promptCenter);
  const after = await position();
  expect(after).toMatchObject(layout);
  expect(after?.top).toBeCloseTo(before.top, 0);
  expect(after?.input).toBeCloseTo(before.input, 0);
  const pane = (await display.boundingBox())!;
  await app.window.mouse.dblclick(pane.x + 12, pane.y + 12);
  await app.window.mouse.click(pane.x + pane.width - 3, pane.y + 12);
  await terminalRow(app.window, 'draft').click(onFirstWord);
  const input = () =>
    existsSync(script + '.input') ? readFileSync(script + '.input', 'utf8') : '';
  const promptRow = (await display.locator('.xterm-rows > div').count()) - 2;
  await expect.poll(input).toContain(`;${promptRow}M`);
  expect(input()).not.toContain(';1M');
  await terminalRow(app.window, 'fake agent ready').dblclick({
    ...onFirstWord,
    modifiers: [process.platform === 'darwin' ? 'Alt' : 'Shift'],
  });
  await app.window.mouse.move(...before.promptCenter);
  const selected = display.locator('.xterm-rows .xterm-decoration-top').first();
  await expect(selected).toBeVisible();
  await expect(selected).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  expect((await selected.boundingBox())!.y).toBeCloseTo(before.top, 0);
  await expect(display.locator('.xterm-selection > div:visible')).toHaveCount(0);
  await expectReadableSelection(app.window, selected);
});

test('a full-screen terminal still receives the wheel and allows local selection after trimming', async () => {
  test.skip(process.platform === 'win32', 'ConPTY translates mouse events into console input.');
  const script = join(daemon.home, 'mouse.cjs');
  writeFileSync(
    script,
    String.raw`
    process.stdin.setRawMode(true);
    process.stdout.write('\x1b[?1049h\x1b[?1003h\x1b[?1006h');
    process.stdout.write('\x1b[4;1H› prompt');
    process.stdout.write('\x1b[1;1Hworking'.repeat(165_000));
    process.stdout.write('\x1b[Hfake agent ready');
    process.stdin.on('data', data => {
      if (data.toString().includes('\x1b[<64;')) process.stdout.write('\r\nwheel received');
    });
  `,
  );
  const config = await daemon.client.request('config.get', {});
  const command = [process.execPath, script].map(shellQuote).join(' ');
  await daemon.client.request('config.set', {
    config: { ...config, agents: { script: { command, resume: null } } },
  });
  await startScriptSession(daemon, { cwd: gitRepo(daemon, 'full-screen') });
  app = await launchApp(daemon);
  const { window } = app;
  const terminal = window.getByRole('region', { name: 'Agent terminal' });
  const ready = terminalRow(window, 'fake agent ready');
  await expect(terminal.getByText('› prompt', { exact: true })).toBeVisible();
  await ready.hover(onFirstWord);
  await window.mouse.wheel(0, -120);
  await expect(terminal.getByText('wheel received')).toBeVisible();
  await ready.dblclick({
    ...onFirstWord,
    modifiers: [process.platform === 'darwin' ? 'Alt' : 'Shift'],
  });
  await expectReadableSelection(window);
});

/**
 * The row of the agent terminal that shows `text`, as a target for the mouse. xterm keeps a
 * row but replaces the spans in it on every draw, so a span can be gone before a click lands.
 */
function terminalRow(window: Page, text: string) {
  return window
    .getByRole('region', { name: 'Agent terminal' })
    .locator('.xterm-rows > div', { hasText: text });
}

/**
 * A row is as wide as the terminal, so its center can be blank. The mouse events go to the
 * screen around the rows, and without `force` Playwright waits for the row to get them.
 */
const onFirstWord = { position: { x: 12, y: 7 }, force: true };

async function expectReadableSelection(window: Page, cells?: Locator) {
  const terminal = window.getByRole('region', { name: 'Agent terminal' });
  const highlight = cells ?? terminal.locator('.xterm-selection > div:visible').first();
  await expect(highlight).toBeVisible();
  const clip = (await highlight.boundingBox())!;
  const selected = await window.screenshot({ clip });
  const withoutText = await window.screenshot({
    clip,
    style: '.xterm-rows span { color: transparent !important; }',
  });
  expect(selected.equals(withoutText)).toBe(false);
}

test('Shift+Backspace retraces a project step and the original session tab', async () => {
  const repo = gitRepo(daemon, 'widgets');
  const project = await daemon.client.request('projects.create', { name: 'Export' });
  const holder = await startScriptSession(daemon, {
    cwd: repo,
    projectId: project.id,
    title: 'Parser',
  });
  await daemon.client.request('projects.changePlan', {
    projectId: project.id,
    changes: [{ kind: 'add', title: 'Read input', after: null, sessionId: holder.id }],
  });
  const original = await startScriptSession(daemon, { cwd: repo, title: 'Original' });
  app = await launchApp(daemon);
  const { window } = app;
  await window.locator(`[data-session-id="${original.id}"]`).click();
  const overview = window.getByRole('tab', { name: 'Overview' });
  await overview.click();
  const view = await openProject(window, 'Export');
  const link = view.getByRole('region', { name: 'Plan' }).getByRole('button', { name: 'Parser' });
  await link.click();
  await expect(window.getByRole('heading', { name: 'Parser' })).toBeVisible();
  await window.keyboard.press('Shift+Backspace');
  await expect(link).toBeFocused();
  await window.keyboard.press('Shift+Backspace');
  await expect(window.getByRole('heading', { name: 'Original' })).toBeVisible();
  await expect(overview).toHaveAttribute('aria-selected', 'true');
});

test('keeps a plan step readable when it waits for several other steps', async () => {
  const { client } = daemon;
  const { id: projectId } = await client.request('projects.create', { name: 'Export' });
  const title = 'Verify the export in every supported format';
  const prerequisites = [
    'Write customer records as comma-separated values for the reporting dashboard',
    'Create a spreadsheet of customer records',
    'Export customer records in plain text',
  ];
  await client.request('projects.changePlan', {
    projectId,
    changes: [...prerequisites, title].map((title) => ({
      kind: 'add' as const,
      title,
      after: null,
      sessionId: null,
    })),
  });
  const [review, ...formats] = (await client.request('projects.get', { projectId })).steps;
  await client.request('projects.changePlan', {
    projectId,
    changes: formats.map((step) => ({
      kind: 'wait' as const,
      stepId: review!.id,
      on: step.id,
      reason: 'The format must be available.',
    })),
  });

  app = await launchApp(daemon);
  const { window } = app;
  const plan = (await openProject(window, 'Export')).getByRole('region', { name: 'Plan' });
  const row = plan.locator(`[data-step-id="${review!.id}"]`);
  const heading = row.getByText(title);
  const actions = row.getByRole('button', { name: /^Remove the wait/ });
  await expect(actions).toHaveCount(3);
  const expectReadable = async () => {
    await expect(heading).toBeVisible();
    const lines = await heading.evaluate((element) =>
      Math.round(element.clientHeight / parseFloat(getComputedStyle(element).lineHeight)),
    );
    expect(lines).toBeLessThanOrEqual(2);
    expect(await row.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  };
  const expectControls = async () => {
    await expectReadable();
    expect(
      await actions.evaluateAll((buttons) =>
        buttons.every((button) => button.checkVisibility({ opacityProperty: true })),
      ),
    ).toBe(true);
  };
  for (const width of [1600, 720]) {
    await window.setViewportSize({ width, height: 900 });
    await window.mouse.move(0, 0);
    await window.getByRole('tab', { name: 'Overview' }).focus();
    await expectReadable();
    await row.hover();
    await expectControls();
    await window.mouse.move(0, 0);
    await actions.last().focus();
    await expect(actions.last()).toBeFocused();
    await expectControls();
  }
});

test('starts a session on a step from the plan and stays on the project page', async () => {
  const { client } = daemon;
  const repo = gitRepo(daemon, 'widgets');
  const project = await client.request('projects.create', { name: 'Export' });
  // The project gets the repository from its first session.
  await startScriptSession(daemon, { cwd: repo, projectId: project.id, title: 'Planner' });
  await client.request('projects.changePlan', {
    projectId: project.id,
    changes: ['Docs', 'Parser'].map((title) => ({
      kind: 'add' as const,
      title,
      after: null,
      sessionId: null,
    })),
  });
  const read = async () => (await client.request('projects.get', { projectId: project.id })).steps;
  const [parser, docs] = await read();
  await client.request('projects.changePlan', {
    projectId: project.id,
    changes: [{ kind: 'wait', stepId: docs!.id, on: parser!.id, reason: 'Names the formats' }],
  });
  app = await launchApp(daemon);
  const { window } = app;

  const plan = (await openProject(window, 'Export')).getByRole('region', { name: 'Plan' });
  await expect(plan).toContainText('After Parser: Names the formats');
  await expect(plan.getByRole('button', { name: 'Start work on "Docs"' })).toHaveCount(0);
  await plan.getByRole('button', { name: 'Start next: Parser' }).click();

  // The row of Docs also names Parser, so look for the session only in the row of the step.
  const row = plan.locator(`[data-step-id="${parser!.id}"]`);
  await expect(row.getByRole('button', { name: 'Parser', exact: true })).toBeVisible();
  const [taken, waiting] = await read();
  const sessions = await client.request('sessions.list', {});
  expect(sessions.find((session) => session.id === taken!.sessionId)?.title).toBe('Parser');
  expect(waiting!.sessionId).toBeNull();
  await expect(plan).toContainText('Nothing is ready to start');
});

test('starts autopilot in the chosen repository and pauses it from the plan', async () => {
  const { client } = daemon;
  const { id: projectId } = await client.request('projects.create', { name: 'Export' });
  const docs = gitRepo(daemon, 'guide');
  await startScriptSession(daemon, { cwd: docs, projectId, title: 'Writer' });
  await startScriptSession(daemon, {
    cwd: gitRepo(daemon, 'widgets'),
    projectId,
    title: 'Planner',
  });
  await client.request('projects.changePlan', {
    projectId,
    changes: [{ kind: 'add', title: 'Docs', after: null, sessionId: null }],
  });
  const read = () => client.request('projects.get', { projectId });
  app = await launchApp(daemon);
  const view = (await openProject(app.window, 'Export')).getByRole('region', { name: 'Plan' });
  const button = (name: string) => view.getByRole('button', { name, exact: true });
  await button('Autopilot settings').click();
  await view.getByRole('spinbutton', { name: 'Active session limit' }).fill('3');
  await view.getByRole('checkbox', { name: 'Use default' }).uncheck();
  await view.getByRole('textbox', { name: 'Project prompt' }).fill('Follow the style guide.');
  await button('Save changes').click();
  await expect
    .poll(async () => (await read()).autopilot)
    .toMatchObject({
      enabled: false,
      limit: 3,
      prompt: 'Follow the style guide.',
    });
  await button('Start autopilot').click();
  await button('Dependencies for "Docs"').click();
  await expect(button('Confirm dependencies')).toBeDisabled();
  await view.getByRole('combobox', { name: 'Repository' }).selectOption(docs);
  await button('Confirm dependencies').click();
  await expect(button('Docs')).toBeVisible();
  const sessionId = (await read()).steps[0]!.sessionId!;
  await waitForScriptAgent(daemon, sessionId);
  await expect
    .poll(async () => {
      const sessions = await client.request('sessions.list', {});
      return sessions.find(({ id }) => id === sessionId)?.repository;
    })
    .toMatchObject({ path: docs, worktree: expect.any(String) });
  await button('Pause autopilot').click();
  await expect(button('Start autopilot')).toBeVisible();
  const project = await read();
  expect(project.autopilot?.enabled).toBe(false);
  expect(project.steps[0]).toMatchObject({ repository: docs, sessionId });
  await button('Docs').click();
  await expect(view).toBeHidden();
  await openProject(app.window, 'Export');
  await expect(button('Start autopilot')).toBeVisible();
  await button('Autopilot settings').click();
  await expect(view.getByRole('spinbutton', { name: 'Active session limit' })).toHaveValue('3');
  await expect(view.getByRole('textbox', { name: 'Project prompt' })).toHaveValue(
    'Follow the style guide.',
  );
});
