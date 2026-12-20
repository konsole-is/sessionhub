import { useCallback, useLayoutEffect, type RefObject } from 'react';
import { Icon } from '../../components/Icon.tsx';
import { MicButton } from './MicButton.tsx';
import { SpeechOverlay } from './SpeechOverlay.tsx';
import { useSpeech } from './useSpeech.tsx';
import styles from './Speech.module.css';

/** Inserts speech at the draft's current selection, preserving edits made during transcription. */
export function DraftSpeech({
  field,
  cancelClassName,
  disabled = false,
  onBusy,
}: {
  cancelClassName?: string;
  disabled?: boolean;
  onBusy?: (busy: boolean) => void;
  field: RefObject<HTMLTextAreaElement | null>;
}) {
  const speech = useSpeech();
  const insert = useCallback((text: string) => insertText(field, text), [field]);
  const cancel = speech?.cancelDraft;
  useLayoutEffect(() => () => cancel?.(insert), [cancel, insert]);
  useLayoutEffect(() => {
    if (speech?.target === insert && field.current?.closest('[hidden]')) cancel?.(insert);
  });
  const busy =
    speech?.target === insert && speech.view.phase !== 'idle' && speech.view.phase !== 'error';
  useLayoutEffect(() => {
    if (!busy) return;
    onBusy?.(true);
    const composer = field.current?.closest<HTMLElement>('[data-composer]');
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        cancel?.(insert);
      }
    };
    composer?.addEventListener('keydown', escape);
    return () => {
      composer?.removeEventListener('keydown', escape);
      onBusy?.(false);
    };
  }, [busy, onBusy, cancel, insert, field]);
  if (!speech) return null;
  return (
    <span className={styles.draftControls}>
      {busy && (
        <button
          type="button"
          className={cancelClassName}
          aria-label="Cancel dictation"
          onClick={() => cancel?.(insert)}
        >
          <Icon name="close" size={14} />
        </button>
      )}
      <SpeechOverlay target={insert} />
      <MicButton disabled={disabled} target={insert} />
    </span>
  );
}

function insertText(field: RefObject<HTMLTextAreaElement | null>, text: string) {
  const input = field.current;
  if (!input?.isConnected || input.closest('[hidden]')) return;
  const before = input.value.slice(0, input.selectionStart);
  const after = input.value.slice(input.selectionEnd);
  const prefix = /\S$/.test(before) ? ' ' : '';
  const suffix = /^[^\s.,!?;:]/.test(after) ? ' ' : '';
  input.setRangeText(prefix + text + suffix, input.selectionStart, input.selectionEnd, 'end');
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
