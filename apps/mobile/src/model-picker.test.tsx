import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { SessionWorkspace } from './preview';
import { samples } from './sessions';

afterEach(cleanup);

const button = (name: string) => screen.getByRole('button', { name });
const choices = () => screen.getAllByRole('radio').map((item) => item.textContent);

test('switching models leaves the question and draft intact and affects only this session', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialView="Chat" activityTab phoneDrawers />);
  const draft = screen.getByLabelText('Reply to agent');
  await user.type(draft, 'Keep the outline');
  await user.click(button('Change model, GPT-5.4'));
  expect(await screen.findByRole('radiogroup', { name: 'Codex model' })).toBeDefined();
  expect(choices()).toEqual(['GPT-5.4', 'GPT-5.4 mini', 'GPT-5.3-Codex']);
  expect(screen.getByRole('radio', { checked: true })).toBe(screen.getByLabelText('GPT-5.4'));
  await user.click(screen.getByRole('radio', { name: 'GPT-5.4 mini' }));
  expect(screen.queryByRole('radiogroup')).toBeNull();
  expect(screen.getByDisplayValue('Keep the outline')).toBe(draft);
  expect(button('Keep it')).toBeDefined();
  await user.click(button('Back to Home'));
  await user.click(screen.getByText('Search across projects'));
  expect(button('Change model, GPT-5.4')).toBeDefined();
  await user.click(button('Back to Home'));
  await user.click(screen.getByText('Review the app icon'));
  expect(button('Change model, GPT-5.4 mini')).toBeDefined();
  await user.click(button('Send reply'));
  expect(screen.getByText('Keep the outline')).toBeDefined();
  expect(button('Change model, GPT-5.4 mini')).toBeDefined();
});

test('Chat and the agent terminal share the selection, and shells have no model picker', async () => {
  const user = userEvent.setup();
  render(<SessionWorkspace width={390} initialView="Terminal" />);
  await user.click(button('Change model, GPT-5.4'));
  await user.click(await screen.findByRole('radio', { name: 'GPT-5.3-Codex' }));
  await user.click(button('Add shell'));
  expect(screen.queryByLabelText(/Change model/)).toBeNull();
  await user.click(screen.getByText('Chat'));
  await user.click(button('Change model, GPT-5.3-Codex'));
  expect(await screen.findByRole('radio', { checked: true })).toBe(
    screen.getByLabelText('GPT-5.3-Codex'),
  );
  await user.click(button('Dismiss model picker'));
  expect(screen.queryByRole('radio')).toBeNull();
  expect(button('Change model, GPT-5.3-Codex')).toBeDefined();
});

test.each([
  ['Claude', ['Sonnet', 'Opus', 'Haiku']],
  ['Antigravity', ['Gemini Pro', 'Gemini Flash']],
] as const)('shows only the models for %s', async (agent, models) => {
  const user = userEvent.setup();
  const session = samples.find((row) => row.agent === agent)!;
  render(<SessionWorkspace width={390} initialView="Chat" initialSessions={[session]} />);
  await user.click(button('Change model, ' + models[0]));
  expect(await screen.findByRole('radiogroup', { name: agent + ' model' })).toBeDefined();
  expect(choices()).toEqual(models);
});

test('a known model without available choices stays visible and read only', () => {
  const session = { ...samples[0]!, activeModel: 'Custom model' };
  render(<SessionWorkspace width={390} initialView="Chat" initialSessions={[session]} />);
  expect(screen.getByText('Custom model')).toBeDefined();
  expect(screen.queryByLabelText(/Change model/)).toBeNull();
  expect(screen.getByLabelText('Reply to agent')).toBeDefined();
});

test('ended sessions do not offer model changes', () => {
  const ended = samples.find((row) => row.state === 'ended')!;
  render(<SessionWorkspace width={390} initialView="Chat" initialSessions={[ended]} />);
  expect(screen.getByText(/Session ended/)).toBeDefined();
  expect(screen.queryByLabelText(/Change model/)).toBeNull();
});
