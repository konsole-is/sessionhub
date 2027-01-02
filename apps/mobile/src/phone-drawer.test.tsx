import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BackHandler, Platform } from 'react-native';
import { afterEach, expect, test, vi } from 'vitest';
import { SessionWorkspace } from './preview';

afterEach(cleanup);

function setup() {
  const user = userEvent.setup();
  const view = (width: number) => (
    <SessionWorkspace width={width} initialView="Chat" activityTab phoneDrawers />
  );
  const { rerender } = render(view(390));
  return {
    user,
    resize: (width: number) => rerender(view(width)),
    tab: (name: string) => user.click(screen.getByRole('tab', { name })),
    press: (name: string) => user.click(screen.getByRole('button', { name })),
  };
}

test('the session list stays above the same chat while browsing projects and switching sessions', async () => {
  const { user, press, tab } = setup();
  const reply = screen.getByLabelText('Reply to agent');
  await user.type(reply, 'Keep this draft');
  await press('Open sessions');
  expect(screen.queryByRole('tab', { name: 'Chat' })).toBeNull();
  await tab('Projects');
  expect(screen.getByLabelText('Open project SessionHub')).toBeDefined();
  await press('Close sessions');
  expect(screen.getByDisplayValue('Keep this draft')).toBe(reply);
  await press('Open sessions');
  await user.click(screen.getByText('Choose a checkout layout'));
  expect(screen.queryByLabelText('Close sessions')).toBeNull();
  expect(screen.queryByDisplayValue('Keep this draft')).toBeNull();
  await press('Open sessions');
  await user.click(screen.getByText('Review the app icon'));
  expect(screen.getByDisplayValue('Keep this draft')).toBeDefined();
});

test('the activity drawer returns to the mounted conversation after inspecting a file', async () => {
  const { user, press, tab } = setup();
  const reply = screen.getByLabelText('Reply to agent');
  await user.type(reply, 'Check the artwork');
  await tab('Activity');
  expect(screen.queryByRole('tab', { name: 'Chat' })).toBeNull();
  await tab('Artifacts');
  await press('icon.png');
  expect(screen.getByRole('img', { name: 'SessionHub app icon' })).toBeDefined();
  await press('Close image');
  expect(screen.getByRole('tab', { name: 'Artifacts', selected: true })).toBeDefined();
  await press('icon-review.md');
  await press('Close file');
  expect(screen.getByRole('tab', { name: 'Artifacts', selected: true })).toBeDefined();
  await press('Close activity panel');
  expect(screen.getByDisplayValue('Check the artwork')).toBe(reply);
  await tab('Activity');
  await press('Dismiss activity');
  expect(screen.getByRole('tab', { name: 'Chat', selected: true })).toBeDefined();
});

test('unfolding restores split panes and folding keeps the chat and selected Activity tab', async () => {
  const { resize, press, tab, user } = setup();
  await press('Open sessions');
  resize(720);
  expect(screen.queryByLabelText('Close sessions')).toBeNull();
  expect(screen.getByLabelText('Hide sidebar')).toBeDefined();
  resize(390);
  await tab('Activity');
  await tab('Phases');
  resize(720);
  expect(screen.getByLabelText('Dismiss activity')).toBeDefined();
  expect(screen.getByRole('tab', { name: 'Phases', selected: true })).toBeDefined();
  await press('Pin activity panel');
  expect(screen.getByRole('tab', { name: 'Chat' })).toBeDefined();
  resize(390);
  expect(screen.getByRole('tab', { name: 'Phases', selected: true })).toBeDefined();
  await user.keyboard('{Escape}');
  await press('Open sessions');
  await press('Dismiss sessions');
  expect(screen.getByRole('tab', { name: 'Chat', selected: true })).toBeDefined();
});

test('the phone header returns to the full Home list and keeps an unsent reply', async () => {
  const { user, press, tab, resize } = setup();
  await user.type(screen.getByLabelText('Reply to agent'), 'Keep for later');
  await press('Open sessions');
  await tab('Projects');
  await user.type(screen.getByLabelText('Search sessions and projects'), 'storefront');
  await press('Close sessions');
  await press('Back to Home');
  expect(screen.getByRole('tab', { name: 'Home', selected: true })).toBeDefined();
  expect(screen.queryByLabelText('Reply to agent')).toBeNull();
  expect(screen.queryByLabelText('Close sessions')).toBeNull();
  expect(screen.getByDisplayValue('')).toBe(screen.getByLabelText('Search sessions and projects'));
  expect(screen.getByText('Choose a checkout layout')).toBeDefined();
  await user.click(screen.getByText('Review the app icon'));
  expect(screen.getByDisplayValue('Keep for later')).toBeDefined();
  resize(720);
  expect(screen.queryByLabelText('Back to Home')).toBeNull();
  expect(screen.getByLabelText('Hide sidebar')).toBeDefined();
});

test('Home in the drawer exits the session even when the Home tab is already selected', async () => {
  const { press, tab } = setup();
  await press('Open sessions');
  await tab('Home');
  expect(screen.queryByLabelText('Close sessions')).toBeNull();
  expect(screen.queryByLabelText('Reply to agent')).toBeNull();
  expect(screen.getByRole('tab', { name: 'Home', selected: true })).toBeDefined();
  expect(screen.getByLabelText('Settings')).toBeDefined();
  expect(screen.getByLabelText('New session')).toBeDefined();
});

function projectDrawer() {
  const user = userEvent.setup();
  const view = (width: number) => (
    <SessionWorkspace
      width={width}
      initialTab="Projects"
      initialProject="SessionHub"
      activityTab
      phoneDrawers
      projectNavigation
    />
  );
  const { rerender } = render(view(390));
  return {
    user,
    resize: (width: number) => rerender(view(width)),
    tab: (name: string) => user.click(screen.getByRole('tab', { name })),
    press: (name: string) => user.click(screen.getByRole('button', { name })),
  };
}

test.each(['Accept', 'Reject'])(
  'Android Back cancels %s and keeps the selected revision and draft before returning to the list',
  async (action) => {
    const original = Platform.OS;
    const listener = vi.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove: vi.fn() });
    try {
      Object.assign(Platform, { OS: 'android' });
      const { user, tab, press } = projectDrawer();
      const back = () =>
        act(() => {
          const handle = listener.mock.lastCall![1];
          expect(handle({ type: 'hardwareBackPress', timeStamp: 1 })).toBe(true);
        });
      await tab('Decisions');
      await press('Open decision 014');
      await press(action);
      expect(screen.getByText(action + ' decision 014 · Revision 2?')).toBeDefined();
      back();
      expect(screen.getByRole('tab', { name: 'Proposal', selected: true })).toBeDefined();
      await tab('Changes');
      await press('Comment on Unanswered questions');
      await user.type(screen.getByLabelText('Discussion comment'), 'Keep this draft');
      await press(action + ' with comment');
      await tab('Activity');
      back();
      expect(screen.getByText(action + ' decision 014 · Revision 2?')).toBeDefined();
      back();
      expect(screen.getByText('Decision 014')).toBeDefined();
      expect(screen.getByText('Revision 2')).toBeDefined();
      expect(screen.getByText('Pending')).toBeDefined();
      expect(screen.getByLabelText('Comment on').textContent).toContain('Unanswered questions');
      expect(screen.getByDisplayValue('Keep this draft')).toBe(
        screen.getByLabelText('Discussion comment'),
      );
      back();
      expect(screen.getByRole('button', { name: 'Open decision 014' })).toBeDefined();
    } finally {
      Object.assign(Platform, { OS: original });
      listener.mockRestore();
    }
  },
);

test('Activity stays third across phone project pages and the drawer preserves the decision discussion', async () => {
  const { user, tab, press } = projectDrawer();
  const tabs = () =>
    screen
      .getAllByRole('tab')
      .slice(0, 3)
      .map((t) => t.textContent);
  const primary = ['Overview', 'Decisions', 'Activity'];
  expect(tabs()).toEqual(primary);
  await tab('Activity');
  expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
    'Feed',
    'Artifacts',
    'Plan',
    'Repositories',
  ]);
  expect(screen.getByRole('button', { name: /Group notifications/ })).toBeDefined();
  await tab('Plan');
  expect(
    screen.getByRole('button', { name: 'Open project step Search across projects' }),
  ).toBeDefined();
  await press('Close activity panel');
  await press('Review decision 014');
  await tab('Discussion');
  const editor = screen.getByLabelText('Discussion comment');
  await user.type(editor, 'Keep the decision draft');
  expect(tabs()).toEqual(primary);
  await tab('Activity');
  await tab('Artifacts');
  expect(screen.getByText('Review the app icon')).toBeDefined();
  await press('More panel views');
  await press('Impact');
  expect(screen.getByText('Affected sessions')).toBeDefined();
  await press('Dismiss activity');
  expect(screen.getByDisplayValue('Keep the decision draft')).toBe(editor);
  await press('More project views');
  expect(screen.queryByRole('button', { name: 'Activity' })).toBeNull();
  await press('Design');
  expect(tabs()).toEqual(primary);
  await press('Open section Unanswered questions');
  await press('References');
  expect(screen.getByText('Used by')).toBeDefined();
  await user.keyboard('{Escape}');
  await press('More project views');
  expect(screen.getByRole('button', { name: 'Design', pressed: true })).toBeDefined();
});

test('Escape backs out of the agent picker before closing the launch sheet and Activity', async () => {
  const { user, tab, press } = projectDrawer();
  await tab('Activity');
  await tab('Plan');
  await press('Start work on "Device testing"');
  const name = 'Check the iPhone layout';
  await user.click(screen.getByRole('checkbox', { name }));
  await press('Choose project agent');
  await user.keyboard('{Escape}');
  expect(screen.getByRole('checkbox', { name, checked: false })).toBeDefined();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('checkbox', { name })).toBeNull();
  expect(screen.getByRole('tab', { name: 'Plan', selected: true })).toBeDefined();
  await user.keyboard('{Escape}');
  expect(screen.queryByLabelText('Close activity panel')).toBeNull();
});

test('Escape dismisses the project menu without changing the current page', async () => {
  const { user, press } = projectDrawer();
  await press('More project views');
  expect(screen.getByLabelText('Dismiss menu')).toBeDefined();
  await user.keyboard('{Escape}');
  expect(screen.queryByLabelText('Dismiss menu')).toBeNull();
  expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeDefined();
});

test('project search, drawer and panel selection survive opening Activity and unfolding', async () => {
  const { user, tab, press, resize } = projectDrawer();
  await tab('Decisions');
  const input = screen.getByLabelText('Search decisions');
  await user.type(input, '014');
  await tab('Activity');
  await press('Close activity panel');
  expect(screen.getByDisplayValue('014')).toBe(input);
  await tab('Activity');
  await tab('Artifacts');
  resize(744);
  expect(screen.getByLabelText('Dismiss activity')).toBeDefined();
  expect(screen.getByRole('tab', { name: 'Artifacts', selected: true })).toBeDefined();
  await press('More panel views');
  expect(screen.getByRole('button', { name: 'Impact' })).toBeDefined();
  await press('Dismiss menu');
  await press('Pin activity panel');
  expect(screen.getByRole('tab', { name: 'Design' })).toBeDefined();
  resize(320);
  expect(screen.getByRole('tab', { name: 'Artifacts', selected: true })).toBeDefined();
  await press('More panel views');
  await press('Repositories');
  expect(screen.getByText('sessionhub-api')).toBeDefined();
  await press('Close activity panel');
  expect(screen.getByDisplayValue('014')).toBeDefined();
});

test.each([390, 680])(
  'Decisions stays isolated until the last modal closes when dismissing More at %i px',
  async (finalWidth) => {
    const { user, tab, press, resize } = projectDrawer();
    resize(680);
    await tab('Decisions');
    await press('Open decision 014');
    await tab('Discussion');
    const editor = () => screen.getByLabelText('Discussion comment');
    await user.type(editor(), 'Keep my draft');
    await tab('Activity');
    await press('Pin activity panel');
    const trigger = () =>
      within(screen.getByRole('toolbar', { name: 'Activity panel' })).getByLabelText(
        'More panel views',
      );
    await user.click(trigger());
    resize(390);
    expect(editor().closest('[inert]')).not.toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Impact' }));
    if (finalWidth === 680) {
      resize(680);
      expect(editor().closest('[inert]')).not.toBeNull();
    }
    await user.keyboard('{Escape}');
    expect(document.activeElement).toBe(trigger());
    if (finalWidth === 390) {
      expect(editor().closest('[inert]')).not.toBeNull();
      await press('Close activity panel');
    } else {
      expect(screen.getByLabelText('Unpin activity panel')).toBeDefined();
    }
    expect(editor().closest('[inert]')).toBeNull();
    expect(screen.getByDisplayValue('Keep my draft')).toBe(editor());
  },
);

test('the project feed exposes the question and pending decision behind the Activity indicator', async () => {
  const { press, tab } = projectDrawer();
  await tab('Activity');
  expect(screen.getByRole('button', { name: /Should we keep the pink octopus/ })).toBeDefined();
  await press('Review decision 014');
  expect(screen.queryByLabelText('Close activity panel')).toBeNull();
  expect(screen.getByText('Decision 014')).toBeDefined();
  await tab('Discussion');
  await tab('Activity');
  await press('Review decision 014');
  expect(screen.getByRole('tab', { name: 'Discussion', selected: true })).toBeDefined();
});

test('Impact takes the last visible spot and returns Repositories to the row when leaving it', async () => {
  const { tab, press, resize } = projectDrawer();
  await press('Review decision 014');
  await tab('Activity');
  await press('More panel views');
  await press('Impact');
  const labels = () => screen.getAllByRole('tab').map((item) => item.textContent);
  expect(labels()).toEqual(['Feed', 'Artifacts', 'Plan', 'Impact']);
  expect(screen.getByRole('tab', { name: 'Impact', selected: true })).toBeDefined();
  await press('More panel views');
  expect(screen.queryByRole('button', { name: 'Impact' })).toBeNull();
  await press('Repositories');
  expect(screen.getByRole('tab', { name: 'Repositories', selected: true })).toBeDefined();
  await press('More panel views');
  await press('Impact');
  resize(320);
  expect(labels()).toEqual(['Feed', 'Artifacts', 'Impact']);
  await press('More panel views');
  expect(screen.getByRole('button', { name: 'Repositories' })).toBeDefined();
  await press('Plan');
  expect(screen.getByRole('tab', { name: 'Plan', selected: true })).toBeDefined();
  resize(390);
  await tab('Feed');
  expect(labels()).toEqual(['Feed', 'Artifacts', 'Plan', 'Repositories']);
});
