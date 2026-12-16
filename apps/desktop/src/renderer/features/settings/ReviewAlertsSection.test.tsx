import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { defaultConfig, DEFAULT_REVIEW_INSTRUCTIONS, type Config } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { SettingsView } from './SettingsView.tsx';

const setup = async (reviews: Partial<Config['reviews']> = {}) => {
  const current = defaultConfig();
  current.reviews = { ...current.reviews, ...reviews };
  const bridge = installBridge({ 'config.get': () => current });
  renderWithQueries(<SettingsView onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('tab', { name: 'Review alerts' }));
  const saved = () => (bridge.saveConfig.mock.calls.at(-1)![0] as Config).reviews;
  return { user, saved };
};

describe('The Review alerts section of Settings', () => {
  it('saves what waits for the owner, auto-fix, and when it sends', async () => {
    const { user, saved } = await setup();
    const waits = screen.getByRole('group', { name: 'What waits for you' });
    await user.click(within(waits).getByRole('checkbox', { name: 'Merge conflicts' }));
    expect(saved().waits).toEqual({ threads: true, comments: true, conflicts: false });
    await user.click(
      screen.getByRole('checkbox', { name: 'Send new review feedback to the session to fix' }),
    );
    expect(saved().autoFix).toBe(true);
    await user.click(screen.getByRole('radio', { name: 'At once' }));
    expect(saved().sendWhen).toBe('now');
  });

  it('saves the instructions when the field loses the focus, and shows them in the preview', async () => {
    const { user, saved } = await setup();
    const field = screen.getByRole('textbox', { name: 'Your instructions' });
    await user.clear(field);
    await user.type(field, 'Only fix typos.');
    expect(screen.getByLabelText('A message of auto-fix')).toHaveTextContent(
      "The owner's instructions: Only fix typos.",
    );
    await user.tab();
    expect(saved().instructions).toBe('Only fix typos.');
  });

  it('offers the default instructions back only when they changed', async () => {
    const { user, saved } = await setup({ instructions: 'Only fix typos.' });
    await user.click(screen.getByRole('button', { name: 'Reset to the default' }));
    expect(saved().instructions).toBe(DEFAULT_REVIEW_INSTRUCTIONS);
  });

  it('offers no reset while the instructions are the default ones', async () => {
    await setup();
    expect(screen.queryByRole('button', { name: 'Reset to the default' })).not.toBeInTheDocument();
  });

  it('takes back an edit of the instructions on Escape', async () => {
    const { user } = await setup();
    const field = screen.getByRole('textbox', { name: 'Your instructions' });
    await user.type(field, ' More.');
    await user.keyboard('{Escape}');
    expect(field).toHaveValue(DEFAULT_REVIEW_INSTRUCTIONS);
  });
});
