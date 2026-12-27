import { screen, type BrowserWindow, type Rectangle, type WebContents } from 'electron';

export interface Size {
  width: number;
  height: number;
}

/**
 * The size of a window for a page at `factor`, where 1 is 100%. The window grows to the size of
 * `area` at most. One that is larger already does not grow.
 */
export function zoomedSize({ width, height }: Size, factor: number, area: Size): Size {
  return {
    width: Math.min(Math.round(width * factor), Math.max(width, area.width)),
    height: Math.min(Math.round(height * factor), Math.max(height, area.height)),
  };
}

/**
 * The size at 100% of a window that is `now` large at `factor`. `last` holds the size at 100% that
 * the window had, and the size that it got for that. The screen can have limited the second one, so
 * the first one counts for each side that the owner did not resize.
 */
export function fullSize(now: Size, factor: number, last?: { full: Size; shown: Size }): Size {
  const side = (name: keyof Size) =>
    last && now[name] === last.shown[name] ? last.full[name] : Math.round(now[name] / factor);
  return { width: side('width'), height: side('height') };
}

/** Moves a window that hangs over an edge of the screen that `area` gives back onto it. */
export function onScreen({ x, y, width, height }: Rectangle, area: Rectangle): Rectangle {
  return {
    x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - height)),
    width,
    height,
  };
}

/** The bounds of a window that grows by `ratio` and stays on the screen that `area` gives. */
export function grownBounds(bounds: Rectangle, ratio: number, area: Rectangle): Rectangle {
  return onScreen({ ...bounds, ...zoomedSize(bounds, ratio, area) }, area);
}

/** The part of the screen of `window` that windows can use. */
export function workArea(window: BrowserWindow): Rectangle {
  return screen.getDisplayMatching(window.getBounds()).workArea;
}

/** The zoom of the windows of the app, in percent. `read` gives the one that the app starts with. */
export class ZoomInForce {
  private percent: number | null = null;
  private readonly read: () => number;

  constructor(read: () => number) {
    this.read = read;
  }

  get(): number {
    // Read once: the file can change before the daemon answers, and the open windows do not follow it.
    return (this.percent ??= this.read());
  }

  /** Puts `percent` in force, and returns the zoom from before. */
  change(percent: number): number {
    const before = this.get();
    this.percent = percent;
    return before;
  }
}

/**
 * Shows `page` at `percent`. The page reads the factor from the CSS variable `--zoom`, for a part
 * that must keep its size on the screen.
 */
export function zoomPage(page: WebContents, percent: number): void {
  const factor = percent / 100;
  page.setZoomFactor(factor);
  page
    .executeJavaScript(`document.documentElement.style.setProperty('--zoom', '${factor}')`)
    .catch(() => {
      // The page went away. The next one gets its zoom when it loads.
    });
}
