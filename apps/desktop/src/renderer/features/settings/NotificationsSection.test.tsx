import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { openSettings, rowOf } from './settingsTestSetup.tsx';

describe('The Notifications tab of Settings', () => {
  it('saves the switches and the sound, and plays the chosen sound', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => {});
    const { user, saved } = await openSettings('notifications');
    const desktop = screen.getByRole('region', { name: 'Desktop notifications' });
    const sound = screen.getByRole('region', { name: 'Sound' });
    await user.click(within(sound).getByRole('switch', { name: 'Play a sound' }));
    expect(saved().reviews.notifications.sound).toBe(false);
    await user.click(
      within(desktop).getByRole('switch', { name: 'Not while I look at this session' }),
    );
    expect(saved().reviews.notifications.notWhileLooking).toBe(false);
    await user.selectOptions(within(sound).getByRole('combobox', { name: 'Sound' }), 'bell');
    expect(saved().reviews.notifications.soundName).toBe('bell');
    await user.click(within(sound).getByRole('button', { name: 'Play' }));
    expect(play).toHaveBeenCalledTimes(1);
    await user.click(within(desktop).getByRole('switch', { name: 'Show desktop notifications' }));
    expect(saved().reviews.notifications.enabled).toBe(false);
  });

  it('explains that auto-fix limits Git alerts but sessions still ask for input', async () => {
    await openSettings('notifications', { autoFix: true });
    expect(screen.getByRole('region', { name: 'Desktop notifications' })).toHaveTextContent(
      'Sessions and projects notify you when they need you. With auto-fix on, Git alerts only cover questions.',
    );
  });

  it('shows a preview of a notification', async () => {
    await openSettings('notifications');
    expect(screen.getByRole('group', { name: 'A notification' })).toHaveTextContent(
      'acme/widgets #5: octocat commented',
    );
  });

  it('fades the sound while no sound plays', async () => {
    const { user } = await openSettings('notifications');
    const choice = screen.getByRole('combobox', { name: 'Sound' });
    expect(rowOf(choice).className).not.toMatch(/faded/);
    await user.click(screen.getByRole('switch', { name: 'Play a sound' }));
    expect(rowOf(choice).className).toMatch(/faded/);
  });
});
