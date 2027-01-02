import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { SessionWorkspace } from './preview';

afterEach(cleanup);

const phase = 'Device testing';
const iphone = 'Check the iPhone layout';
const foldable = 'Test the foldable layout';
const startWork = (name: string) => 'Start work on "' + name + '"';
const button = (name: string) => screen.getByRole('button', { name });
const play = (name: string) => button(startWork(name));

function start(width = 390) {
  const user = userEvent.setup();
  const view = (size: number) => (
    <SessionWorkspace width={size} initialProject="SessionHub" initialTab="Projects" />
  );
  const { rerender } = render(view(width));
  return { user, resize: (size: number) => rerender(view(size)) };
}

test('step Play starts just the chosen step and returns to the same phase without offering a duplicate', async () => {
  const { user } = start();
  expect(screen.queryByLabelText(startWork('Review the app icon'))).toBeNull();
  expect(screen.queryByLabelText(startWork('Publish the preview'))).toBeNull();
  expect(screen.getByText('After both layout checks')).toBeDefined();
  await user.click(play(iphone));
  expect(screen.getByText('Workstation · ~/projects/sessionhub')).toBeDefined();
  await user.click(button('Start'));
  expect(screen.getByLabelText('Reply to agent')).toBeDefined();
  expect(screen.getByText('Preview created. No agent is connected.')).toBeDefined();
  await user.click(button('Back to project'));
  expect(screen.queryByLabelText(startWork(iphone))).toBeNull();
  expect(play(foldable)).toBeDefined();
  await user.click(button('Open project step ' + iphone));
  expect(screen.getByLabelText('Reply to agent')).toBeDefined();
});

test('phase Play groups ready steps in one session and leaves the dependent step waiting', async () => {
  const { user } = start();
  await user.click(play(phase));
  await user.click(button('Start 2 steps'));
  await user.type(screen.getByLabelText('Reply to agent'), 'Compare both layouts');
  await user.click(screen.getByRole('tab', { name: 'Overview' }));
  expect(screen.getByText(iphone)).toBeDefined();
  expect(screen.getByText(foldable)).toBeDefined();
  await user.click(button('Back to project'));
  expect(screen.getByText('Project · 4 sessions · Preview')).toBeDefined();
  expect(screen.queryByLabelText(startWork(phase))).toBeNull();
  expect(screen.queryByLabelText(startWork('Publish the preview'))).toBeNull();
  for (const step of [iphone, foldable]) {
    await user.click(button('Open project step ' + step));
    await user.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(screen.getByDisplayValue('Compare both layouts')).toBeDefined();
    await user.click(button('Back to project'));
  }
});

test('the phase selection survives folding and cancel leaves the ready work alone', async () => {
  const { user, resize } = start(1024);
  await user.click(play(phase));
  await user.click(screen.getByRole('checkbox', { name: iphone }));
  resize(390);
  expect(screen.getByRole('checkbox', { name: iphone, checked: false })).toBeDefined();
  await user.click(screen.getByRole('checkbox', { name: foldable }));
  expect(button('Start').getAttribute('aria-disabled')).toBe('true');
  await user.click(button('Cancel'));
  expect(play(iphone)).toBeDefined();
  expect(play(foldable)).toBeDefined();
  expect(screen.getByText('Project · 3 sessions · Preview')).toBeDefined();
});

test('the Plan side panel can start a subset with a chosen repository and agent', async () => {
  const { user } = start(1120);
  await user.click(screen.getByRole('tab', { name: 'Design' }));
  await user.click(button('Open project panel'));
  await user.click(screen.getByRole('tab', { name: 'Plan' }));
  await user.click(play(phase));
  await user.click(screen.getByRole('checkbox', { name: iphone }));
  await user.click(button('Choose project repository'));
  await user.click(screen.getByRole('radio', { name: 'Workstation · ~/projects/sessionhub-api' }));
  await user.click(button('Choose project agent'));
  await user.click(screen.getByRole('radio', { name: 'Claude' }));
  await user.click(button('Start'));
  await user.click(button('Back to project'));
  expect(screen.getByRole('tab', { name: 'Plan', selected: true })).toBeDefined();
  expect(screen.getByText('sessionhub-api · Claude')).toBeDefined();
  expect(play(iphone)).toBeDefined();
  expect(button('Open project step ' + foldable)).toBeDefined();
});
