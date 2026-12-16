import { describe, expect, it, vi } from 'vitest';
import { defaultConfig, type GitAlert } from '@sessionhub/protocol';
import { presentAlert, type AlertDeps, type Look } from './alerts.ts';

const alert: GitAlert = {
  sessionId: 'A',
  key: 'github:acme/widgets#5',
  entry: { kind: 'comment', id: 'IC_1', threadId: null },
  title: 'acme/widgets #5: erin commented',
  body: 'Rename it.',
};

function deps(
  patch: Partial<ReturnType<typeof defaultConfig>['reviews']['notifications']> = {},
  look: Look = { focused: false, sessionId: null },
) {
  const settings = { ...defaultConfig().reviews.notifications, ...patch };
  const clicks: Array<() => void> = [];
  const fake = {
    settings: async () => settings,
    look: () => look,
    notify: vi.fn(
      (_title: string, _body: string, onClick: () => void) => void clicks.push(onClick),
    ),
    playSound: vi.fn(),
    open: vi.fn(),
  } satisfies AlertDeps;
  return { fake, clicks };
}

describe('presentAlert', () => {
  it('shows the notification with the chosen sound, and opens the entry on a click', async () => {
    const { fake, clicks } = deps({ soundName: 'bell' });
    expect(await presentAlert(alert, fake)).toBe(true);
    expect(fake.notify).toHaveBeenCalledWith(alert.title, alert.body, expect.any(Function));
    expect(fake.playSound).toHaveBeenCalledWith('bell');
    clicks[0]!();
    expect(fake.open).toHaveBeenCalledWith(alert);
  });

  it('plays no sound when sound is off', async () => {
    const { fake } = deps({ sound: false });
    await presentAlert(alert, fake);
    expect(fake.notify).toHaveBeenCalled();
    expect(fake.playSound).not.toHaveBeenCalled();
  });

  it('shows nothing when notifications are off', async () => {
    const { fake } = deps({ enabled: false });
    expect(await presentAlert(alert, fake)).toBe(false);
    expect(fake.notify).not.toHaveBeenCalled();
    expect(fake.playSound).not.toHaveBeenCalled();
  });

  it('shows nothing about the session that the owner looks at, while that setting is on', async () => {
    const looking = { focused: true, sessionId: 'A' };
    expect(await presentAlert(alert, deps({}, looking).fake)).toBe(false);
    expect(await presentAlert(alert, deps({ notWhileLooking: false }, looking).fake)).toBe(true);
    expect(await presentAlert(alert, deps({}, { focused: false, sessionId: 'A' }).fake)).toBe(true);
    expect(await presentAlert(alert, deps({}, { focused: true, sessionId: 'B' }).fake)).toBe(true);
  });

  it('shows nothing when the daemon sends no notification settings', async () => {
    const { fake } = deps();
    expect(await presentAlert(alert, { ...fake, settings: async () => null })).toBe(false);
  });
});
