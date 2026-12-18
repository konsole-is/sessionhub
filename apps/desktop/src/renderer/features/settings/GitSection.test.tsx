import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { openSettings, rowOf, tabButton } from './settingsTestSetup.tsx';

describe('The Git tab of Settings', () => {
  it('shows its groups in order under its title', async () => {
    await openSettings('git');
    expect(screen.getByRole('heading', { level: 2, name: 'Git' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 3 }).map((item) => item.textContent)).toEqual([
      'Pull requests',
      'What waits for you',
      'Auto-fix',
    ]);
  });

  it('saves what waits for the owner', async () => {
    const { user, saved } = await openSettings('git');
    const waits = screen.getByRole('region', { name: 'What waits for you' });
    await user.click(within(waits).getByRole('switch', { name: 'Merge conflicts' }));
    expect(saved().reviews.waits).toEqual({ threads: true, comments: true, conflicts: false });
  });

  it('saves the bots whose comments wait, one login on each line', async () => {
    const { user, saved } = await openSettings('git');
    const waits = screen.getByRole('region', { name: 'What waits for you' });
    const field = within(waits).getByRole('textbox', { name: 'Bots whose comments wait' });
    await user.type(field, 'coverage-bot{Enter}{Enter}  deploy-bot ');
    await user.tab();
    expect(saved().reviews.waitingBots).toEqual(['coverage-bot', 'deploy-bot']);
  });

  it('fades the intervals while GitHub is not checked', async () => {
    const { user } = await openSettings('git');
    const interval = screen.getByRole('spinbutton', {
      name: 'Minutes between checks of a running session',
    });
    expect(rowOf(interval).className).not.toMatch(/faded/);
    await user.click(
      screen.getByRole('switch', { name: 'Check GitHub for the status of pull requests' }),
    );
    expect(rowOf(interval).className).toMatch(/faded/);
    expect(interval).toBeEnabled();
  });
});

describe('The Auto-fix card in Git', () => {
  const card = () => screen.getByRole('region', { name: 'Auto-fix' });

  it('says Off while only CI results go to the session', async () => {
    await openSettings('git', { autoFix: false, ciResults: true });
    expect(within(card()).getByText('Off')).toBeInTheDocument();
    expect(card()).toHaveTextContent(
      'Review feedback waits for you. CI results go to the session too.',
    );
  });

  it('says On while review feedback goes to the session', async () => {
    await openSettings('git', { autoFix: true, ciResults: false });
    expect(within(card()).getByText('On')).toBeInTheDocument();
  });

  it('says when review feedback goes to the session', async () => {
    await openSettings('git', { autoFix: true, sendWhen: 'now', ciResults: false });
    expect(card()).toHaveTextContent(
      'New review feedback goes to the session at once. CI results do not.',
    );
  });

  it('opens the Auto-fix tab', async () => {
    const { user } = await openSettings('git');
    await user.click(within(card()).getByRole('button', { name: 'Auto-fix settings' }));
    expect(screen.getByRole('heading', { level: 2, name: 'Auto-fix' })).toBeInTheDocument();
    expect(tabButton('Auto-fix')).toHaveFocus();
    expect(
      screen.getByRole('switch', { name: 'Send new review feedback to the session to fix' }),
    ).toBeInTheDocument();
  });
});
