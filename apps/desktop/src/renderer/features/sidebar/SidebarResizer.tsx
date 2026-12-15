import { WidthResizer, useStoredWidth, type WidthBounds } from '../../components/WidthResizer.tsx';

export const SIDEBAR_WIDTH: WidthBounds = { min: 200, max: 520, default: 280 };

/** Remembers the width of the sidebar for the next start. */
const WIDTH_KEY = 'sessionhub.sidebarWidth';

/** The width of the sidebar and a setter that saves it; the saved width, or the default. */
export function useSidebarWidth(): [number, (width: number) => void] {
  return useStoredWidth(WIDTH_KEY, SIDEBAR_WIDTH);
}

/** The handle on the right edge of the sidebar. */
export function SidebarResizer({
  width,
  onWidth,
}: {
  width: number;
  onWidth: (width: number) => void;
}) {
  return (
    <WidthResizer label="Sidebar width" width={width} bounds={SIDEBAR_WIDTH} onWidth={onWidth} />
  );
}
