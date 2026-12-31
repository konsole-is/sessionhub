import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AUTOREVIEW_INSTRUCTIONS,
  DEFAULT_FOLLOW_INSTRUCTIONS,
  DEFAULT_REMINDER,
  defaultConfig,
} from '@sessionhub/protocol';
import { openSettings } from './settingsTestSetup.tsx';

const field = () => screen.getByRole('textbox', { name: 'Your instructions' });
const preview = () => screen.getByLabelText('The first prompt of a review');

describe('The Reviews tab', () => {
  it('shows the built-in prompt alone while the instructions are empty', async () => {
    await openSettings('reviews');
    expect(field()).toHaveValue('');
    expect(preview()).toHaveTextContent('[sessionhub review · acme/widgets #5]');
    expect(preview()).not.toHaveTextContent("The owner's instructions");
  });

  it('adds the instructions to the preview while the owner types, and saves them on blur', async () => {
    const { user, saved } = await openSettings('reviews');
    await user.type(field(), 'Name the risks first.');
    expect(preview()).toHaveTextContent("The owner's instructions: Name the risks first.");
    await user.tab();
    expect(saved().reviews.startInstructions).toBe('Name the risks first.');
  });

  it('takes back an edit on Escape, in the preview too', async () => {
    const { user } = await openSettings('reviews', { startInstructions: 'Be brief.' });
    await user.type(field(), ' Or not.{Escape}');
    expect(field()).toHaveValue('Be brief.');
    expect(preview()).not.toHaveTextContent('Or not.');
  });

  it('shows up in the search of Settings', async () => {
    const { user } = await openSettings('general');
    await user.type(screen.getByRole('searchbox'), 'first prompt of each new review');
    expect(field()).toBeVisible();
  });
});

describe('After you submit', () => {
  const after = () => screen.getByRole('textbox', { name: 'Your instructions after a review' });
  const message = () => screen.getByLabelText('A message after an answer of the author');

  it('shows a message that ends with the instructions, and saves an edit on blur', async () => {
    const { user, saved } = await openSettings('reviews');
    expect(after()).toHaveValue(DEFAULT_FOLLOW_INSTRUCTIONS);
    expect(message()).toHaveTextContent('octocat answered in the thread PRRT_1');
    await user.clear(after());
    await user.type(after(), 'Ask me about each change of the API.');
    expect(message()).toHaveTextContent(
      /The owner's instructions: Ask me about each change of the API\.$/,
    );
    await user.tab();
    expect(saved().reviews.follow.instructions).toBe('Ask me about each change of the API.');
  });

  it('saves who approves, for Submit and for a new review', async () => {
    const { user, saved } = await openSettings('reviews');
    const submit = screen.getByRole('switch', { name: 'Approve when my concerns are settled' });
    const start = screen.getByRole('switch', {
      name: 'Approve a new review if the agent finds nothing',
    });
    expect(submit).toBeChecked();
    expect(start).not.toBeChecked();
    await user.click(submit);
    expect(saved().reviews.follow).toMatchObject({ approve: false, approveWithoutReview: false });
    await user.click(start);
    expect(saved().reviews.follow).toMatchObject({ approveWithoutReview: true });
  });

  it('saves whether the agent runs a new review, and what it follows', async () => {
    const { user, saved } = await openSettings('reviews');
    const whole = await screen.findByRole('switch', { name: 'Let the agent run a new review' });
    expect(whole).not.toBeChecked();
    await user.click(whole);
    expect(saved().reviews.follow).toMatchObject({ autoreview: true, approveWithoutReview: false });

    const policy = screen.getByRole('textbox', { name: 'Your instructions for autoreview' });
    expect(policy).toHaveValue(DEFAULT_AUTOREVIEW_INSTRUCTIONS);
    await user.clear(policy);
    await user.type(policy, 'Ask for a test with each fix.');
    const message = screen.getByLabelText('A message while the agent runs the review');
    expect(message).toHaveTextContent('[Claude Autoreview]');
    expect(message).toHaveTextContent(/Ask for a test with each fix\.$/);
    await user.tab();
    expect(saved().reviews.follow).toMatchObject({
      autoreviewInstructions: 'Ask for a test with each fix.',
      instructions: DEFAULT_FOLLOW_INSTRUCTIONS,
    });
  });

  it('shows nothing about autoreview when the daemon cannot run a review', async () => {
    const { bridge } = await openSettings('reviews', {}, []);
    await waitFor(() => expect(bridge.daemonInfo).toHaveBeenCalled());
    expect(
      screen.getByRole('switch', { name: 'Approve a new review if the agent finds nothing' }),
    ).toBeVisible();
    expect(screen.queryByText('Let the agent run a new review')).not.toBeInTheDocument();
    expect(screen.queryByText('Your instructions for autoreview')).not.toBeInTheDocument();
  });

  it('saves the reminder of open concerns, and shows how it reads', async () => {
    const { user, saved } = await openSettings('reviews');
    await user.click(
      screen.getByRole('switch', { name: 'Remind the author when they ask too early' }),
    );
    expect(saved().reviews.follow.remind).toBe(false);
    const text = screen.getByRole('textbox', { name: 'The reminder' });
    expect(text).toHaveValue(DEFAULT_REMINDER);
    await user.clear(text);
    await user.type(text, 'Please look at:');
    expect(screen.getByLabelText('A reminder with one concern')).toHaveTextContent(
      'Please look at: - `src/export.ts`, line 19: "What happens when the export has no widgets?"',
    );
    await user.tab();
    expect(saved().reviews.follow.reminder).toBe('Please look at:');
    await user.click(screen.getByRole('button', { name: 'Reset the reminder to the default' }));
    expect(saved().reviews.follow.reminder).toBe(DEFAULT_REMINDER);
  });

  it('goes back to the default', async () => {
    const { user, saved } = await openSettings('reviews', {
      follow: { ...defaultConfig().reviews.follow, instructions: 'Short.' },
    });
    await user.click(
      screen.getByRole('button', {
        name: 'Reset your instructions after a review to the default',
      }),
    );
    expect(saved().reviews.follow.instructions).toBe(DEFAULT_FOLLOW_INSTRUCTIONS);
  });
});
