import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { SessionWorkspace } from './preview';
import { paneLayout, workspaceLayout } from './pane-layout';

afterEach(cleanup);

test('foldable panes share available width equally with a gap only for separate displays', () => {
  expect(paneLayout(720, 1, 0)).toMatchObject({ listWidth: 360, centerGap: 0, balanced: true });
  expect(paneLayout(744, 1, 24)).toMatchObject({ listWidth: 360, centerGap: 24, balanced: true });
  expect(paneLayout(1024, 1, 0)).toMatchObject({ listWidth: 340, centerGap: 0, balanced: false });
  expect(paneLayout(390, 1, 24)).toMatchObject({ wide: false, centerGap: 0 });
  expect(paneLayout(720, 1.5, 24).wide).toBe(false);
});
test('a document can stay on one screen beside the session and follow a fold back to one screen', async () => {
  const user = userEvent.setup();
  const view = (width: number) => (
    <SessionWorkspace width={width} hingeWidth={24} initialPanel="Artifacts" activityTab />
  );
  const { rerender } = render(view(744));
  const click = (name: string) => user.click(screen.getByRole('button', { name }));
  await click('Files');
  await click('icon-review.md');
  await click('Zoom in');
  expect(screen.getByRole('textbox', { name: 'Reply to agent' })).toBeDefined();
  rerender(view(390));
  expect(screen.queryByRole('textbox', { name: 'Reply to agent' })).toBeNull();
  expect(screen.getByText('125%')).toBeDefined();
  await click('Close file');
  expect(screen.getByRole('button', { name: 'Files', pressed: true })).toBeDefined();
});
test('the control on the Duo session list expands chat without opening Activity', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={744} hingeWidth={24} initialView="Chat" activityTab />);
  const hide = screen.getByRole('button', { name: 'Hide sidebar' });
  expect(hide.parentElement?.textContent).toContain('SessionHub');
  const reply = screen.getByLabelText('Reply to agent');
  await user.type(reply, 'Full width');
  await user.click(hide);
  expect(screen.queryByRole('tab', { name: 'Feed' })).toBeNull();
  await user.click(screen.getByRole('tab', { name: 'Activity' }));
  await user.click(screen.getByLabelText('Pin activity panel'));
  await user.click(screen.getByLabelText('Close activity panel'));
  expect(screen.getByDisplayValue('Full width')).toBe(reply);
  expect(screen.queryByLabelText('Search sessions and projects')).toBeNull();
  await user.click(screen.getByLabelText('Show sidebar'));
  expect(screen.getByLabelText('Search sessions and projects')).toBeDefined();
  expect(screen.getByLabelText('Reply to agent')).toBeDefined();
});

test('Duo keeps an inline image between its question and answers when the chat spans both screens', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={744} hingeWidth={24} initialView="Chat" activityTab />);
  await user.click(screen.getByLabelText('Hide sidebar'));
  const input = screen.getByLabelText('Reply to agent');
  await user.type(input, 'Review the outline');
  const question = screen.getByText(/Should we keep the pink octopus/);
  const image = screen.getByRole('button', { name: 'icon.png' });
  const answer = screen.getByRole('button', { name: 'Keep it' });
  expect(question.compareDocumentPosition(image) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(image.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await user.click(image);
  expect(screen.getByRole('img', { name: 'SessionHub app icon' })).toBeDefined();
  await user.click(screen.getByLabelText('Close image'));
  expect(screen.getByDisplayValue('Review the outline')).toBe(input);
  expect(screen.queryByLabelText('Search sessions and projects')).toBeNull();
});

test('hiding sessions on a Duo places the file list and selected diff on separate screens', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={744} hingeWidth={24} initialView="Changes" activityTab />);
  await user.click(screen.getByLabelText('Hide sidebar'));
  expect(screen.getByLabelText('Mark file reviewed')).toBeDefined();
  await user.click(screen.getByLabelText('Open src/brand.ts'));
  await user.click(screen.getByLabelText('Show sidebar'));
  expect(screen.getByLabelText('Search sessions and projects')).toBeDefined();
  expect(screen.getByText('src/brand.ts')).toBeDefined();
});

test('expanding a diff makes room for code and restoring it keeps the review, context and line draft', async () => {
  const user = userEvent.setup();
  const view = (width: number, hingeWidth = 0) => (
    <SessionWorkspace width={width} hingeWidth={hingeWidth} initialView="Changes" activityTab />
  );
  const { rerender } = render(view(720));
  const click = (name: string) => user.click(screen.getByRole('button', { name }));
  await click('Hide sidebar');
  await click('More context');
  await click('Add note on new line 5');
  await user.type(screen.getByLabelText('Line note'), 'Check the mask');
  await click('Expand diff');
  expect(screen.queryByRole('button', { name: 'Open app.json' })).toBeNull();
  expect(screen.queryByRole('tab', { name: 'Chat' })).toBeNull();
  await click('Mark file reviewed');
  rerender(view(744, 24));
  expect(screen.queryByTestId('simulated-hinge')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Open app.json' })).toBeNull();
  await click('Restore diff layout');
  expect(screen.getByTestId('simulated-hinge')).toBeDefined();
  expect(screen.getByRole('button', { name: 'Open app.json' })).toBeDefined();
  await click('Expand diff');
  rerender(view(390));
  expect(screen.getByDisplayValue('Check the mask')).toBeDefined();
  rerender(view(720));
  await click('Restore diff layout');
  expect(screen.getByRole('tab', { name: 'Chat' })).toBeDefined();
  expect(screen.getByRole('button', { name: 'Open app.json' })).toBeDefined();
  expect(screen.getByRole('button', { name: 'Less context' })).toBeDefined();
  expect(screen.getByText('1 of 3 reviewed')).toBeDefined();
  expect(screen.getByDisplayValue('Check the mask')).toBeDefined();
});

test('expanding from an iPad temporarily hides sessions and Activity and restores both on the same file', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={1024} initialView="Changes" activityTab />);
  const click = (name: string) => user.click(screen.getByRole('button', { name }));
  await click('Open src/brand.ts');
  await user.click(screen.getByRole('tab', { name: 'Activity' }));
  await user.click(screen.getByRole('tab', { name: 'Artifacts' }));
  await click('Pin activity panel');
  await click('Expand diff');
  expect(screen.queryByLabelText('Search sessions and projects')).toBeNull();
  expect(screen.queryByRole('tab', { name: 'Artifacts' })).toBeNull();
  expect(screen.getByText('src/brand.ts')).toBeDefined();
  await click('Restore diff layout');
  expect(screen.getByRole('tab', { name: 'Artifacts', selected: true })).toBeDefined();
  expect(screen.getByLabelText('Unpin activity panel')).toBeDefined();
  await click('Close activity panel');
  expect(screen.getByLabelText('Search sessions and projects')).toBeDefined();
  expect(screen.getByText('src/brand.ts')).toBeDefined();
});

test('Duo opens a right popover and reserves the right screen plus hinge only when pinned', () => {
  const duo = paneLayout(744, 1, 24);
  const layout = (sidebarHidden: boolean, activity: boolean, pinned = false) =>
    workspaceLayout(duo, {
      sidebarHidden,
      expanded: false,
      docked: false,
      activity,
      pinned,
      togglePin: () => undefined,
    });
  expect(layout(true, false)).toMatchObject({
    showList: false,
    detailWidth: 744,
    placement: undefined,
  });
  expect(layout(false, true)).toMatchObject({
    showList: true,
    detailWidth: 360,
    placement: { mode: 'drawer', width: 360 },
  });
  expect(layout(true, true)).toMatchObject({
    showList: false,
    detailWidth: 744,
    placement: { mode: 'drawer', width: 360 },
  });
  for (const hidden of [true, false]) {
    expect(layout(hidden, true, true)).toMatchObject({
      showList: false,
      detailWidth: 360,
      placement: { mode: 'pinned', width: 360, contentStyle: { marginRight: 384 } },
    });
  }
});

test('Duo keeps the terminal and shell draft clear when the session list is hidden', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={744} hingeWidth={24} initialView="Chat" activityTab />);
  const click = (name: string) => user.click(screen.getByRole('button', { name }));
  await click('Hide sidebar');
  await click('More session views');
  await click('Terminal');
  expect(screen.queryByTestId('simulated-hinge')).toBeNull();
  await click('Add shell');
  await user.type(screen.getByLabelText('Sample command'), 'git diff --stat');
  expect(screen.queryByTestId('simulated-hinge')).toBeNull();
  await click('Show sidebar');
  expect(screen.getByTestId('simulated-hinge')).toBeDefined();
  expect(screen.getByDisplayValue('git diff --stat')).toBeDefined();
});

test('Duo gives a project decision both screens when both lists are closed', async () => {
  const user = userEvent.setup();
  render(
    <SessionWorkspace
      width={744}
      hingeWidth={24}
      initialProject="SessionHub"
      initialProjectPage="Decisions"
      initialSidebarHidden
      projectNavigation
    />,
  );
  await user.click(screen.getByLabelText('Close project panel'));
  expect(screen.getByRole('tab', { name: 'Proposal' })).toBeDefined();
  expect(screen.queryByTestId('simulated-hinge')).toBeNull();
  await user.click(screen.getByLabelText('Open project panel'));
  expect(screen.getByTestId('simulated-hinge')).toBeDefined();
  expect(screen.getByLabelText('Search decisions')).toBeDefined();
});
