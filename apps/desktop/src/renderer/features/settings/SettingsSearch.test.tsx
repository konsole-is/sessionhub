import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Feature } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { SettingsView } from './SettingsView.tsx';
import { openSettings, tabButton } from './settingsTestSetup.tsx';

const searchBox = () => screen.getByRole('searchbox', { name: 'Search settings' });

describe('The sidebar of Settings', () => {
  it('lists the groups of the open tab as links', async () => {
    await openSettings('notifications');
    const navigation = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(
      within(navigation)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Desktop notifications', 'Sound']);
    expect(tabButton('Notifications')).toHaveAttribute('aria-current', 'page');
  });

  it('marks Auto-fix Off while only CI results go to the session, also for a screen reader', async () => {
    await openSettings('general', { autoFix: false, ciResults: true });
    expect(tabButton('Auto-fix')).toHaveTextContent('Off');
    expect(tabButton('Auto-fix')).toHaveAccessibleDescription('Off');
  });

  it('marks Auto-fix On while review feedback goes to the session, also for a screen reader', async () => {
    await openSettings('general', { autoFix: true, ciResults: false });
    expect(tabButton('Auto-fix')).toHaveTextContent('On');
    expect(tabButton('Auto-fix')).toHaveAccessibleDescription('On');
  });
});

describe('The search of Settings', () => {
  it('shows the matching group with working controls, and counts the matches of each tab', async () => {
    const { user, saved } = await openSettings('general');
    await user.type(searchBox(), 'sound');
    expect(tabButton('Notifications')).toHaveAccessibleDescription('2 matches');
    expect(screen.getByRole('status')).toHaveTextContent('2 settings match.');
    expect(tabButton('General')).not.toHaveAccessibleDescription();
    expect(screen.getByRole('region', { name: 'Sound' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Desktop notifications' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Play a sound' }));
    expect(saved().reviews.notifications.sound).toBe(false);
  });

  it('finds a setting by its hint and shows only that setting of its group', async () => {
    const { user } = await openSettings('general');
    await user.type(searchBox(), 'focused window');
    expect(screen.getByRole('switch', { name: 'Not while I look at this session' })).toBeVisible();
    expect(
      screen.getByRole('switch', { name: 'Show desktop notifications', hidden: true }),
    ).not.toBeVisible();
    expect(screen.getByRole('group', { name: 'A notification', hidden: true })).not.toBeVisible();
  });

  it('shows the notification preview when its group matches by title', async () => {
    const { user } = await openSettings('general');
    await user.type(searchBox(), 'desktop notif');
    expect(screen.getByRole('group', { name: 'A notification' })).toBeVisible();
  });

  it('finds a group with an editor of its own by its words', async () => {
    const { user } = await openSettings('general');
    await user.type(searchBox(), 'gemini');
    expect(screen.getByRole('region', { name: 'Providers' })).toBeVisible();
    expect(
      screen.getByRole('switch', {
        name: 'Remind the agent to report its work at the end of a turn',
      }),
    ).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Instructions for each session' })).toBeVisible();
    expect(tabButton('Agents')).toHaveAccessibleDescription('3 matches');
  });

  it('finds a setting that shows only after the daemon named its feature', async () => {
    let name!: (features: Feature[]) => void;
    const features = new Promise<Feature[]>((resolve) => (name = resolve));
    const { user } = await openSettings('general', {}, features);
    await user.click(searchBox());
    await user.paste('autoreview');
    expect(screen.getByRole('status')).toHaveTextContent('No setting matches.');
    name(['autoreview']);
    expect(
      await screen.findByRole('textbox', { name: 'Your instructions for autoreview' }),
    ).toBeVisible();
    expect(tabButton('Reviews')).toHaveAccessibleDescription('1 match');
    expect(screen.getByRole('status')).toHaveTextContent('1 setting matches.');
  });

  it('finds a built-in theme by its name', async () => {
    const { user } = await openSettings('general');
    await user.type(searchBox(), 'phosphor');
    expect(screen.getByRole('button', { name: 'Apply Phosphor' })).toBeVisible();
    expect(tabButton('Themes')).toHaveAccessibleDescription('1 match');
  });

  it('shows a setting again when an edit of the search matches it', async () => {
    const { user } = await openSettings('general');
    await user.type(searchBox(), 'focused windox');
    expect(tabButton('Notifications')).not.toHaveAccessibleDescription();
    await user.keyboard('{Backspace}');
    expect(tabButton('Notifications')).toHaveAccessibleDescription('1 match');
    expect(screen.getByRole('switch', { name: 'Not while I look at this session' })).toBeVisible();
  });

  it('keeps a refused text of the open tab when a search starts', async () => {
    const { user, bridge } = await openSettings('terminal');
    bridge.saveConfig.mockResolvedValue({ saved: false, config: null, error: 'Too big.' });
    const size = screen.getByRole('spinbutton', { name: 'Font size' });
    await user.clear(size);
    await user.type(size, '40');
    await user.click(searchBox());
    await user.type(searchBox(), 'font size');
    expect(screen.getByRole('spinbutton', { name: 'Font size' })).toHaveValue(40);
    expect(screen.getByRole('alert')).toHaveTextContent('Too big.');
  });

  it('keeps the error of a configuration that could not be read during a search', async () => {
    installBridge({
      'config.get': () => {
        throw new Error('The configuration file is not valid JSON.');
      },
    });
    renderWithQueries(<SettingsView onClose={() => {}} />);
    const user = userEvent.setup();
    expect(await screen.findByText(/not valid JSON/)).toBeInTheDocument();
    await user.type(searchBox(), 'sound');
    expect(screen.getByText(/not valid JSON/)).toBeInTheDocument();
    expect(screen.queryByText('No setting matches.')).not.toBeInTheDocument();
  });

  it('says when no setting matches', async () => {
    const { user } = await openSettings('general');
    await user.type(searchBox(), 'zzz');
    expect(screen.getByRole('status')).toHaveTextContent('No setting matches.');
  });

  it('ends on Escape in the search box, without closing Settings', async () => {
    const { user } = await openSettings('terminal');
    await user.type(searchBox(), 'sound');
    await user.keyboard('{Escape}');
    expect(searchBox()).toHaveValue('');
    expect(screen.getByRole('heading', { level: 2, name: 'Terminal' })).toBeInTheDocument();
  });

  it('ends when a tab opens, and that tab shows', async () => {
    const { user } = await openSettings('general');
    await user.type(searchBox(), 'sound');
    await user.click(tabButton('Git'));
    expect(searchBox()).toHaveValue('');
    expect(screen.getByRole('heading', { level: 2, name: 'Git' })).toBeInTheDocument();
    expect(tabButton('Git')).toHaveAttribute('aria-current', 'page');
  });

  it('opens a tab from the name over its matches', async () => {
    const { user } = await openSettings('general');
    await user.type(searchBox(), 'sound');
    const panel = screen.getByRole('main');
    const names = within(panel).getAllByRole('button', { name: 'Notifications' });
    await user.click(names.find((button) => !button.closest('nav'))!);
    expect(screen.getByRole('heading', { level: 2, name: 'Notifications' })).toBeInTheDocument();
    expect(tabButton('Notifications')).toHaveFocus();
  });

  it('takes the focus on Ctrl F', async () => {
    const { user } = await openSettings('general');
    await user.keyboard('{Control>}f{/Control}');
    expect(searchBox()).toHaveFocus();
  });

  it('leaves Ctrl F to a modal dialog that is open over Settings', async () => {
    const { user } = await openSettings('general');
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(dialog);
    try {
      await user.keyboard('{Control>}f{/Control}');
      expect(searchBox()).not.toHaveFocus();
    } finally {
      dialog.remove();
    }
  });

  it('keeps command edits pending when focus moves to search', async () => {
    const { user, saved, bridge } = await openSettings('general');
    const editor = screen.getByRole('textbox', { name: 'Editor command' });
    await user.clear(editor);
    await user.type(editor, 'zed {{file}');
    await user.click(searchBox());
    expect(bridge.saveConfig).not.toHaveBeenCalled();
    expect(editor).toHaveValue('zed {file}');
    await user.click(screen.getByRole('button', { name: 'Save Editor command' }));
    expect(saved().editor).toBe('zed {file}');
  });
});
