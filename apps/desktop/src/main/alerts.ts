import type { Config, GitAlert, ProjectAlert, SessionAlert } from '@sessionhub/protocol';

/** An alert of the daemon, about a session, an item on the code host or a project. */
export type Alert = GitAlert | SessionAlert | ProjectAlert;

type NotificationSettings = Config['reviews']['notifications'];

/** What the main window shows now. */
export interface Look {
  /** True when the main window is visible and has the focus. */
  focused: boolean;
  /** The session that the main window shows, or null. */
  sessionId: string | null;
  /** The project that the main window shows, or null. */
  projectId: string | null;
}

export interface AlertDeps {
  /** The notification settings, or null when the daemon sends none. */
  settings(): Promise<NotificationSettings | null>;
  look(): Look;
  /** Shows a desktop notification without a sound of the system, with `onClick` for a click. */
  notify(title: string, body: string, onClick: () => void): void;
  playSound(sound: NotificationSettings['soundName']): void;
  /** Brings the main window forward at what the alert is about. */
  open(alert: Alert): void;
}

/** Whether `alert` shows: notifications are on, and the owner does not look at its session or project. */
export function shouldShow(alert: Alert, settings: NotificationSettings, look: Look): boolean {
  if (!settings.enabled) return false;
  const shown =
    'projectId' in alert ? look.projectId === alert.projectId : look.sessionId === alert.sessionId;
  return !(settings.notWhileLooking && look.focused && shown);
}

/**
 * Shows `alert` as a desktop notification with the chosen sound of the app, unless the
 * settings say no. A click opens what the alert is about. Resolves whether it showed.
 */
export async function presentAlert(alert: Alert, deps: AlertDeps): Promise<boolean> {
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
