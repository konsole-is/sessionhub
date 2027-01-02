import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type { Move, Zone } from './focus-map.ts';

interface Entry {
  ref: RefObject<HTMLElement | null>;
  focus: RefObject<(() => boolean | void) | undefined>;
}

/** The zones on the screen, for the keys that move the focus between them. */
export interface ZoneRegistry {
  register(zone: Zone, entry: Entry): () => void;
  /** Puts the focus in a zone. False when the zone is not on the screen or has nothing to focus. */
  focusZone(zone: Zone): boolean;
  /** Whether a zone is on the screen, also in a hidden tab. */
  has(zone: Zone): boolean;
  /** The element of a zone, or null when the zone is not on the screen. */
  elementOf(zone: Zone): HTMLElement | null;
  /** The innermost zone that holds an element, or null. */
  zoneOf(element: Element | null): Zone | null;
  /**
   * Moves the focus to the next (1) or the previous (-1) button of a zone. False when the
   * focus is on the last button in that direction, or not on a button of the zone.
   */
  stepItem(zone: Zone, step: 1 | -1): boolean;
  /** The number of shell rows on the screen, each a zone. */
  shellRowCount(): number;
  /** The shell row that last held the focus, or null when none did or that row is gone. */
  lastShellRow(): number | null;
}

const ZoneContext = createContext<ZoneRegistry | null>(null);
export const FocusZonesProvider = ZoneContext.Provider;

/** The zones of the window, or null outside a FocusZonesProvider. */
export const useZones = () => useContext(ZoneContext);

const keyOf = (zone: Zone) => ('row' in zone ? `${zone.kind}:${zone.row}` : zone.kind);

const focusable =
  'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

// A zone without a focus function of its own focuses its current item: the selected session
// or tab, else its first control.
function focusFirst(element: HTMLElement): boolean {
  const target =
    element.querySelector<HTMLElement>('[aria-current="true"], [aria-selected="true"]') ??
    [...element.querySelectorAll<HTMLElement>(focusable)].find((item) => !item.closest('[hidden]'));
  target?.focus();
  return !!target;
}

/**
 * Focuses the first focusable control of an element, in the order of the page, outside `skip`.
 * False when it has none.
 */
export function focusFirstInOrder(element: HTMLElement | null, skip?: Element): boolean {
  const target = [...(element?.querySelectorAll<HTMLElement>(focusable) ?? [])].find(
    (item) => item.tabIndex >= 0 && !item.closest('[hidden]') && !skip?.contains(item),
  );
  target?.focus();
  return !!target;
}

/**
 * Focuses the main scroller of a tab, the element inside it with `data-main-scroller`, so the
 * keys that scroll start there. False when it has none.
 */
export function focusMainScroller(element: HTMLElement | null): boolean {
  const scroller = element?.querySelector<HTMLElement>('[data-main-scroller]');
  scroller?.focus();
  return !!scroller;
}

let waitingForScroller: MutationObserver | null = null;

/**
 * Focuses the main scroller of a tab, or, while the tab still loads, takes the focus off the
 * control that has it and focuses the scroller once it shows. The wait ends when the focus
 * moves elsewhere, and on the next call.
 */
export function focusMainScrollerWhenReady(element: HTMLElement | null) {
  waitingForScroller?.disconnect();
  waitingForScroller = null;
  if (!element || focusMainScroller(element)) return;
  // The control with the focus can be a terminal in a tab that is now hidden.
  (document.activeElement as HTMLElement | null)?.blur();
  const observer = new MutationObserver(() => {
    if (document.activeElement === document.body && !focusMainScroller(element)) return;
    observer.disconnect();
  });
  observer.observe(element, { childList: true, subtree: true });
  waitingForScroller = observer;
}

const items = (element: HTMLElement) =>
  [...element.querySelectorAll<HTMLElement>('button:not([role="menuitem"])')].filter(
    (item) => !item.closest('[hidden]'),
  );

const nonNavigation = new WeakSet<KeyboardEvent>();

/** Call when a control consumes a key without navigating. */
export function ignoreFocusKey(event: KeyboardEvent) {
  nonNavigation.add(event);
}

function navigates(event: KeyboardEvent, moving = false) {
  if (nonNavigation.has(event)) return false;
  const { key, target } = event;
  if (event.defaultPrevented) return true;
  if (key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) return true;
  if (moving) {
    if (event.eventPhase !== Event.NONE || key === 'Tab') return true;
    if (target instanceof HTMLSelectElement || target instanceof HTMLOptionElement) return true;
    if (target instanceof HTMLInputElement && target.type === 'radio' && key.startsWith('Arrow'))
      return true;
  }
  if (target instanceof HTMLButtonElement) return key === 'Enter' || key === ' ';
  if (target instanceof HTMLAnchorElement) return key === 'Enter';
  return key === 'Enter' && target instanceof HTMLInputElement && !!target.form;
}

/**
 * When the keyboard moves focus, the registry marks the innermost zone with
 * `data-zone-focused` for the focus ring. A pointer press hides the ring even if focus stays put.
 */
export function useZoneRegistry(): ZoneRegistry {
  const entries = useRef(new Map<string, { zone: Zone; entry: Entry }>());
  // The element, because the number of a row changes when a row above it goes away.
  const lastShell = useRef<HTMLElement | null>(null);
  const registry = useMemo<ZoneRegistry>(() => {
    const matching = (element: Element | null) => {
      let best: { zone: Zone; element: HTMLElement } | null = null;
      if (!element) return best;
      for (const { zone, entry } of entries.current.values()) {
        const zoneElement = entry.ref.current;
        if (!zoneElement?.contains(element)) continue;
        if (!best || best.element.contains(zoneElement)) best = { zone, element: zoneElement };
      }
      return best;
    };
    return {
      register(zone, entry) {
        const key = keyOf(zone);
        const value = { zone, entry };
        entries.current.set(key, value);
        return () => {
          if (entries.current.get(key) === value) entries.current.delete(key);
        };
      },
      focusZone(zone) {
        const entry = entries.current.get(keyOf(zone))?.entry;
        const element = entry?.ref.current;
        if (!entry || !element) return false;
        if (!entry.focus.current) return focusFirst(element);
        return entry.focus.current() !== false;
      },
      has: (zone) => !!entries.current.get(keyOf(zone))?.entry.ref.current,
      elementOf: (zone) => entries.current.get(keyOf(zone))?.entry.ref.current ?? null,
      zoneOf: (element) => matching(element)?.zone ?? null,
      stepItem(zone, step) {
        const element = entries.current.get(keyOf(zone))?.entry.ref.current;
        if (!element) return false;
        const list = items(element);
        const index = list.indexOf(document.activeElement as HTMLElement);
        const next = index === -1 ? undefined : list[index + step];
        next?.focus();
        return !!next;
      },
      shellRowCount: () =>
        [...entries.current.values()].filter(({ zone }) => zone.kind === 'shell').length,
      lastShellRow: () => {
        for (const { zone, entry } of entries.current.values())
          if (zone.kind === 'shell' && entry.ref.current && entry.ref.current === lastShell.current)
            return zone.row;
        return null;
      },
    };
  }, []);

  // The session switcher stops Ctrl+Tab in a window capture listener it adds in useEffect.
  useLayoutEffect(() => {
    let keyboard = false;
    let pressed: KeyboardEvent | null = null;
    let marked: HTMLElement | null = null;
    const mark = (element: HTMLElement | null) => {
      if (marked === element) return;
      marked?.removeAttribute('data-zone-focused');
      element?.setAttribute('data-zone-focused', '');
      marked = element;
    };
    const finishKey = () => {
      // The session switcher consumes the key but opens the session on release of a modifier.
      if (pressed && navigates(pressed)) keyboard = true;
      pressed = null;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      finishKey();
      if (!keyboard && !event.isComposing) pressed = event;
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (pressed?.code === event.code) finishKey();
    };
    const hideRing = () => {
      pressed = null;
      keyboard = false;
      mark(null);
    };
    const find = (target: Element | null) => {
      if (pressed && navigates(pressed, true)) keyboard = true;
      if (!keyboard || !target) return null;
      const zone = registry.zoneOf(target);
      return zone ? registry.elementOf(zone) : null;
    };
    const onFocusIn = (event: FocusEvent) => mark(find(event.target as Element));
    // On the way out, because a terminal can take the focus before its row registers.
    const onFocusOut = (event: FocusEvent) => {
      const left = registry.zoneOf(event.target as Element);
      if (left?.kind === 'shell' || left?.kind === 'shellBar')
        lastShell.current = registry.elementOf({ kind: 'shell', row: left.row });
      mark(find(event.relatedTarget as Element | null));
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('pointerdown', hideRing, true);
    window.addEventListener('blur', hideRing);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('pointerdown', hideRing, true);
      window.removeEventListener('blur', hideRing);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      hideRing();
    };
  }, [registry]);

  return registry;
}

/**
 * Makes the element of ref the zone given, while the component is mounted. A zone that is null
 * registers nothing. A focus that returns false found nothing to focus. A zone without focus
 * focuses its selected item, else its first control.
 */
export function useFocusZone(
  zone: Zone | null,
  ref: RefObject<HTMLElement | null>,
  focus?: () => boolean | void,
) {
  const registry = useZones();
  const focusRef = useRef(focus);
  useEffect(() => {
    focusRef.current = focus;
  });
  const key = zone && keyOf(zone);
  useEffect(() => {
    if (!registry || !zone) return;
    return registry.register(zone, { ref, focus: focusRef });
    // The key names the zone, so a new object for the same zone does not register again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registry, key, ref]);
}

const MOVE_EVENT = 'sessionhub:move';

/**
 * Offers a move of the focus, Shift and an arrow, to the part of the window that holds the
 * focus, before the move goes to another zone. Returns true when a part took it.
 */
export function claimMove(target: Element, move: Move): boolean {
  const event = new CustomEvent<Move>(MOVE_EVENT, {
    detail: move,
    bubbles: true,
    cancelable: true,
  });
  return !target.dispatchEvent(event);
}

/**
 * Lets the element of ref take the moves of the focus that start inside it. The handler returns
 * true when it took the move; a move it leaves goes to the next zone. A move that an element
 * inside it already took does not reach the handler.
 */
export function useOwnMoves(
  ref: RefObject<HTMLElement | null>,
  handler: (move: Move, target: HTMLElement) => boolean,
) {
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });
  const element = useRefElement(ref);
  useEffect(() => {
    if (!element) return;
    const onMove = (event: Event) => {
      const { detail } = event as CustomEvent<Move>;
      if (event.defaultPrevented) return;
      if (event.target instanceof HTMLElement && handlerRef.current(detail, event.target))
        event.preventDefault();
    };
    element.addEventListener(MOVE_EVENT, onMove);
    return () => element.removeEventListener(MOVE_EVENT, onMove);
  }, [element]);
}

/**
 * The element of ref after each render, so an effect can depend on it. A component that
 * renders its element only once its data loads gets it on that render.
 */
export function useRefElement<T extends HTMLElement>(ref: RefObject<T | null>): T | null {
  const [element, setElement] = useState<T | null>(null);
  // It runs after every render on purpose, and sets the state only when the element changed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (ref.current !== element) setElement(ref.current);
  });
  return element;
}
