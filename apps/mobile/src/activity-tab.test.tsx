import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { SessionWorkspace } from './preview';

afterEach(cleanup);

function setup() {
  const user = userEvent.setup();
  const view = (width: number) => <SessionWorkspace width={width} initialView="Chat" activityTab />;
  const { rerender } = render(view(390));
  return {
    user,
    resize: (width: number) => rerender(view(width)),
    tab: (name: string) => user.click(screen.getByRole('tab', { name })),
    press: (name: string) => user.click(screen.getByRole('button', { name })),
  };
}

test('Activity opens the feed and files, keeps the chat draft and puts Git first under More', async () => {
  const { user, tab, press } = setup();
  await user.type(screen.getByLabelText('Reply to agent'), 'Check dark mode');
  expect(screen.queryByLabelText('Open activity panel')).toBeNull();
  expect(screen.queryByRole('tab', { name: 'Git' })).toBeNull();
  await tab('Activity');
  expect(screen.getByRole('tab', { name: 'Feed', selected: true })).toBeDefined();
  await tab('Artifacts');
  await press('icon-review.md');
  await press('Close file');
  expect(screen.getByRole('tab', { name: 'Artifacts', selected: true })).toBeDefined();
  await tab('Chat');
  expect(screen.getByDisplayValue('Check dark mode')).toBeDefined();
  await press('More session views');
  await press('Git');
  expect(screen.getByLabelText('Search Git items')).toBeDefined();
  await press('More session views');
  expect(screen.getByRole('button', { name: 'Git', pressed: true })).toBeDefined();
});

test('the feed opens only this session’s pending decision and returns after a confirmed verdict', async () => {
  const { tab, press } = setup();
  await tab('Activity');
  expect(screen.queryByLabelText('Review decision 014')).toBeNull();
  await press('Review decision 013');
  expect(screen.getByText('Decision 013')).toBeDefined();
  await press('Accept');
  await press('Confirm acceptance');
  await press('Back to activity');
  expect(screen.getByRole('tab', { name: 'Activity', selected: true })).toBeDefined();
  expect(screen.queryByLabelText('Review decision 013')).toBeNull();
  expect(screen.getByRole('button', { name: 'Keep it' })).toBeDefined();
});

test('the docked Activity panel closes from its own toolbar and keeps the conversation open', async () => {
  const { user, tab, resize } = setup();
  await tab('Activity');
  await tab('Artifacts');
  expect(screen.queryByLabelText('Close activity panel')).toBeNull();
  resize(720);
  await user.click(screen.getByRole('button', { name: 'Pin activity panel' }));
  const toolbar = within(screen.getByRole('toolbar', { name: 'Activity panel' }));
  expect(toolbar.getByRole('tab', { name: 'Artifacts', selected: true })).toBeDefined();
  await user.type(screen.getByLabelText('Reply to agent'), 'Keep this draft');
  await tab('Activity');
  expect(toolbar.getByRole('tab', { name: 'Artifacts', selected: true })).toBeDefined();
  await user.click(toolbar.getByRole('button', { name: 'Close activity panel' }));
  expect(screen.queryByRole('tab', { name: 'Artifacts' })).toBeNull();
  expect(screen.getByDisplayValue('Keep this draft')).toBeDefined();
  await tab('Activity');
  expect(screen.getByRole('tab', { name: 'Feed', selected: true })).toBeDefined();
});
