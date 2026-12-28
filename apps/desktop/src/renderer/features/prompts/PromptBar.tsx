import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from 'react';
import { request } from '../../api/bridge.ts';
import { IconButton } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import { promptBarKey, shownPrompts, type SavedPrompt } from './prompt-bar.ts';
import styles from './Prompts.module.css';

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

/**
 * The saved prompts of the owner, in a panel that slides up over the bottom of the agent
 * terminal of the session sessionId. It takes the focus when it opens. The preview of the
 * picked prompt has a fixed height, so the panel does not change size from prompt to prompt,
 * and "Show full prompt" opens all of a long one. The arrows and keys 1 to 9 pick a prompt,
 * Enter or a click sends it to the agent, and Shift+Enter or a Shift+click only types it into
 * the input box. Escape closes the bar. onClose gets true when the focus goes back to the
 * terminal, and false when the focus left the bar on its own.
 */
export function PromptBar({
  sessionId,
  prompts,
  onClose,
  onOpenSettings,
}: {
  sessionId: string;
  prompts: readonly SavedPrompt[];
  onClose: (refocus: boolean) => void;
  onOpenSettings: () => void;
}) {
  const shown = shownPrompts(prompts);
  const [picked, setPicked] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // A ref, because a second Enter can come before React renders the busy state.
  const sending = useRef(false);
  const bar = useRef<HTMLDivElement>(null);
  const index = Math.min(picked, Math.max(shown.length - 1, 0));
  const preview = useRef<HTMLParagraphElement>(null);
  const [full, setFull] = useState(false);
  const [cut, setCut] = useState(false);
  const text = shown[index]?.text ?? '';

  // The button shows only when the fixed height cuts the picked prompt. A new width of the
  // column wraps the text again, so the observer measures it again. A hidden button loses
  // the focus, and the bar closes when the focus leaves it, so the bar takes the focus back
  // when the button hides while it has the focus.
  const more = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = preview.current;
    if (!element || full) return setCut(false);
    // The open box scrolls, and the closed box keeps that scroll, so it starts at the top again.
    element.scrollTop = 0;
    const measure = () => {
      const next = element.scrollHeight > element.clientHeight + 1;
      setCut(next);
      if (!next && document.activeElement === more.current) {
        bar.current?.focus({ preventScroll: true });
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, full]);

  // A long list scrolls in the bar, so the bar scrolls to a prompt that a key picks. It moves
  // only the bar: a scroll of the column would move the terminal under it.
  const chips = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = bar.current;
    const chip = chips.current?.children[index];
    if (!box || !chip) return;
    const outer = box.getBoundingClientRect();
    const inner = chip.getBoundingClientRect();
    if (inner.top < outer.top) box.scrollTop -= outer.top - inner.top;
    else if (inner.bottom > outer.bottom) box.scrollTop += inner.bottom - outer.bottom;
  }, [index]);

  // Set when the bar closes, so that a send that answers later does not close a newer bar.
  // StrictMode runs the cleanup and then the setup once more, so the setup must clear it.
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    // The bar starts its slide below the column, and a plain focus scrolls the column to it.
    bar.current?.focus({ preventScroll: true });
    return () => {
      closed.current = true;
    };
  }, []);
  const close = (refocus: boolean) => {
    if (closed.current) return;
    closed.current = true;
    onClose(refocus);
  };

  const send = async (at: number, submit: boolean) => {
    const prompt = shown[at];
    if (!prompt || sending.current) return;
    sending.current = true;
    setError(null);
    try {
      const sent = await request('sessions.sendPrompt', { sessionId, text: prompt.text, submit });
      // The bar stays locked after a send, until it closes.
      if (sent) return close(true);
      setError(
        submit
          ? 'Could not send the prompt. Check the terminal for a permission request. Review your draft before trying again.'
          : 'Could not insert the prompt. Check the terminal for a permission request before trying again.',
      );
    } catch (failure) {
      setError(messageOf(failure));
    }
    sending.current = false;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // Enter on "Show full prompt" presses that button, and does not send the picked prompt.
    if (event.key === 'Enter' && event.target === more.current) return;
    const action = promptBarKey(event, index, shown.length);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action.kind === 'close') close(true);
    else if (action.kind === 'pick') {
      setPicked(action.index);
      setFull(false);
    } else void send(index, action.submit);
  };

  // A click in the terminal or elsewhere moves the focus out, and the bar closes.
  const onBlur = (event: FocusEvent) => {
    if (!bar.current?.contains(event.relatedTarget as Node | null)) close(false);
  };

  return (
    <div
      ref={bar}
      role="group"
      aria-label="Saved prompts"
      tabIndex={-1}
      className={styles.bar}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
    >
      {shown.length > 0 ? (
        <>
          <div ref={chips} className={styles.chips}>
            {shown.map((prompt, at) => (
              <button
                key={at}
                type="button"
                className={styles.chip}
                aria-pressed={at === index}
                tabIndex={-1}
                onMouseEnter={() => {
                  if (at === index) return;
                  setPicked(at);
                  setFull(false);
                }}
                onClick={(event) => void send(at, !event.shiftKey)}
              >
                {at < 9 && <span className={styles.number}>{at + 1}</span>}
                {prompt.name}
              </button>
            ))}
          </div>
          <div className={styles.previewBox}>
            <p
              ref={preview}
              className={styles.preview}
              data-full={full || undefined}
              data-cut={cut || undefined}
            >
              {text}
            </p>
            {/* The row stays when the button hides, so the panel keeps its height. */}
            <button
              ref={more}
              type="button"
              className={styles.more}
              hidden={!cut && !full}
              aria-expanded={full}
              onClick={() => setFull(!full)}
            >
              {full ? 'Show less' : 'Show full prompt'}
            </button>
          </div>
        </>
      ) : (
        <p className={styles.empty}>
          No saved prompts yet.{' '}
          <button type="button" className={styles.link} onClick={onOpenSettings}>
            Add them in Settings
          </button>
        </p>
      )}
      <ErrorText error={error} />
      <p className={styles.keys} aria-hidden="true">
        <span>
          <kbd>←</kbd>
          <kbd>→</kbd> pick
        </span>
        <span>
          <kbd>1–9</kbd> jump
        </span>
        <span>
          <kbd>Enter</kbd> send now
        </span>
        <span>
          <kbd>Shift</kbd>
          <kbd>Enter</kbd> put in the input box
        </span>
        <span>
          <kbd>Esc</kbd> close
        </span>
      </p>
    </div>
  );
}

/** The button in the agent terminal header that opens and closes the prompt bar. */
export function PromptButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const shortcut = useShortcuts().label('prompts');
  return (
    <IconButton
      label="Saved prompts"
      title={shortcut ? `Saved prompts (${shortcut})` : 'Saved prompts'}
      aria-pressed={open}
      className={styles.toggle}
      // The focus stays where it is, so a click on an open bar's button does not close it first.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onToggle}
    >
      <Icon name="list" size={14} />
    </IconButton>
  );
}
