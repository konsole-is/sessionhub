import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from 'react';
import { Markdown } from './Markdown.tsx';
import styles from './ClampedMarkdown.module.css';

/** The fewest lines of text that a clamped text shows, also in a small window. */
const FLOOR_LINES = 4;

/** The height of the "Show more" row: its line height and top margin in ClampedMarkdown.module.css. */
const CONTROL_ROW = 22;

/** What the limit of a clamped text depends on, in pixels. */
export interface ClampLayout {
  /** The height of the scrolling column that holds the text. */
  room: number;
  /** The height of the column above the top of the text, its top padding included. */
  above: number;
  /** The height below the text that stays with it: the control row, padding and borders. */
  below: number;
  /** The height to keep visible under the text's card, such as the start of the phases. */
  reserve: number;
  /** The height of one line of the text. */
  lineHeight: number;
}

/**
 * The height that a clamped text may take: the room left in the column after what is above,
 * below and reserved, but never less than four lines.
 */
export function clampLimit({ room, above, below, reserve, lineHeight }: ClampLayout): number {
  return Math.max(FLOOR_LINES * lineHeight, room - above - below - reserve);
}

function lineHeightOf(element: Element): number {
  const style = getComputedStyle(element);
  const fontSize = parseFloat(style.fontSize) || 16;
  if (style.lineHeight.endsWith('px')) return parseFloat(style.lineHeight);
  return (parseFloat(style.lineHeight) || 1.5) * fontSize;
}

export function scrollerOf(element: Element): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

/** The height of an element from its top to the end of its first line, after the gap above it. */
function reserveOf(element: HTMLElement | null, gap: number): number {
  if (!element) return 0;
  const top = element.getBoundingClientRect().top;
  const first = element.querySelector('li') ?? element;
  return gap + first.getBoundingClientRect().top - top + lineHeightOf(first);
}

interface Clamp {
  limit: number;
  line: number;
  overflows: boolean;
}

function sameClamp(a: Clamp | null, b: Clamp): boolean {
  return a?.limit === b.limit && a.line === b.line && a.overflows === b.overflows;
}

/** Measures the text in `box` against the room in its column, or null before it renders. */
function measure(box: HTMLElement | null, reserve: HTMLElement | null): Clamp | null {
  const content = box?.firstElementChild;
  if (!box || !content) return null;
  const scroller = scrollerOf(box);
  const card = box.parentElement;
  const line = lineHeightOf(content);
  let limit = FLOOR_LINES * line;
  if (scroller && card) {
    const scrollerStyle = getComputedStyle(scroller);
    const cardStyle = getComputedStyle(card);
    limit = clampLimit({
      room: scroller.clientHeight - (parseFloat(scrollerStyle.paddingBottom) || 0),
      above:
        box.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop,
      // The control row counts also while it is hidden, so showing it never moves the limit.
      below:
        (parseFloat(cardStyle.paddingBottom) || 0) +
        (parseFloat(cardStyle.borderBottomWidth) || 0) +
        CONTROL_ROW,
      reserve: reserveOf(reserve, parseFloat(scrollerStyle.rowGap) || 0),
      lineHeight: line,
    });
  }
  return { limit, line, overflows: content.scrollHeight > limit + 1 };
}

interface ClampedMarkdownProps {
  text: string;
  className?: string;
  /**
   * The element under the text whose heading and first list row stay in view, such as the
   * phases. Without one, the text may fill the column.
   */
  reserve?: RefObject<HTMLElement | null>;
}

/**
 * Markdown that shows only as much as fits in its scrolling column, with "Show more" under it
 * when it is taller than that. The limit follows the column, so it changes when the window or
 * a panel resizes. Give it a new `key` for each text to close an opened text again.
 */
export function ClampedMarkdown({ text, className, reserve }: ClampedMarkdownProps) {
  const box = useRef<HTMLDivElement>(null);
  const [clamp, setClamp] = useState<Clamp | null>(null);
  const overflows = clamp?.overflows ?? false;
  const [open, setOpen] = useState(false);
  const id = useId();

  // The text above, such as a "Needs you" box, can change on any render of the page. An
  // unchanged measure keeps the old state, so the update after a render ends there.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- it runs after every render on purpose.
  useLayoutEffect(() => {
    const next = measure(box.current, reserve?.current ?? null);
    if (next) setClamp((old) => (sameClamp(old, next) ? old : next));
  });

  useLayoutEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const next = measure(box.current, reserve?.current ?? null);
      if (next) setClamp((old) => (sameClamp(old, next) ? old : next));
    });
    const scroller = scrollerOf(element);
    if (scroller) observer.observe(scroller);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    if (reserve?.current) observer.observe(reserve.current);
    return () => observer.disconnect();
  }, [reserve]);

  const clamped = overflows && !open;
  return (
    <>
      <div
        ref={box}
        id={id}
        className={clamped ? styles.clamped : styles.box}
        style={
          clamped && clamp
            ? ({ maxHeight: clamp.limit, '--fade': `${clamp.line}px` } as CSSProperties)
            : undefined
        }
      >
        <Markdown className={className} text={text} />
      </div>
      {overflows && (
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  );
}
