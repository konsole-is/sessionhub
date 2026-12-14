import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Point {
  x: number;
  y: number;
}

export interface Area extends Point {
  width: number;
  height: number;
}

/** The space between the panel and the corner of the screen when no position is saved. */
export const PANEL_MARGIN = 16;

/**
 * Where the panel opens: the saved position when its top-left corner lies on one of the
 * screens, otherwise the top-left corner of the work area of the primary screen.
 */
export function panelPosition(saved: Point | null, primary: Area, screens: Area[]): Point {
  const onScreen =
    saved &&
    screens.some(
      (area) =>
        saved.x >= area.x &&
        saved.y >= area.y &&
        saved.x < area.x + area.width &&
        saved.y < area.y + area.height,
    );
  if (saved && onScreen) return saved;
  return { x: primary.x + PANEL_MARGIN, y: primary.y + PANEL_MARGIN };
}

/** The saved position in `file`, or null when there is none or the file is broken. */
export function readPanelPosition(file: string): Point | null {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8')) as Partial<Point>;
    return Number.isInteger(value.x) && Number.isInteger(value.y)
      ? { x: value.x!, y: value.y! }
      : null;
  } catch {
    return null;
  }
}

export function savePanelPosition(file: string, position: Point): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ x: position.x, y: position.y }) + '\n');
}
