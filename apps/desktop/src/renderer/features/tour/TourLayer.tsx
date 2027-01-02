import { useEffect, useId, useLayoutEffect, useRef, useState, type WheelEvent } from 'react';
import { Button } from '../../components/Button.tsx';
import { isTextField } from '../../shortcuts.ts';
import { placeCard, type Box } from './place-card.ts';
import type { TourAction, TourStop } from './tour.ts';
import styles from './TourLayer.module.css';

/** How long a stop waits for its element before the card shows without a highlight. */
const SEARCH_MS = 2_000;

const focusable =
  'a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]';

const guarded = ['pointerdown', 'mousedown', 'click', 'dblclick', 'contextmenu'] as const;

const element = (name: string | undefined) =>
  name === undefined
    ? null
    : ([...document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)].find(
        (found) => !found.closest('[hidden]'),
      ) ?? null);

interface View {
  state: 'searching' | 'shown' | 'missing';
  area: Box;
  target: Box | null;
  /** The corners of the target, which its highlight follows. */
  radius: string;
  live: Box | null;
  card: Pick<Box, 'left' | 'top'>;
}

/** The part of `found`, with its open popup, that shows in `area`, or null when none of it does. */
function boxOf(found: HTMLElement, area: Box): Box | null {
  const popup = found.querySelector('[data-tour-popup]');
  const rects = [found, ...(popup ? [popup] : [])].map((part) => part.getBoundingClientRect());
  const left = Math.max(area.left, Math.min(...rects.map((rect) => rect.left)));
  const top = Math.max(area.top, Math.min(...rects.map((rect) => rect.top)));
  const right = Math.max(...rects.map((rect) => rect.right));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));
  const width = Math.min(area.left + area.width, right) - left;
  const height = Math.min(area.top + area.height, bottom) - top;
  return width > 0 && height > 0 ? { left, top, width, height } : null;
}

function measure(stop: TourStop, card: HTMLElement, waited: number): View {
  const top = document.querySelector('[data-title-bar]')?.getBoundingClientRect().bottom ?? 0;
  const area = { left: 0, top, width: window.innerWidth, height: window.innerHeight - top };
  const found = element(stop.target);
  const live = element(stop.live);
  const target = found && boxOf(found, area);
  return {
    state: target ? 'shown' : waited < SEARCH_MS ? 'searching' : 'missing',
    area,
    target,
    radius: found ? getComputedStyle(found).borderRadius : '',
    live: live && boxOf(live, area),
    card: placeCard(
      target,
      { width: card.offsetWidth, height: card.offsetHeight },
      area,
      stop.corner,
    ),
  };
}

/** Scrolls what is under the pointer in `target`, because the shield takes the wheel. */
function scrollUnder(target: HTMLElement | null, event: WheelEvent<HTMLElement>) {
  let under: Element | null | undefined = document
    .elementsFromPoint(event.clientX, event.clientY)
    .find((found) => target?.contains(found));
  while (under && target?.contains(under)) {
    const scrolls = /auto|scroll/.test(getComputedStyle(under).overflowY);
    if (scrolls && under.scrollHeight > under.clientHeight) {
      under.scrollTop += event.deltaY;
      return;
    }
    under = under.parentElement;
  }
}

/** Covers `area` except `hole`. A part that a clip path cuts away takes no pointer events. */
function clipAround(area: Box, hole: Box | null): string | undefined {
  if (!hole) return undefined;
  const [left, top] = [hole.left - area.left, hole.top - area.top];
  const [right, bottom] = [left + hole.width, top + hole.height];
  const points = [
    [0, 0],
    [0, area.height],
    [left, area.height],
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
    [left, area.height],
    [area.width, area.height],
    [area.width, 0],
  ];
  return `polygon(${points.map(([x, y]) => `${x}px ${y}px`).join(', ')})`;
}

/**
 * The card of one stop of a tour, over the app. Only the card, the `live` element of the stop and
 * the title bar take clicks and keys. `onLeave` gets the action of the stop that the user
 * chose, or null for the way back to the sessions of the user.
 */
export function TourLayer({
  stops,
  index,
  onIndex,
  onLeave,
}: {
  stops: TourStop[];
  index: number;
  onIndex: (index: number) => void;
  onLeave: (action: TourAction | null) => void;
}) {
  const stop = stops[index]!;
  const last = index === stops.length - 1;
  const id = useId();
  const card = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View | null>(null);

  const go = {
    next: () => (last ? onLeave(null) : onIndex(index + 1)),
    back: () => {
      if (index > 0) onIndex(index - 1);
    },
    leave: () => onLeave(null),
  };
  const latest = useRef({ go, stop });
  useLayoutEffect(() => {
    latest.current = { go, stop };
  });

  // A frame loop follows the element through a late load, a scroll, a resize and a new layout.
  useLayoutEffect(() => {
    const start = performance.now();
    let frame = 0;
    let before = '';
    let height: number | undefined;
    const look = () => {
      const found = element(stop.target);
      const now = found?.getBoundingClientRect().height;
      // A list grows when its data loads, so the element can leave the view again.
      if (now !== height) found?.scrollIntoView?.({ block: 'nearest' });
      height = now;
      const next = measure(stop, card.current!, performance.now() - start);
      const text = JSON.stringify(next);
      if (text !== before) setView(next);
      before = text;
      frame = requestAnimationFrame(look);
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, [stop]);

  useEffect(() => card.current!.focus(), [stop]);

  useEffect(() => {
    const live = () => element(latest.current.stop.live);
    const allowed = (target: EventTarget | null) =>
      target instanceof Element &&
      (card.current!.contains(target) ||
        (live()?.contains(target) &&
          (!latest.current.stop.liveParts ||
            latest.current.stop.liveParts.some((name) =>
              target.closest(`[data-tour="${name}"]`),
            ))) ||
        !!target.closest('[data-title-bar]'));
    const block = (event: Event) => {
      if (allowed(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onFocus = (event: FocusEvent) => {
      if (!allowed(event.target)) card.current!.focus();
    };
    const moveTab = (backwards: boolean) => {
      const controls = [card.current, live()].flatMap((part) =>
        part
          ? [...part.querySelectorAll<HTMLElement>(focusable)].filter(
              (control) =>
                control.tabIndex >= 0 && !control.closest('[hidden], [inert]') && allowed(control),
            )
          : [],
      );
      const at = controls.indexOf(document.activeElement as HTMLElement);
      const next = backwards ? (at <= 0 ? controls.length : at) - 1 : (at + 1) % controls.length;
      controls[next]?.focus();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
      const { key, target } = event;
      const { go } = latest.current;
      if (key === 'Tab') moveTab(event.shiftKey);
      else if (allowed(target) && isTextField(target)) return;
      else if (key === 'ArrowRight') go.next();
      else if (key === 'ArrowLeft') go.back();
      else if (key === 'Escape') go.leave();
      else if (key === 'Enter' && !(target as Element).closest?.('button, a[href]')) go.next();
      else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    for (const name of guarded) window.addEventListener(name, block, true);
    window.addEventListener('focusin', onFocus, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      for (const name of guarded) window.removeEventListener(name, block, true);
      window.removeEventListener('focusin', onFocus, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  return (
    <div className={styles.layer} data-tour-layer={view?.state ?? 'searching'}>
      {view && (
        <div className={styles.area} style={view.area}>
          <div
            data-tour-shield
            className={styles.shield}
            style={{ clipPath: clipAround(view.area, view.live) }}
            onWheel={(event) => scrollUnder(element(stop.target), event)}
          />
          <div
            className={view.target ? styles.light : styles.dark}
            style={
              view.target
                ? {
                    ...view.target,
                    borderRadius: view.radius,
                    left: view.target.left - view.area.left,
                    top: view.target.top - view.area.top,
                  }
                : undefined
            }
          />
        </div>
      )}
      <p className={styles.notice}>Demo data. Nothing here is real.</p>
      <div
        ref={card}
        data-section="dialogs"
        role="dialog"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-text`}
        tabIndex={-1}
        className={styles.card}
        style={view?.card}
      >
        <p className={styles.count}>
          {index + 1} of {stops.length}
        </p>
        <h2 id={`${id}-title`} className={styles.title}>
          {stop.title}
        </h2>
        <div id={`${id}-text`} className={styles.text}>
          <p>{stop.text}</p>
          {stop.legend && (
            <ul className={styles.legend}>
              {stop.legend.map(({ mark, label, text }) => (
                <li key={label}>
                  <span className={styles.mark} aria-hidden>
                    {mark}
                  </span>
                  <span className={styles.label}>{label}</span> <span>{text}</span>
                </li>
              ))}
            </ul>
          )}
          {stop.tryIt && <p className={styles.tryIt}>{stop.tryIt}</p>}
        </div>
        {stop.action && (
          <Button className={styles.action} onClick={() => onLeave(stop.action!)}>
            {stop.action.label}
          </Button>
        )}
        <div className={styles.buttons}>
          {!last && (
            <Button variant="ghost" className={styles.leave} onClick={go.leave}>
              Leave tour
            </Button>
          )}
          {index > 0 && <Button onClick={go.back}>Back</Button>}
          <Button variant="primary" onClick={go.next}>
            {last ? 'Back to sessionhub' : 'Next'}
          </Button>
        </div>
      </div>
    </div>
  );
}
