import { describe, expect, it, vi } from 'vitest';
import { defaultConfig, type GitAlert, type ProjectAlert } from '@sessionhub/protocol';
import { AlertNavigation, presentAlert, type AlertDeps, type Look } from './alerts.ts';

const alert: GitAlert = {
  sessionId: 'A',
  key: 'github:acme/widgets#5',
  entry: { kind: 'comment', id: 'IC_1', threadId: null },
  title: 'acme/widgets #5: erin commented',
  body: 'Rename it.',
};

function deps(
  patch: Partial<ReturnType<typeof defaultConfig>['reviews']['notifications']> = {},
  look: Partial<Look> = {},
) {
  const settings = { ...defaultConfig().reviews.notifications, ...patch };
  const clicks: Array<() => void> = [];
  const fake = {
    settings: async () => settings,
    look: () => ({ focused: false, sessionId: null, projectId: null, ...look }),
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

  it('shows nothing about the project that the owner looks at, while that setting is on', async () => {
    const waiting: ProjectAlert = {
      projectId: 'P',
      item: { kind: 'planChange', changeId: 'c1' },
      title: 'Export: a plan change waits for you',
      body: 'Move the parser.',
    };
    const looking = { focused: true, projectId: 'P' };
    expect(await presentAlert(waiting, deps({}, looking).fake)).toBe(false);
    expect(await presentAlert(waiting, deps({ notWhileLooking: false }, looking).fake)).toBe(true);
    expect(await presentAlert(waiting, deps({}, { focused: false, projectId: 'P' }).fake)).toBe(
      true,
    );
    expect(await presentAlert(waiting, deps({}, { focused: true, projectId: 'Q' }).fake)).toBe(
      true,
    );
    // A window on a session shows no project.
    expect(await presentAlert(waiting, deps({}, { focused: true, sessionId: 'A' }).fake)).toBe(
      true,
    );
  });

  it('shows nothing when the daemon sends no notification settings', async () => {
    const { fake } = deps();
    expect(await presentAlert(alert, { ...fake, settings: async () => null })).toBe(false);
  });
});

it('delivers only the latest popup click once the main renderer is listening', () => {
  const navigation = new AlertNavigation();
  const send = vi.fn();
  navigation.open(1, () => send('first'));
  navigation.open(1, () => send('second'));
  navigation.ready(2);
  expect(send).not.toHaveBeenCalled();
  navigation.ready(1);
  navigation.ready(1);
  expect(send.mock.calls).toEqual([['second']]);
  navigation.open(1, () => send('third'));
  expect(send.mock.calls).toEqual([['second'], ['third']]);
  navigation.reset(1);
  navigation.open(1, () => send('after reload'));
  expect(send).toHaveBeenCalledTimes(2);
  navigation.ready(1);
  expect(send).toHaveBeenLastCalledWith('after reload');
});

it('drops an undelivered popup click when its window closes', () => {
  const navigation = new AlertNavigation();
  const send = vi.fn();
  navigation.open(1, send);
  navigation.closed(1);
  navigation.ready(1);
  expect(send).not.toHaveBeenCalled();
});
