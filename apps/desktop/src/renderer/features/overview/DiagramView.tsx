import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import { flushSync } from 'react-dom';
import { bridge } from '../../api/bridge.ts';
import { Button, IconButton } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { LINK_KEY } from '../../platform.ts';
import { scrollerOf } from './ClampedMarkdown.tsx';
import styles from './DiagramView.module.css';

const MIN_SCALE = 0.1;
const MAX_SCALE = 4;
const BUTTON_STEP = 1.25;

/** How far the pointer moves before a press is a drag and not a click, in pixels. */
const DRAG_START = 4;

/** The width that Mermaid gave a drawing, or null when the drawing names none. */
function naturalWidth(svg: string): number | null {
  const width = Number(/^<svg\b[^>]*\bviewBox="\S+ \S+ (\S+) \S+"/.exec(svg)?.[1]);
  return width > 0 ? width : null;
}

/** Opens a link of a diagram in the browser, never in the app's window. */
function openLink(event: MouseEvent) {
  const link = event.target instanceof Element ? event.target.closest('a') : null;
  if (!link) return;
  event.preventDefault();
  const url = link.getAttribute('href') ?? link.getAttribute('xlink:href');
  if (url) void bridge().openUrl(url);
}

/**
 * A drawing that fits its column until the reader zooms, with the buttons, with Ctrl or Cmd and
 * the wheel, or with a pinch. A zoomed drawing scrolls in its own box, and a drag moves it.
 * Mermaid must have sanitized `svg`.
 */
export function DiagramView({ svg }: { svg: string }) {
  const box = useRef<HTMLDivElement>(null);
  /** The size of the drawing against its natural size, or null while it fits the column. */
  const [scale, setScale] = useState<number | null>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const width = naturalWidth(svg);
  const fits = scale === null;
  // React writes the drawing to the page again for each new object.
  const html = useMemo(() => ({ __html: svg }), [svg]);

  /**
   * Zooms by `factor` around the point at `x` and `y` of the box. Returns how far the point moved
   * down, in pixels: a box that still grows with the drawing cannot scroll to keep it in place.
   */
  const zoom = useCallback(
    (factor: number, x?: number, y?: number) => {
      const element = box.current;
      if (!element || !width) return 0;
      const drawn = element.querySelector('svg')?.getBoundingClientRect().width || width;
      const before = drawn / width;
      const next = Math.min(MAX_SCALE, Math.max(Math.min(MIN_SCALE, before), before * factor));
      const atX = x ?? element.clientWidth / 2;
      const atY = y ?? element.clientHeight / 2;
      const left = ((element.scrollLeft + atX) * next) / before - atX;
      const top = ((element.scrollTop + atY) * next) / before - atY;
      // The box can scroll to the new place only after the drawing has its new size.
      flushSync(() => setScale(next));
      element.scrollLeft = left;
      element.scrollTop = top;
      return top - element.scrollTop;
    },
    [width],
  );

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      // Chromium sends a pinch as a wheel turn with Ctrl.
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const place = element.getBoundingClientRect();
      const turn = Math.min(25, Math.max(-25, event.deltaY));
      const x = event.clientX - place.left;
      const y = event.clientY - place.top;
      const moved = zoom(Math.exp(-turn / 100), x, y);
      const page = scrollerOf(element);
      if (page) page.scrollTop += moved;
    };
    // React listens to the wheel passively, so its handlers cannot stop the scroll.
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [zoom]);

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    const place = element.getBoundingClientRect();
    // A press on a scrollbar lands outside the client area.
    const onScrollbar =
      event.clientX - place.left >= element.clientWidth ||
      event.clientY - place.top >= element.clientHeight;
    if (fits || onScrollbar || event.button !== 0 || event.pointerType === 'touch') return;
    const { scrollLeft: left, scrollTop: top } = element;
    drag.current = { x: event.clientX, y: event.clientY, left, top };
  };

  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    const from = drag.current;
    if (!from) return;
    const x = event.clientX - from.x;
    const y = event.clientY - from.y;
    if (!element.hasPointerCapture(event.pointerId)) {
      if (Math.hypot(x, y) < DRAG_START) return;
      // The box then also gets the click at the end of the drag, so no link opens.
      element.setPointerCapture(event.pointerId);
    }
    element.scrollLeft = from.left - x;
    element.scrollTop = from.top - y;
  };

  const endDrag = () => {
    drag.current = null;
  };

  return (
    <div className={styles.view}>
      <div
        ref={box}
        role="group"
        aria-label="Diagram"
        className={fits ? styles.diagram : `${styles.diagram} ${styles.zoomed}`}
        style={
          fits || !width ? undefined : ({ '--drawn-width': `${width * scale}px` } as CSSProperties)
        }
        tabIndex={fits ? undefined : 0}
        onClick={openLink}
        onDragStart={(event) => event.preventDefault()}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={endDrag}
        dangerouslySetInnerHTML={html}
      />
      {width && (
        <div className={styles.tools}>
          <IconButton label="Zoom out" onClick={() => zoom(1 / BUTTON_STEP)}>
            <Icon name="minimize" />
          </IconButton>
          <IconButton
            label="Zoom in"
            title={`Zoom in (${LINK_KEY} + scroll)`}
            onClick={() => zoom(BUTTON_STEP)}
          >
            <Icon name="plus" />
          </IconButton>
          <Button variant="ghost" size="sm" aria-disabled={fits} onClick={() => setScale(null)}>
            Fit
          </Button>
        </div>
      )}
    </div>
  );
}
