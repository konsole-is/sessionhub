/** What MinimizeToPanel does to the windows. */
export interface PanelActions {
  /** Shows the floating panel without focus, and opens it when it is closed. */
  showPanel(): void;
  /** Hides the panel. A minimized panel closes, because a window manager may not show it again. */
  hidePanel(): void;
  panelShown(): boolean;
  /**
   * Gives the app a minimized main window in the taskbar: opens the main window
   * minimized when it is closed. Returns true when this minimized a window, which then
   * reports a minimize of its own.
   */
  minimizeMain(): boolean;
}

/**
 * Minimizing the main window shows the floating panel, and restoring the main window
 * hides the panel again. Minimizing the panel hides it and leaves the app minimized in
 * the taskbar. A panel that the owner opened stays when the main window restores.
 */
export class MinimizeToPanel {
  private shownForMinimize = false;
  private ownMinimize = false;

  private readonly actions: PanelActions;
  private readonly enabled: () => boolean;

  /** `enabled` reads the `panelOnMinimize` setting. */
  constructor(actions: PanelActions, enabled: () => boolean) {
    this.actions = actions;
    this.enabled = enabled;
  }

  mainMinimized(): void {
    if (this.ownMinimize) {
      this.ownMinimize = false;
      return;
    }
    if (!this.enabled() || this.actions.panelShown()) return;
    this.actions.showPanel();
    this.shownForMinimize = true;
  }

  mainRestored(): void {
    this.ownMinimize = false;
    if (!this.shownForMinimize) return;
    this.shownForMinimize = false;
    this.actions.hidePanel();
  }

  panelMinimized(): void {
    this.shownForMinimize = false;
    // The main window goes to the taskbar first: the app ends when its last window closes.
    this.ownMinimize = this.actions.minimizeMain();
    this.actions.hidePanel();
  }
}
