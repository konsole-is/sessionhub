import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  defaultConfig,
  DEFAULT_AUTO_FIX_RULE,
  DEFAULT_CI_INSTRUCTIONS,
  DEFAULT_REVIEW_INSTRUCTIONS,
  type Config,
} from '@sessionhub/protocol';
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

  it('saves the bots whose comments wait, one login on each line', async () => {
    const { user, saved } = await setup();
    const waits = screen.getByRole('group', { name: 'What waits for you' });
    const field = within(waits).getByRole('textbox', { name: 'Bots whose comments wait' });
    await user.type(field, 'coverage-bot{Enter}{Enter}  deploy-bot ');
    await user.tab();
    expect(saved().waitingBots).toEqual(['coverage-bot', 'deploy-bot']);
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

describe('The auto-fix rule for sessions', () => {
  const label = 'Rule for sessions while auto-fix is on';

  it('saves the rule when the field loses the focus', async () => {
    const { user, saved } = await setup();
    const field = screen.getByRole('textbox', { name: label });
    await user.clear(field);
    await user.type(field, 'Leave reviews to sessionhub.');
    await user.tab();
    expect(saved().autoFixRule).toBe('Leave reviews to sessionhub.');
  });

  it('offers the default rule back when it changed', async () => {
    const { user, saved } = await setup({
      instructions: 'Only fix typos.',
      autoFixRule: 'Leave reviews to sessionhub.',
    });
    await user.click(
      screen.getByRole('button', {
        name: 'Reset rule for sessions while auto-fix is on to the default',
      }),
    );
    expect(saved().autoFixRule).toBe(DEFAULT_AUTO_FIX_RULE);
    expect(saved().instructions).toBe('Only fix typos.');
  });
});

describe('The CI results settings', () => {
  it('turns CI results off and on', async () => {
    const { user, saved } = await setup();
    const toggle = screen.getByRole('checkbox', { name: 'Tell the session about CI results' });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(saved().ciResults).toBe(false);
  });

  it('saves the CI instructions when the field loses the focus', async () => {
    const { user, saved } = await setup();
    const field = screen.getByRole('textbox', { name: 'Your instructions for CI results' });
    expect(field).toHaveValue(DEFAULT_CI_INSTRUCTIONS);
    await user.clear(field);
    await user.type(field, 'Fix the tests only.');
    await user.tab();
    expect(saved().ciInstructions).toBe('Fix the tests only.');
  });

  it('offers the default CI instructions back when they changed', async () => {
    const { user, saved } = await setup({ ciInstructions: 'Fix the tests only.' });
    await user.click(
      screen.getByRole('button', {
        name: 'Reset your instructions for ci results to the default',
      }),
    );
    expect(saved().ciInstructions).toBe(DEFAULT_CI_INSTRUCTIONS);
  });
});

describe('The desktop notifications of Review alerts', () => {
  it('saves the switches and the sound, and plays the chosen sound', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => {});
    const { user, saved } = await setup();
    const group = screen.getByRole('group', { name: 'Desktop notifications' });
    await user.click(within(group).getByRole('checkbox', { name: 'Play a sound' }));
    expect(saved().notifications.sound).toBe(false);
    await user.click(
      within(group).getByRole('checkbox', { name: 'Not while I look at this session' }),
    );
    expect(saved().notifications.notWhileLooking).toBe(false);
    await user.selectOptions(within(group).getByRole('combobox', { name: 'Sound' }), 'bell');
    expect(saved().notifications.soundName).toBe('bell');
    await user.click(within(group).getByRole('button', { name: 'Play' }));
    expect(play).toHaveBeenCalledTimes(1);
    await user.click(within(group).getByRole('checkbox', { name: 'Show desktop notifications' }));
    expect(saved().notifications.enabled).toBe(false);
  });

  it('says that only questions notify while auto-fix is on', async () => {
    await setup({ autoFix: true });
    expect(screen.getByRole('group', { name: 'Desktop notifications' })).toHaveTextContent(
      'With auto-fix on, only a question of a session notifies.',
    );
  });
});
