import { existsSync, writeFileSync } from 'node:fs';
import type { CloseNotice } from '../shared/bridge.ts';

export interface CloseActions {
  /** Whether the app ends, so that the window must close. */
  quitting(): boolean;
  /** Whether the app can go on in the tray: the setting is on, and the desktop shows the icon. */
  tray(): Promise<boolean>;
  /** The number of agents at work. */
  working(): number;
  noticeSeen(): boolean;
  /** Shows the notice, which counts as seen from then on. Returns false when the page cannot. */
  showNotice(notice: CloseNotice): boolean;
  hide(): void;
  close(): void;
}

/**
 * Decides what a close of the main window does. With a tray the window hides and the app goes
 * on, and otherwise it closes. The first close shows a notice instead, and the close that
 * follows it goes through.
 */
export class CloseWindow {
  /** The close that waits for the answer about the tray. */
  private deciding: symbol | null = null;
  private allowed = false;
  /** Whether the window closed to the tray and did not show since. */
  inTray = false;

  private readonly actions: CloseActions;

  constructor(actions: CloseActions) {
    this.actions = actions;
  }

  async closing(event: { preventDefault(): void }): Promise<void> {
    if (this.allowed || this.actions.quitting()) return;
    event.preventDefault();
    if (this.deciding) return;
    const current = Symbol();
    this.deciding = current;
    const tray = await this.actions.tray();
    if (this.deciding !== current) return;
    this.deciding = null;
    if (this.actions.quitting()) return;
    const working = this.actions.working();
    const worthTelling = tray || working > 0;
    if (worthTelling && !this.actions.noticeSeen() && this.actions.showNotice({ tray, working }))
      return;
    if (tray) {
      this.inTray = true;
      return this.actions.hide();
    }
    this.allowed = true;
    this.actions.close();
  }

  /** The owner opened the window. A close that is not decided yet no longer counts. */
  shown(): void {
    this.inTray = false;
    this.deciding = null;
  }
}

/** Remembers in `file` that a notice showed once. */
export class OnceNotice {
  seen: boolean;
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
    this.seen = existsSync(file);
  }

  mark(): void {
    this.seen = true;
    try {
      writeFileSync(this.file, '{}\n');
    } catch {
      // The notice then shows again after the next start.
    }
  }
}
