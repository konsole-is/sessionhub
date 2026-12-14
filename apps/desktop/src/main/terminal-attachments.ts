/**
 * The terminals that each window attached through the shared daemon connection. The
 * daemon keeps one attachment per connection, so it detaches the terminal for every
 * pane when one pane detaches; the main process sends that detach only for the last.
 */
export class TerminalAttachments {
  /** Terminal id to the number of attaches of each window. */
  private readonly counts = new Map<string, Map<number, number>>();

  attach(terminalId: string, windowId: number): void {
    const windows = this.counts.get(terminalId) ?? new Map<number, number>();
    windows.set(windowId, (windows.get(windowId) ?? 0) + 1);
    this.counts.set(terminalId, windows);
  }

  /** Whether this detach leaves the terminal with no attach, so the daemon must detach it. */
  detach(terminalId: string, windowId: number): boolean {
    const windows = this.counts.get(terminalId);
    const count = windows?.get(windowId);
    if (!windows || !count) return !windows;
    if (count > 1) windows.set(windowId, count - 1);
    else windows.delete(windowId);
    if (windows.size > 0) return false;
    this.counts.delete(terminalId);
    return true;
  }

  /** Forgets the attaches of a closed window, and returns the terminals that no window holds now. */
  forgetWindow(windowId: number): string[] {
    const released: string[] = [];
    for (const [terminalId, windows] of this.counts) {
      if (!windows.delete(windowId) || windows.size > 0) continue;
      this.counts.delete(terminalId);
      released.push(terminalId);
    }
    return released;
  }

  /** Forgets every attach, for a new connection that has none. */
  clear(): void {
    this.counts.clear();
  }
}

/** The events of a webContents that end the page whose panes attached terminals. */
export interface PageEvents {
  on(event: 'did-navigate', listener: () => void): unknown;
  once(event: 'destroyed', listener: () => void): unknown;
}

/**
 * Calls `forget` when the page of `contents` ends: on a committed main-frame navigation,
 * a reload included, and when `contents` is destroyed. A navigation that will-navigate
 * cancels, such as a file dropped on a pane, keeps the page and does not call it.
 */
export function onPageEnd(contents: PageEvents, forget: () => void): void {
  contents.on('did-navigate', forget);
  contents.once('destroyed', forget);
}
