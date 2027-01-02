import { SharedFileContext } from './FilePage.tsx';
import {
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import styles from './Overview.module.css';

export function StepLinkRow({
  label,
  children,
  expansion,
}: {
  label: string;
  children: ReactElement[];
  expansion?: [boolean, (expanded: boolean) => void] | undefined;
}) {
  const source = useContext(SharedFileContext)?.source;
  const returning = useRef<Element | null>(null);
  const order = JSON.stringify(children.map((child) => child.key));
  const row = useRef<HTMLSpanElement>(null);
  const [limit, setLimit] = useState<number>();
  const local = useState(false);
  const [expanded, setExpanded] = expansion ?? local;
  const reveal = useEffectEvent(() => {
    if (!expanded) setExpanded(true);
  });
  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    if (source) {
      returning.current = element.contains(source) ? source : null;
      return;
    }
    const items = Array.from(element.querySelectorAll<HTMLElement>('[data-link-item]'));
    const heading = element.querySelector<HTMLElement>('[data-label]')!;
    const more = element.querySelector<HTMLElement>('[data-measure]')!;
    function measure() {
      if (!element?.clientWidth) return;
      const gap = parseFloat(getComputedStyle(element).columnGap);
      const available =
        element.getBoundingClientRect().width - heading.getBoundingClientRect().width;
      const reserve = more.getBoundingClientRect().width + gap;
      let total = 0;
      let fit = 0;
      for (const item of items) {
        total += item.getBoundingClientRect().width + gap;
        if (total + reserve <= available) fit++;
      }
      const count = total <= available ? items.length : fit;
      const target = returning.current ?? document.activeElement;
      if (target && items.slice(count).some((item) => item.contains(target))) reveal();
      returning.current = null;
      setLimit(count);
    }
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    for (const target of [element, heading, more, ...items]) observer.observe(target);
    measure();
    return () => observer.disconnect();
  }, [order, source]);
  const hidden = Math.max(0, children.length - (limit ?? children.length));
  return (
    <span ref={row} className={styles.stepLinks} role="group" aria-label={label}>
      <span data-label>{label} ·</span>
      {children.map((child, index) => (
        <span
          key={child.key}
          data-link-item
          hidden={!expanded && limit !== undefined && index >= limit}
        >
          {child}
        </span>
      ))}
      <span data-measure aria-hidden>
        Show more ({children.length})
      </span>
      <button
        hidden={hidden === 0}
        type="button"
        className={styles.more}
        data-phase-control
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? 'Show less' : 'Show more (' + hidden + ')'}
      </button>
    </span>
  );
}
