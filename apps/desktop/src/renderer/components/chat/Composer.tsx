import { useRef, useState, type KeyboardEvent } from 'react';
import { DraftSpeech } from '../../features/speech/DraftSpeech.tsx';
import { Icon } from '../Icon.tsx';
import styles from './Chat.module.css';

interface ComposerProps {
  placeholder: string;
  /**
   * Resolves when the message is sent. The text stays when it rejects. An error without a
   * message shows nothing here, for a parent that shows the error itself.
   */
  onSend: (text: string) => Promise<unknown> | void;
  /** Lets an empty message be sent, for a review comment of a code host that speaks for itself. */
  allowEmpty?: boolean;
  autoFocus?: boolean;
  /**
   * Closes the field. A Close button calls it, and so does Escape while the field is empty. With
   * text, Escape leaves the field and keeps it.
   */
  onCancel?: () => void;
  /** The text of the field, for a parent that sends it with a button of its own. */
  value?: string;
  /** Called on each change of the text, with `value`. */
  onChange?: (text: string) => void;
}

/** A message field that grows with its text. Enter sends, Shift+Enter adds a new line. */
export function Composer({
  placeholder,
  onSend,
  allowEmpty = false,
  autoFocus = false,
  onCancel,
  value,
  onChange,
}: ComposerProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [own, setOwn] = useState('');
  const text = value ?? own;
  // The text as typed last, read when a send that started with older text ends.
  const latest = useRef(text);
  const setText = (next: string) => {
    latest.current = next;
    (onChange ?? setOwn)(next);
  };
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canSend = !sending && (allowEmpty || text.trim().length > 0);

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      const sent = text;
      await onSend(sent.trim());
      if (latest.current === sent) setText('');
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
    } else if (event.key === 'Escape' && onCancel && !text.trim()) {
      event.preventDefault();
      onCancel();
    }
  };

  return (
    <div className={styles.composer}>
      <div className={styles.field}>
        <textarea
          ref={field}
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={placeholder}
          autoFocus={autoFocus}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <DraftSpeech field={field} />
        <button
          type="button"
          className={styles.send}
          aria-label="Send"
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
            title="Close (Esc)"
            onClick={onCancel}
          >
            <Icon name="close" size={14} />
          </button>
        )}
      </div>
      <div className={styles.hint}>
        {error ? (
          <span className={styles.error}>{error}</span>
        ) : (
          'Enter to send, Shift + Enter for newline'
        )}
      </div>
    </div>
  );
}
