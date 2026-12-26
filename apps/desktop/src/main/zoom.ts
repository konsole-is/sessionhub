import { screen, type BrowserWindow, type Rectangle, type WebContents } from 'electron';

interface Size {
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

/** The bounds of a window that grows by `ratio` and stays on the screen that `area` gives. */
export function grownBounds(bounds: Rectangle, ratio: number, area: Rectangle): Rectangle {
  const { width, height } = zoomedSize(bounds, ratio, area);
  return {
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
    width,
    height,
  };
}

/** The part of the screen of `window` that windows can use. */
export function workArea(window: BrowserWindow): Rectangle {
  return screen.getDisplayMatching(window.getBounds()).workArea;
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
