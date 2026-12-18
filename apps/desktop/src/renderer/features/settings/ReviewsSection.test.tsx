import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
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
