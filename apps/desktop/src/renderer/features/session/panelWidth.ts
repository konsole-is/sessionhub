import { createContext, useContext, useLayoutEffect, useState, type RefObject } from 'react';
import { moveHandle, useSavedSizes } from '../terminal/sizes.ts';

export const DEFAULT_PANEL_WIDTH = 400;

export const usePanelWidths = () => useSavedSizes('sessionhub.shellStripWidths', 2, []);
export const PanelWidths = createContext<ReturnType<typeof usePanelWidths> | null>(null);

export function usePanelWidth(layout: RefObject<HTMLElement | null>) {
  const local = usePanelWidths();
  const [saved, save] = useContext(PanelWidths) ?? local;
  const [total, setTotal] = useState(0);
  useLayoutEffect(() => {
    const element = layout.current;
    if (!element || saved.length) return;
    const measure = () => setTotal(element.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [layout, saved.length]);

  // A drag saves a proportion. Until the first drag, keep enough space for the five Git filters.
  const fraction = total ? Math.min(DEFAULT_PANEL_WIDTH / total, 0.5) : 0.4;
  const widths = saved.length ? saved : [1 - fraction, fraction];
  return {
    widths,
    moveWidth(start: number[], delta: number) {
      const current = layout.current?.clientWidth ?? 0;
      if (current > 0) save(moveHandle(start, 0, delta, current, 160));
    },
    resetWidth: () => save([]),
  };
}
