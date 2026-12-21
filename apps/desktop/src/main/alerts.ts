import type { Config, GitAlert, SessionAlert } from '@sessionhub/protocol';

type NotificationSettings = Config['reviews']['notifications'];

/** What the main window shows now. */
export interface Look {
  /** True when the main window is visible and has the focus. */
  focused: boolean;
  /** The session that the main window shows, or null. */
  sessionId: string | null;
}

export interface AlertDeps {
  /** The notification settings, or null when the daemon sends none. */
  settings(): Promise<NotificationSettings | null>;
  look(): Look;
  /** Shows a desktop notification without a sound of the system, with `onClick` for a click. */
  notify(title: string, body: string, onClick: () => void): void;
  playSound(sound: NotificationSettings['soundName']): void;
  /** Brings the main window forward at the session prompt or Git entry. */
  open(alert: GitAlert | SessionAlert): void;
}

/** Whether `alert` shows: notifications are on, and the owner does not look at its session. */
export function shouldShow(
  alert: SessionAlert,
  settings: NotificationSettings,
  look: Look,
): boolean {
  if (!settings.enabled) return false;
  return !(settings.notWhileLooking && look.focused && look.sessionId === alert.sessionId);
}

/**
 * Shows `alert` as a desktop notification with the chosen sound of the app, unless the
 * settings say no. A click opens the session or Git entry. Resolves whether it showed.
 */
export async function presentAlert(
  alert: GitAlert | SessionAlert,
  deps: AlertDeps,
): Promise<boolean> {
  const settings = await deps.settings();
  if (!settings || !shouldShow(alert, settings, deps.look())) return false;
  deps.notify(alert.title, alert.body, () => deps.open(alert));
  if (settings.sound) deps.playSound(settings.soundName);
  return true;
}

export class AlertNavigation {
  private listening: number | undefined;
  private pending: { windowId: number; send: () => void } | undefined;

  open(windowId: number, send: () => void) {
    if (this.listening === windowId) send();
    else this.pending = { windowId, send };
  }

  ready(windowId: number) {
    this.listening = windowId;
    if (this.pending?.windowId !== windowId) return;
    const { send } = this.pending;
    this.pending = undefined;
    send();
  }

  reset(windowId: number) {
    if (this.listening === windowId) this.listening = undefined;
  }

  closed(windowId: number) {
    this.reset(windowId);
    if (this.pending?.windowId === windowId) this.pending = undefined;
  }
}
