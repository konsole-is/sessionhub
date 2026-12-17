import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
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

  it('marks whether auto-fix is on', async () => {
    await openSettings('general', { autoFix: false, ciResults: true });
    expect(tabButton('Auto-fix')).toHaveTextContent('On');
  });
});

describe('The search of Settings', () => {
  it('shows the matching group with working controls, and counts the matches of each tab', async () => {
    const { user, saved } = await openSettings('general');
    await user.type(searchBox(), 'sound');
    expect(tabButton('Notifications')).toHaveAccessibleDescription('2 matches');
    expect(tabButton('General')).toHaveAccessibleDescription('0 matches');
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

  it('finds a group with an editor of its own by its words', async () => {
    const { user } = await openSettings('general');
    await user.type(searchBox(), 'codex');
    expect(screen.getByRole('region', { name: 'Providers' })).toBeVisible();
    expect(tabButton('Agents')).toHaveAccessibleDescription('1 match');
  });

  it('says when no setting matches', async () => {
    const { user } = await openSettings('general');
    await user.type(searchBox(), 'zzz');
    expect(screen.getByText('No setting matches.')).toBeInTheDocument();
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
  });

  it('takes the focus on Ctrl F', async () => {
    const { user } = await openSettings('general');
    await user.keyboard('{Control>}f{/Control}');
    expect(searchBox()).toHaveFocus();
  });

  it('saves a text that was typed before the search started', async () => {
    const { user, saved } = await openSettings('general');
    const editor = screen.getByRole('textbox', { name: 'Editor command' });
    await user.clear(editor);
    await user.type(editor, 'zed {{file}');
    await user.click(searchBox());
    expect(saved().editor).toBe('zed {file}');
  });
});
