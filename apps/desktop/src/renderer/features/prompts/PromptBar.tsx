import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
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
 * The saved prompts of the owner, in a bar under the agent terminal of the session sessionId.
 * It takes the focus when it opens. The arrows and keys 1 to 9 pick a prompt, Enter or a click
 * sends it to the agent, and Shift+Enter or a Shift+click only types it into the input box.
 * Escape closes the bar. onClose gets true when the focus goes back to the terminal, and false
 * when the focus left the bar on its own.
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

  // Set when the bar closes, so that a send that answers later does not close a newer bar.
  // StrictMode runs the cleanup and then the setup once more, so the setup must clear it.
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    bar.current?.focus();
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
      setError('The agent does not run.');
    } catch (failure) {
      setError(messageOf(failure));
    }
    sending.current = false;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const action = promptBarKey(event, index, shown.length);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action.kind === 'close') close(true);
    else if (action.kind === 'pick') setPicked(action.index);
    else void send(index, action.submit);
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
          <div className={styles.chips}>
            {shown.map((prompt, at) => (
              <button
                key={at}
                type="button"
                className={styles.chip}
                aria-pressed={at === index}
                tabIndex={-1}
                onMouseEnter={() => setPicked(at)}
                onClick={(event) => void send(at, !event.shiftKey)}
              >
                {at < 9 && <span className={styles.number}>{at + 1}</span>}
                {prompt.name}
              </button>
            ))}
          </div>
          <p className={styles.preview}>{shown[index]!.text}</p>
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
          <kbd>← →</kbd> pick
        </span>
        <span>
          <kbd>1–9</kbd> jump
        </span>
        <span>
          <kbd>Enter</kbd> send now
        </span>
        <span>
          <kbd>Shift Enter</kbd> put in the input box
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
