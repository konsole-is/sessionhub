import { createContext, useContext, useEffect, useMemo, useRef, type RefObject } from 'react';
import type { Zone } from './focus-map.ts';

interface Entry {
  ref: RefObject<HTMLElement | null>;
  focus: RefObject<(() => void) | undefined>;
}

/** The zones on the screen, for the keys that move the focus between them. */
export interface ZoneRegistry {
  register(zone: Zone, entry: Entry): () => void;
  /**
   * Puts the focus in a zone. False when the zone is not on the screen or has nothing to focus.
   */
  focusZone(zone: Zone): boolean;
  /** Whether a zone is on the screen, also in a hidden tab. */
  has(zone: Zone): boolean;
  /**
   * Puts the focus on the element of a zone itself, which needs a tabIndex. False when the zone
   * is not on the screen.
   */
  focusContainer(zone: Zone): boolean;
  /** The innermost zone that holds an element, or null. */
  zoneOf(element: Element | null): Zone | null;
  /**
   * Moves the focus to the next (1) or the previous (-1) button of a zone. False when the
   * focus is on the last button in that direction, or not on a button of the zone.
   */
  stepItem(zone: Zone, step: 1 | -1): boolean;
  /** The number of shell zones on the screen. */
  shellCount(): number;
}

const ZoneContext = createContext<ZoneRegistry | null>(null);
export const FocusZonesProvider = ZoneContext.Provider;

/** The zones of the window, or null outside a FocusZonesProvider. */
export const useZones = () => useContext(ZoneContext);

const keyOf = (zone: Zone) => (zone.kind === 'shell' ? `shell:${zone.column}` : zone.kind);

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
 * Focuses the first control of an element, in the order of the page, that is selected or
 * focusable.
 */
export function focusFirstInOrder(element: HTMLElement | null) {
  const selector = `[aria-current="true"], [aria-selected="true"], ${focusable}`;
  [...(element?.querySelectorAll<HTMLElement>(selector) ?? [])]
    .find((item) => !item.closest('[hidden]'))
    ?.focus();
}

const items = (element: HTMLElement) =>
  [...element.querySelectorAll<HTMLElement>('button:not([role="menuitem"])')].filter(
    (item) => !item.closest('[hidden]'),
  );

/**
 * Makes the registry of the zones on the screen. It marks the zone that holds the focus with a
 * `data-zone-focused` attribute, for the focus ring.
 */
export function useZoneRegistry(): ZoneRegistry {
  const entries = useRef(new Map<string, { zone: Zone; entry: Entry }>());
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
        entry.focus.current();
        return true;
      },
      has: (zone) => !!entries.current.get(keyOf(zone))?.entry.ref.current,
      focusContainer(zone) {
        const element = entries.current.get(keyOf(zone))?.entry.ref.current;
        element?.focus();
        return !!element;
      },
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
      shellCount: () =>
        [...entries.current.values()].filter(({ zone }) => zone.kind === 'shell').length,
    };
  }, []);

  useEffect(() => {
    let marked: HTMLElement | null = null;
    const mark = (element: HTMLElement | null) => {
      if (marked === element) return;
      marked?.removeAttribute('data-zone-focused');
      element?.setAttribute('data-zone-focused', '');
      marked = element;
    };
    const find = (target: Element | null) => {
      if (!target) return null;
      const zone = registry.zoneOf(target);
      return zone ? (entries.current.get(keyOf(zone))?.entry.ref.current ?? null) : null;
    };
    const onFocusIn = (event: FocusEvent) => mark(find(event.target as Element));
    const onFocusOut = (event: FocusEvent) => mark(find(event.relatedTarget as Element | null));
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      mark(null);
    };
  }, [registry]);

  return registry;
}

/**
 * Makes the element of ref the zone given, while the component is mounted. A zone that is null
 * registers nothing. A terminal passes focus, which focuses it through xterm.js; any other zone
 * focuses its selected item, else its first control.
 */
export function useFocusZone(
  zone: Zone | null,
  ref: RefObject<HTMLElement | null>,
  focus?: () => void,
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
