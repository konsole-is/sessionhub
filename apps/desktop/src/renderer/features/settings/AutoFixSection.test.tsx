import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AUTO_FIX_RULE,
  DEFAULT_CI_INSTRUCTIONS,
  DEFAULT_REVIEW_INSTRUCTIONS,
} from '@sessionhub/protocol';
import { openSettings, rowOf } from './settingsTestSetup.tsx';

describe('The review feedback of the Auto-fix tab', () => {
  it('explains whose account posts replies before the owner enables auto-fix', async () => {
    await openSettings('autofix', { autoFix: false });
    expect(
      screen.getByRole('switch', { name: 'Send new review feedback to the session to fix' }),
    ).toHaveAccessibleDescription(/posts replies.*your account/i);
  });

  it.each(['At once', 'Codex queues'])('can set delivery after a search for %s', async (term) => {
    const { user, saved } = await openSettings('general', { autoFix: true, sendWhen: 'idle' });
    await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), term);
    await user.click(screen.getByRole('radio', { name: 'At once' }));
    expect(saved().reviews.sendWhen).toBe('now');
  });

  it('explains both delivery times before the owner picks one', async () => {
    await openSettings('autofix', { autoFix: true });
    expect(
      screen.getByRole('radio', { name: 'When the agent waits for input' }),
    ).toHaveAccessibleDescription(/together.*turn ends/i);
    expect(screen.getByRole('radio', { name: 'At once' })).toHaveAccessibleDescription(
      /as it arrives.*Codex queues/i,
    );
  });

  it('saves auto-fix and when it sends', async () => {
    const { user, saved } = await openSettings('autofix');
    await user.click(
      screen.getByRole('switch', { name: 'Send new review feedback to the session to fix' }),
    );
    expect(saved().reviews.autoFix).toBe(true);
    await user.click(screen.getByRole('radio', { name: 'At once' }));
    expect(saved().reviews.sendWhen).toBe('now');
  });

  it('fades what depends on auto-fix while it is off', async () => {
    await openSettings('autofix', { autoFix: false, ciResults: true });
    expect(rowOf(screen.getByRole('radiogroup', { name: 'When to send' })).className).toMatch(
      /faded/,
    );
    expect(rowOf(screen.getByRole('textbox', { name: 'Your instructions' })).className).toMatch(
      /faded/,
    );
    expect(
      rowOf(screen.getByRole('textbox', { name: 'Your instructions for CI results' })).className,
    ).not.toMatch(/faded/);
  });

  it('saves the instructions when the field loses the focus, and shows them in the preview', async () => {
    const { user, saved } = await openSettings('autofix');
    const field = screen.getByRole('textbox', { name: 'Your instructions' });
    await user.clear(field);
    await user.type(field, 'Only fix typos.');
    expect(screen.getByLabelText('Message preview')).toHaveTextContent(
      "The owner's instructions: Only fix typos.",
    );
    await user.tab();
    expect(saved().reviews.instructions).toBe('Only fix typos.');
  });

  it('offers the default instructions back only when they changed', async () => {
    const { user, saved } = await openSettings('autofix', { instructions: 'Only fix typos.' });
    await user.click(screen.getByRole('button', { name: 'Reset to the default' }));
    expect(saved().reviews.instructions).toBe(DEFAULT_REVIEW_INSTRUCTIONS);
  });

  it('offers no reset while the instructions are the default ones', async () => {
    await openSettings('autofix');
    expect(screen.queryByRole('button', { name: 'Reset to the default' })).not.toBeInTheDocument();
  });

  it('takes back an edit of the instructions on Escape', async () => {
    const { user } = await openSettings('autofix');
    const field = screen.getByRole('textbox', { name: 'Your instructions' });
    await user.type(field, ' More.');
    await user.keyboard('{Escape}');
    expect(field).toHaveValue(DEFAULT_REVIEW_INSTRUCTIONS);
  });
});

describe('The auto-fix rule for sessions', () => {
  const label = 'Rule for sessions while auto-fix is on';

  it('saves the rule when the field loses the focus', async () => {
    const { user, saved } = await openSettings('autofix');
    const field = screen.getByRole('textbox', { name: label });
    await user.clear(field);
    await user.type(field, 'Leave reviews to sessionhub.');
    await user.tab();
    expect(saved().reviews.autoFixRule).toBe('Leave reviews to sessionhub.');
  });

  it('offers the default rule back when it changed', async () => {
    const { user, saved } = await openSettings('autofix', {
      instructions: 'Only fix typos.',
      autoFixRule: 'Leave reviews to sessionhub.',
    });
    await user.click(
      screen.getByRole('button', {
        name: 'Reset rule for sessions while auto-fix is on to the default',
      }),
    );
    expect(saved().reviews.autoFixRule).toBe(DEFAULT_AUTO_FIX_RULE);
    expect(saved().reviews.instructions).toBe('Only fix typos.');
  });
});

describe('The CI results of the Auto-fix tab', () => {
  it('turns CI results off and on', async () => {
    const { user, saved } = await openSettings('autofix');
    const toggle = screen.getByRole('switch', { name: 'Tell the session about CI results' });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(saved().reviews.ciResults).toBe(false);
  });

  it('saves the CI instructions when the field loses the focus', async () => {
    const { user, saved } = await openSettings('autofix');
    const field = screen.getByRole('textbox', { name: 'Your instructions for CI results' });
    expect(field).toHaveValue(DEFAULT_CI_INSTRUCTIONS);
    await user.clear(field);
    await user.type(field, 'Fix the tests only.');
    await user.tab();
    expect(saved().reviews.ciInstructions).toBe('Fix the tests only.');
  });

  it('offers the default CI instructions back when they changed', async () => {
    const { user, saved } = await openSettings('autofix', {
      ciInstructions: 'Fix the tests only.',
    });
    await user.click(
      screen.getByRole('button', {
        name: 'Reset your instructions for ci results to the default',
      }),
    );
    expect(saved().reviews.ciInstructions).toBe(DEFAULT_CI_INSTRUCTIONS);
  });
});
