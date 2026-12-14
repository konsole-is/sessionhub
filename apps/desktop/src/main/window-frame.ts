import type { BrowserWindowConstructorOptions } from 'electron';

/**
 * The frame of the main window. macOS keeps its traffic lights over the app's own title
 * bar. Linux and Windows get no system frame, and the app draws the title bar and its
 * buttons.
 */
export function mainFrame(
  platform: NodeJS.Platform,
): Pick<BrowserWindowConstructorOptions, 'frame' | 'titleBarStyle'> {
  return platform === 'darwin' ? { titleBarStyle: 'hiddenInset' } : { frame: false };
}

/**
 * The frame of the floating panel on every platform: none, and a see-through background,
 * so that the page can round the corners. Without a compositor the corners show black.
 */
export const panelFrame = {
  frame: false,
  transparent: true,
  backgroundColor: '#00000000',
} satisfies BrowserWindowConstructorOptions;

/** The part of a window that toggleMaximize uses. */
export interface Maximizable {
  isMaximized(): boolean;
  maximize(): void;
  unmaximize(): void;
}

/** Restores a maximized window, and maximizes any other. */
export function toggleMaximize(window: Maximizable): void {
  if (window.isMaximized()) window.unmaximize();
  else window.maximize();
}
