import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Button } from '../Button.tsx';
import { Icon } from '../Icon.tsx';
import { DraftSpeech } from '../../features/speech/DraftSpeech.tsx';
import styles from './Chat.module.css';

interface ComposerProps {
  active?: boolean;
  busy?: boolean;
  label?: string;
  sendLabel?: string;
  hint?: string;
  secondaryAction?: ReactNode;
  onDictating?: (busy: boolean) => void;
  placeholder: string;
  /**
   * Resolves when the message is sent. The text stays when it rejects. An error without a
   * message shows nothing here, for a parent that shows the error itself.
   */
  onSend: (text: string) => Promise<unknown> | void;
  /** A second way to send the text, with a button of its own. `onSend` says how it ends. */
  otherSend?: { label: string; title?: string; onSend: (text: string) => Promise<unknown> | void };
  /** Lets an empty message be sent, for a review comment of a code host that speaks for itself. */
  allowEmpty?: boolean;
  /** False while the text cannot go out, for a parent that says why. */
  sendable?: boolean;
  preserveWhitespace?: boolean;
  autoFocus?: boolean;
  /**
   * Closes the field. A Close button calls it, and so does Escape while the field is empty. With
   * text, Escape leaves the field and keeps it.
   */
  onCancel?: () => void;
  onSent?: () => void;
  /** The text of the field, for a parent that sends it with a button of its own. */
  value?: string;
  /** Called on each change of the text, with `value`. */
  onChange?: (text: string) => void;
}

/** A message field that grows with its text. Enter sends, Shift+Enter adds a new line. */
export function Composer({
  placeholder,
  active = true,
  busy = false,
  label = placeholder,
  sendLabel = 'Send',
  secondaryAction,
  hint = 'Enter to send, Shift + Enter for newline',
  onDictating,
  onSend,
  otherSend,
  allowEmpty = false,
  sendable = true,
  preserveWhitespace = false,
  autoFocus = false,
  onCancel,
  onSent,
  value,
  onChange,
}: ComposerProps) {
  const [own, setOwn] = useState('');
  const text = value ?? own;
  // The text of now, read when a send that started with older text ends.
  const latest = useRef(text);
  // A parent can change `value` without typing.
  useEffect(() => {
    latest.current = text;
  }, [text]);
  const setText = (next: string) => {
    latest.current = next;
    (onChange ?? setOwn)(next);
  };
  const [submitting, setSending] = useState(false);
  const sending = busy || submitting;
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [dictating, setDictating] = useState(false);
  const busyChanged = useCallback(
    (busy: boolean) => {
      setDictating(busy);
      onDictating?.(busy);
    },
    [onDictating],
  );
  const canSend = sendable && !dictating && !sending && (allowEmpty || text.trim().length > 0);

  const send = async (perform = onSend) => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      const sent = text;
      await perform(preserveWhitespace ? sent : sent.trim());
      if (field.current && latest.current === sent) {
        setText('');
        onSent?.();
      }
    } catch (failure) {
      setError((failure as Error).message || null);
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    } else if (event.key === 'Escape' && !sending && onCancel && !text.trim()) {
      event.preventDefault();
      onCancel();
    }
  };

  return (
    <div data-composer className={styles.composer}>
      <div className={styles.field}>
        <textarea
          ref={field}
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={label}
          autoFocus={autoFocus}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className={styles.tools}>
          {active && (
            <DraftSpeech
              disabled={sending}
              cancelClassName={styles.cancel!}
              field={field}
              onBusy={busyChanged}
            />
          )}
          <button
            type="button"
            className={styles.send}
            aria-label={sendLabel}
            title={sendLabel}
            aria-disabled={!canSend}
            onClick={() => void send()}
          >
            <Icon name="send" size={14} />
          </button>
          {onCancel && (
            <button
              type="button"
              className={styles.close}
              aria-label="Close"
              disabled={sending}
              title="Close (Esc)"
              onClick={onCancel}
            >
              <Icon name="close" size={14} />
            </button>
          )}
        </div>
      </div>
      <div className={styles.hint}>
        {error ? (
          <span role="alert" className={styles.error}>
            {error}
          </span>
        ) : (
          <span>{hint}</span>
        )}
        {otherSend && (
          <Button
            variant="ghost"
            size="sm"
            title={otherSend.title}
            aria-disabled={!canSend}
            onClick={() => void send(otherSend.onSend)}
          >
            {otherSend.label}
          </Button>
        )}
        {secondaryAction}
      </div>
    </div>
  );
}
