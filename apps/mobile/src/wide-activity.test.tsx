import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BackHandler, Platform } from 'react-native';
import { afterEach, expect, test, vi } from 'vitest';
import { SessionWorkspace } from './preview';

afterEach(cleanup);

function setup(width: number, page: 'Chat' | 'Changes' | 'Overview' | 'Decisions') {
  const user = userEvent.setup();
  const project = page === 'Overview' || page === 'Decisions';
  render(
    <SessionWorkspace
      width={width}
      hingeWidth={width === 744 ? 24 : 0}
      activityTab
      phoneDrawers
      projectNavigation
      initialTab={project ? 'Projects' : 'Home'}
      initialProject={project ? 'SessionHub' : undefined}
      initialProjectPage={project ? page : undefined}
      initialView={project ? undefined : page}
    />,
  );
  return {
    user,
    tab: (name: string) => user.click(screen.getByRole('tab', { name })),
    press: (name: string) => user.click(screen.getByRole('button', { name })),
  };
}

test('tablet Activity isolates the sidebar and restores its previous inert state', async () => {
  const { user, tab, press } = setup(1024, 'Chat');
  const sidebar = screen.getByLabelText('Search sessions and projects');
  const trigger = screen.getByRole('tab', { name: 'Activity' });
  await tab('Activity');
  const branch = sidebar.closest('[inert]');
  expect(branch).not.toBeNull();
  expect(screen.getByLabelText('Close activity panel').closest('[inert]')).toBeNull();
  await user.keyboard('{Escape}');
  expect(sidebar.closest('[inert]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  branch!.setAttribute('inert', '');
  await tab('Activity');
  await press('Pin activity panel');
  expect(sidebar.closest('[inert]')).toBe(branch);
});

test('the session menu keeps keyboard focus on its items until dismissal', async () => {
  const { user, press } = setup(1024, 'Chat');
  const button = (name: string) => screen.getByRole('button', { name });
  const trigger = button('More session views');
  const input = screen.getByLabelText('Reply to agent');
  await press('More session views');
  expect(document.activeElement).toBe(button('Git'));
  expect(input.closest('[inert]')).not.toBeNull();
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(button('Terminal'));
  await user.tab();
  expect(document.activeElement).toBe(button('Git'));
  await user.tab();
  expect(document.activeElement).toBe(button('Changes'));
  await user.keyboard('{Escape}');
  expect(document.activeElement).toBe(trigger);
  expect(input.closest('[inert]')).toBeNull();
});

test('dismissing the panel menu restores the trigger without unlocking the modal drawer', async () => {
  const { user, tab, press } = setup(680, 'Chat');
  const input = screen.getByLabelText('Reply to agent');
  await tab('Activity');
  const trigger = screen.getByLabelText('More panel views');
  await press('More panel views');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Repositories' }));
  await user.keyboard('{Escape}');
  expect(document.activeElement).toBe(trigger);
  expect(trigger.closest('[inert]')).toBeNull();
  expect(input.closest('[inert]')).not.toBeNull();
  await press('Close activity panel');
  expect(input.closest('[inert]')).toBeNull();
});

test('Android Back dismisses More before closing pinned Activity at 680 px', async () => {
  const original = Platform.OS;
  const listener = vi.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove: vi.fn() });
  try {
    Object.assign(Platform, { OS: 'android' });
    const { tab, press } = setup(680, 'Chat');
    const back = () =>
      act(() => {
        const handle = listener.mock.lastCall![1];
        expect(handle({ type: 'hardwareBackPress', timeStamp: 1 })).toBe(true);
      });
    await tab('Activity');
    await press('Pin activity panel');
    await press('More panel views');
    expect(screen.getByLabelText('Dismiss menu')).toBeDefined();
    back();
    expect(screen.queryByLabelText('Dismiss menu')).toBeNull();
    expect(screen.getByLabelText('Unpin activity panel')).toBeDefined();
    back();
    expect(screen.queryByLabelText('Close activity panel')).toBeNull();
    expect(screen.getByLabelText('Reply to agent')).toBeDefined();
  } finally {
    Object.assign(Platform, { OS: original });
    listener.mockRestore();
  }
});

test('tablet Activity opens over the draft, pins the selected tool and unpins back to a drawer', async () => {
  const { user, tab, press } = setup(1024, 'Chat');
  const input = screen.getByLabelText('Reply to agent');
  await user.type(input, 'Review');
  await tab('Activity');
  expect(screen.getByRole('tab', { name: 'Feed', selected: true })).toBeDefined();
  expect(screen.queryByRole('tab', { name: 'Chat' })).toBeNull();
  await tab('Artifacts');
  await press('Files');
  await press('Pin activity panel');
  expect(screen.queryByLabelText('Dismiss activity')).toBeNull();
  expect(screen.getByRole('tab', { name: 'Chat', selected: true })).toBeDefined();
  await user.type(input, ' this');
  await press('Unpin activity panel');
  expect(screen.getByRole('button', { name: 'Files', pressed: true })).toBeDefined();
  await press('Dismiss activity');
  expect(screen.getByDisplayValue('Review this')).toBe(input);
  await tab('Activity');
  await press('Pin activity panel');
  await press('Close activity panel');
  await tab('Activity');
  expect(screen.getByLabelText('Pin activity panel')).toBeDefined();
  await user.keyboard('{Escape}');
  expect(screen.getByRole('tab', { name: 'Chat' })).toBeDefined();
});

test('Duo opens Activity as a popover, pins it beside chat and restores the filtered list', async () => {
  const { user, tab, press } = setup(744, 'Chat');
  await user.type(screen.getByLabelText('Search sessions and projects'), 'icon');
  const input = screen.getByLabelText('Reply to agent');
  await tab('Activity');
  expect(screen.queryByRole('textbox', { name: 'Search sessions and projects' })).toBeNull();
  expect(screen.getByLabelText('Dismiss activity')).toBeDefined();
  await press('Pin activity panel');
  expect(screen.queryByLabelText('Dismiss activity')).toBeNull();
  await user.type(input, 'Check this');
  const chatImage = screen.getByRole('button', { name: 'icon.png' });
  await tab('Artifacts');
  const images = screen.getAllByRole('button', { name: 'icon.png' });
  await user.click(images.find((image) => image !== chatImage)!);
  expect(screen.getByRole('img', { name: 'SessionHub app icon' })).toBeDefined();
  expect(screen.getByRole('textbox', { name: 'Reply to agent' })).toBe(input);
  await press('Close image');
  expect(screen.getByRole('tab', { name: 'Artifacts', selected: true })).toBeDefined();
  await press('icon-review.md');
  expect(screen.getByRole('textbox', { name: 'Reply to agent' })).toBe(input);
  await press('Close file');
  expect(screen.getByRole('tab', { name: 'Artifacts', selected: true })).toBeDefined();
  await press('Unpin activity panel');
  expect(screen.getByLabelText('Dismiss activity')).toBeDefined();
  await press('Close activity panel');
  expect(screen.getByDisplayValue('icon')).toBeDefined();
  expect(screen.getByDisplayValue('Check this')).toBe(input);
});

test('Duo keeps the selected diff and unsent line note while Activity is pinned on the right', async () => {
  const { user, tab, press } = setup(744, 'Changes');
  await press('Hide sidebar');
  await press('Open src/brand.ts');
  await press('Add note on new line 1');
  const input = screen.getByLabelText('Line note');
  await user.type(input, 'Double check');
  await tab('Activity');
  await press('Pin activity panel');
  expect(screen.queryByRole('button', { name: 'Open app.json' })).toBeNull();
  expect(screen.getByRole('textbox', { name: 'Line note' })).toBe(input);
  await press('Close activity panel');
  expect(screen.getByLabelText('Open app.json')).toBeDefined();
  expect(screen.getByDisplayValue('Double check')).toBe(input);
});

test.each([
  [680, 'Feed'],
  [720, 'Feed'],
  [744, 'Feed'],
  [1024, 'Navigation'],
] as const)(
  'pinned Activity keeps only visible panels in the tab order and restores the draft at width %i',
  async (width, nextTab) => {
    const { user, tab, press } = setup(width, 'Decisions');
    const search = screen.getByLabelText('Search decisions');
    await user.type(search, '014');
    await press('Open decision 014');
    await tab('Discussion');
    const editor = screen.getByLabelText('Discussion comment');
    await user.type(editor, 'Keep this');
    await tab('Activity');
    const toolbar = within(screen.getByRole('toolbar', { name: 'Activity panel' }));
    expect(toolbar.getByRole('tab', { name: 'Feed', selected: true })).toBeDefined();
    await press('Pin activity panel');
    expect(screen.getByRole('textbox', { name: 'Discussion comment' })).toBe(editor);
    await user.type(editor, ' draft');
    const accept = screen.getByRole('button', { name: 'Accept with comment' });
    accept.focus();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: nextTab }));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(accept);
    await press('Close activity panel');
    expect(screen.getByRole('tab', { name: 'Navigation', selected: true })).toBeDefined();
    expect(screen.getByDisplayValue('014')).toBe(search);
    expect(screen.getByDisplayValue('Keep this draft')).toBe(editor);
  },
);

test('Escape dismisses More before a pinned Activity panel and works outside the panel', async () => {
  const { user, tab, press } = setup(680, 'Chat');
  await tab('Activity');
  await press('Pin activity panel');
  await press('More panel views');
  expect(screen.getByLabelText('Dismiss menu')).toBeDefined();
  await user.keyboard('{Escape}');
  expect(screen.queryByLabelText('Dismiss menu')).toBeNull();
  expect(screen.getByLabelText('Unpin activity panel')).toBeDefined();
  await user.keyboard('{Escape}');
  expect(screen.queryByLabelText('Unpin activity panel')).toBeNull();
  await press('More session views');
  expect(screen.getByLabelText('Dismiss menu')).toBeDefined();
  await user.keyboard('{Escape}');
  expect(screen.queryByLabelText('Dismiss menu')).toBeNull();
  expect(screen.getByLabelText('Reply to agent')).toBeDefined();
});

test('a narrow pinned panel keeps Repositories under More and restores its tab at full width', async () => {
  const { tab, press } = setup(680, 'Chat');
  await tab('Activity');
  await press('Pin activity panel');
  await press('More panel views');
  await press('Repositories');
  expect(screen.getByText('sessionhub')).toBeDefined();
  expect(screen.getByRole('tab', { name: 'Repositories', selected: true })).toBeDefined();
  await press('More panel views');
  await press('Phases');
  expect(screen.getByRole('tab', { name: 'Phases', selected: true })).toBeDefined();
  await press('Close activity panel');
  await press('Hide sidebar');
  await tab('Activity');
  await tab('Repositories');
  expect(screen.getByRole('tab', { name: 'Repositories', selected: true })).toBeDefined();
});

test('Duo project Overview brings back the project list after a quick look at the plan', async () => {
  const { tab, press } = setup(744, 'Overview');
  await tab('Activity');
  await tab('Plan');
  await press('Pin activity panel');
  expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeDefined();
  await press('Close activity panel');
  expect(screen.getByRole('tab', { name: 'Projects', selected: true })).toBeDefined();
});

test('the Expo preview can switch between tablet and dual screen layouts without losing the chat', async () => {
  const user = userEvent.setup();
  render(
    <SessionWorkspace width={744} initialView="Chat" activityTab phoneDrawers projectNavigation />,
  );
  const input = screen.getByLabelText('Reply to agent');
  await user.type(input, 'On the other screen');
  const toggle = async () => {
    await user.click(screen.getByLabelText('Settings'));
    await user.click(screen.getByRole('switch', { name: 'Dual screen layout' }));
    await user.click(screen.getByLabelText('Close settings'));
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
  };
  await toggle();
  await user.click(screen.getByLabelText('Pin activity panel'));
  expect(screen.getByRole('textbox', { name: 'Reply to agent' })).toBe(input);
  await user.click(screen.getByLabelText('Close activity panel'));
  await toggle();
  expect(screen.getByLabelText('Pin activity panel')).toBeDefined();
  await user.click(screen.getByLabelText('Dismiss activity'));
  expect(screen.getByDisplayValue('On the other screen')).toBe(input);
});
