import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { defaultConfig, type Config, type RepositoryRow } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { SettingsView } from './SettingsView.tsx';
import { findTab } from './settingsTestSetup.tsx';

const widgets = '/home/owner/Documents/widgets';
const notes = '/home/owner/Documents/notes';

const config = (repositories: Config['worktrees']['repositories'] = {}): Config => {
  const base = defaultConfig();
  return { ...base, worktrees: { ...base.worktrees, repositories } };
};

const rows: RepositoryRow[] = [
  { name: 'mobile', path: '/work/mobile', found: true, provider: 'bitbucket' },
  { name: 'analytics', path: '/work/analytics', found: true, provider: 'gitlab' },
  { name: 'api', path: '/work/api', found: true, provider: 'github' },
  { name: 'notes', path: notes, found: false },
  { name: 'widgets', path: widgets, found: true, provider: 'local' },
];

const setup = async (current = config(), repositories = rows) => {
  const bridge = installBridge({
    'config.get': () => current,
    'repositories.list': () => repositories,
  });
  renderWithQueries(<SettingsView onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(await findTab('Repositories'));
  const saved = () => bridge.saveConfig.mock.calls.at(-1)![0].worktrees;
  return { ...bridge, user, saved };
};

const row = (name: string) => screen.findByRole('group', { name });

const openRow = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  const group = await row(name);
  await user.click(within(group).getByRole('button', { expanded: false }));
  return group;
};

describe('RepositoriesSection', () => {
  it('collapses only the selected folder without changing saved settings', async () => {
    const { user, saveConfig } = await setup(config({ [notes]: { copyFiles: ['.env'] } }));
    const toggle = await screen.findByRole('button', { name: '/work', expanded: true });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('group', { name: 'api' })).toBeNull();
    expect(screen.getByRole('group', { name: 'widgets' })).toBeVisible();
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it('restores open repository controls when the keyboard reopens a folder', async () => {
    const { user } = await setup();
    await openRow(user, 'api');
    const toggle = screen.getByRole('button', { name: '/work' });
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('combobox', { name: 'New sessions in a worktree' })).toBeNull();
    expect(screen.getByText(widgets)).toBeVisible();
    await user.keyboard(' ');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(await row('api')).getByRole('combobox')).toBeVisible();
  });

  it('shows a save failure that arrives after the folder closes', async () => {
    const { user, saveConfig } = await setup();
    const save = Promise.withResolvers<never>();
    saveConfig.mockReturnValueOnce(save.promise);
    const api = await openRow(user, 'api');
    await user.type(within(api).getByRole('textbox', { name: 'More files to copy' }), '.env');
    const toggle = screen.getByRole('button', { name: '/work' });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    save.reject(new Error('Cannot write the configuration file.'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Save failed');
    await user.click(toggle);
    expect(within(api).getByRole('alert')).toHaveTextContent(
      'Cannot write the configuration file.',
    );
  });

  it('groups only immediate siblings and saves a same-named checkout by full path', async () => {
    const { user, saved } = await setup(config(), [
      { name: 'api', path: '/work/api', found: true },
      { name: 'api', path: '/work/client/api', found: true, parentLabel: '~/client' },
      { name: 'web', path: '/work/client/web', found: true, parentLabel: '~/client' },
      { name: 'mobile', path: '/work/mobile', found: true },
    ]);
    const work = within(await row('/work'));
    const client = within(await row('~/client'));
    expect(work.getByRole('group', { name: 'mobile' })).toBeVisible();
    expect(work.queryByRole('group', { name: 'web' })).toBeNull();
    expect(client.getByRole('group', { name: 'web' })).toBeVisible();
    expect(client.queryByRole('group', { name: 'mobile' })).toBeNull();
    const api = within(client.getByRole('group', { name: 'api' }));
    expect(api.queryByText('/work/client/api')).toBeNull();
    await user.click(api.getByRole('button', { expanded: false }));
    expect(api.getByText('/work/client/api')).toBeVisible();
    await user.selectOptions(api.getByRole('combobox'), 'Off');
    expect(saved().repositories).toEqual({
      '/work/client/api': { startSessionsInWorktree: false },
    });
  });

  it('shows the remaining path without a folder after removing a missing sibling', async () => {
    const { user } = await setup(config({ [notes]: { startSessionsInWorktree: false } }));
    const folder = await row('/home/owner/Documents');
    expect(within(folder).getByText('Repository not found')).toBeVisible();
    const widgetRow = await openRow(user, 'widgets');
    const missing = await openRow(user, 'notes');
    await user.click(within(missing).getByRole('button', { name: 'Remove the settings of notes' }));
    expect(screen.queryByRole('group', { name: '/home/owner/Documents' })).toBeNull();
    expect(within(widgetRow).getByRole('button', { expanded: true })).toBeVisible();
    await user.click(within(widgetRow).getByRole('button', { expanded: true }));
    expect(within(widgetRow).getByText(widgets)).toBeVisible();
  });

  it('groups Windows paths from older daemons by their whole parent path', async () => {
    const folder = 'C:\\work\\client';
    await setup(config(), [
      { name: 'api', path: folder + '\\api', found: true },
      { name: 'web', path: folder + '\\web', found: true },
      { name: 'tools', path: 'D:\\work\\client\\tools', found: true },
    ]);
    const client = within(await row(folder));
    expect(client.getByText('api')).toBeVisible();
    expect(client.getByText('web')).toBeVisible();
    expect(client.queryByText('tools')).toBeNull();
    expect(screen.getByText('D:\\work\\client\\tools')).toBeVisible();
  });

  it('keeps the separator in a drive root heading and its tooltip', async () => {
    await setup(config(), [
      { name: 'api', path: 'C:\\api', found: true },
      { name: 'web', path: 'C:\\web', found: true },
    ]);
    const heading = await screen.findByRole('heading', { name: 'C:\\' });
    expect(heading).toHaveAttribute('title', 'C:\\');
  });

  it('groups equivalent Windows folders without rewriting saved override paths', async () => {
    const path = 'c:/Work/notes';
    const { user, saved } = await setup(config({ [path]: { copyFiles: ['.env'] } }), [
      { name: 'widgets', path: 'C:\\work\\widgets', found: true },
      { name: 'notes', path, found: false },
    ]);
    const folder = within(await row('C:\\work'));
    expect(folder.getByText('notes')).toBeVisible();
    const notesRow = await openRow(user, 'notes');
    await user.selectOptions(within(notesRow).getByRole('combobox'), 'Off');
    expect(saved().repositories).toEqual({
      [path]: { copyFiles: ['.env'], startSessionsInWorktree: false },
    });
  });

  it('warns about unsupported providers without flagging GitHub or local repositories', async () => {
    await setup();
    for (const [name, provider] of [
      ['mobile', 'Bitbucket'],
      ['analytics', 'GitLab'],
    ] as const) {
      const group = within(await row(name));
      expect(group.getByRole('img', { name: provider })).toBeVisible();
      expect(group.getByText('Unsupported provider')).toBeVisible();
    }
    expect(within(await row('api')).getByRole('img', { name: 'GitHub' })).toBeVisible();
    expect(await screen.findAllByText('Unsupported provider')).toHaveLength(2);
  });

  it('starts collapsed and shows overrides while the controls are hidden', async () => {
    const { user } = await setup(config({ [widgets]: { copyFiles: ['.npmrc'] } }));
    const group = within(await row('widgets'));
    const toggle = group.getByRole('button', { expanded: false });
    expect(toggle).toHaveTextContent('Local only');
    expect(toggle).toHaveTextContent('+1 pattern');
    expect(group.queryByRole('combobox')).not.toBeInTheDocument();
    await user.click(toggle);
    await user.selectOptions(group.getByRole('combobox'), 'Off');
    await user.click(toggle);
    expect(toggle).toHaveTextContent('Worktrees off');
    expect(group.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('turning a row to Off writes an override', async () => {
    const { user, saved } = await setup();
    const choice = within(await openRow(user, 'widgets')).getByRole('combobox', {
      name: 'New sessions in a worktree',
    });
    expect(choice).toHaveDisplayValue('Default (on)');
    await user.selectOptions(choice, 'Off');
    expect(saved().repositories).toEqual({ [widgets]: { startSessionsInWorktree: false } });
  });

  it('choosing Default removes the override', async () => {
    const { user, saved } = await setup(
      config({
        [widgets]: { startSessionsInWorktree: false },
        [notes]: { startSessionsInWorktree: true, copyFiles: ['.npmrc'] },
      }),
    );
    await user.selectOptions(
      within(await openRow(user, 'widgets')).getByRole('combobox', {
        name: 'New sessions in a worktree',
      }),
      'Default (on)',
    );
    expect(saved().repositories).toEqual({
      [notes]: { startSessionsInWorktree: true, copyFiles: ['.npmrc'] },
    });
    await user.selectOptions(
      within(await openRow(user, 'notes')).getByRole('combobox', {
        name: 'New sessions in a worktree',
      }),
      'Default (on)',
    );
    expect(saved().repositories[notes]).toEqual({ copyFiles: ['.npmrc'] });
  });

  it('removing the settings of a repository removes its whole entry', async () => {
    const { user, saved } = await setup(
      config({ [notes]: { startSessionsInWorktree: false, copyFiles: ['.npmrc'] } }),
    );
    expect(await screen.findByText('Repository not found')).toBeVisible();
    const notesRow = await openRow(user, 'notes');
    expect(within(notesRow).getByText(/in the folders it searches/i)).toBeVisible();
    expect(
      within(await openRow(user, 'widgets')).queryByRole('button', { name: /Remove the settings/ }),
    ).not.toBeInTheDocument();
    await user.click(
      within(notesRow).getByRole('button', { name: 'Remove the settings of notes' }),
    );
    expect(saved().repositories).toEqual({});
  });

  it('the path template shows an example', async () => {
    await setup();
    expect(
      screen.getByRole('textbox', { name: 'Folder of a new session worktree' }),
    ).toHaveAccessibleDescription(/~\/Documents\/sessionhub-3f9a2c1d/);
  });

  it('the global switch and the global patterns save to the worktrees settings', async () => {
    const { user, saved } = await setup();
    await user.click(screen.getByRole('switch', { name: 'Start new sessions in a worktree' }));
    expect(saved().startSessionsInWorktree).toBe(false);
    const patterns = screen.getByRole('textbox', { name: 'Files to copy into a new worktree' });
    expect(patterns).toHaveValue('.env\n.env.*');
    await user.type(patterns, '{Enter}.npmrc');
    await user.tab();
    expect(saved().copyFiles).toEqual(['.env', '.env.*', '.npmrc']);
  });

  it('extra patterns of a repository are saved as copyFiles', async () => {
    const { user, saved } = await setup();
    const patterns = within(await openRow(user, 'widgets')).getByRole('textbox', {
      name: 'More files to copy',
    });
    await user.type(patterns, ' apps/*/.env.local {Enter}{Enter}.npmrc');
    await user.tab();
    expect(saved().repositories).toEqual({
      [widgets]: { copyFiles: ['apps/*/.env.local', '.npmrc'] },
    });
  });

  it('emptying the extra patterns of a repository removes them from its entry', async () => {
    const { user, saved } = await setup(config({ [widgets]: { copyFiles: ['.npmrc'] } }));
    const patterns = within(await openRow(user, 'widgets')).getByRole('textbox', {
      name: 'More files to copy',
    });
    await user.clear(patterns);
    await user.tab();
    expect(saved().repositories).toEqual({});
  });

  it('a pattern that holds a comma survives an edit unchanged', async () => {
    const { user, saved } = await setup(config({ [widgets]: { copyFiles: ['.env[,.]*'] } }));
    const patterns = within(await openRow(user, 'widgets')).getByRole('textbox', {
      name: 'More files to copy',
    });
    expect(patterns).toHaveValue('.env[,.]*');
    await user.type(patterns, '{Enter}.npmrc');
    await user.tab();
    expect(saved().repositories).toEqual({ [widgets]: { copyFiles: ['.env[,.]*', '.npmrc'] } });
  });

  it('an entry with only an empty pattern list is removed when Default is chosen', async () => {
    const { user, saved } = await setup(
      config({ [widgets]: { startSessionsInWorktree: false, copyFiles: [] } }),
    );
    await user.selectOptions(
      within(await openRow(user, 'widgets')).getByRole('combobox', {
        name: 'New sessions in a worktree',
      }),
      'Default (on)',
    );
    expect(saved().repositories).toEqual({});
  });

  it('shows why the settings of a repository could not be removed', async () => {
    const current = config({ [notes]: { startSessionsInWorktree: false } });
    const { user, saveConfig } = await setup(current);
    saveConfig.mockImplementation(async () => ({
      saved: false,
      config: current,
      error: 'The configuration file could not be written.',
    }));
    const notesRow = await openRow(user, 'notes');
    await user.click(
      within(notesRow).getByRole('button', { name: 'Remove the settings of notes' }),
    );
    expect(await within(notesRow).findByRole('alert')).toHaveTextContent(
      'The configuration file could not be written.',
    );
  });
});
