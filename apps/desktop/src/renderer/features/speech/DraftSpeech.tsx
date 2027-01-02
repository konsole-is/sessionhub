import { useCallback, useEffect, useLayoutEffect, type RefObject } from 'react';
import { Icon } from '../../components/Icon.tsx';
import { ignoreFocusKey } from '../../keys/FocusZones.tsx';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import { MicButton } from './MicButton.tsx';
import { isTalkKey } from './push-to-talk.ts';
import { SpeechOverlay } from './SpeechOverlay.tsx';
import { useSpeech, type SpeechController } from './useSpeech.tsx';
import styles from './Speech.module.css';

interface DraftSpeechProps {
  cancelClassName?: string;
  disabled?: boolean;
  onBusy?: (busy: boolean) => void;
  field: RefObject<HTMLTextAreaElement | null>;
}

/**
 * The microphone of a draft. A click on it, or the push-to-talk shortcut held in the field, inserts
 * speech at the draft's current selection, preserving edits made during transcription. The app
 * ends a held run on the release of the key, wherever the focus is then.
 */
export function DraftSpeech(props: DraftSpeechProps) {
  const speech = useSpeech();
  return speech && <DraftControls {...props} speech={speech} />;
}

function DraftControls({
  speech,
  field,
  cancelClassName,
  disabled = false,
  onBusy,
}: DraftSpeechProps & { speech: SpeechController }) {
  const insert = useCallback((text: string) => insertText(field, text), [field]);
  const { cancelDraft: cancel, talk } = speech;
  const { map } = useShortcuts();
  useEffect(() => {
    const input = field.current;
    if (!input) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTalkKey(event, map)) return;
      ignoreFocusKey(event);
      event.preventDefault();
      event.stopPropagation();
      if (!disabled) talk({ kind: 'keydown', repeat: event.repeat }, insert);
    };
    input.addEventListener('keydown', onKeyDown);
    return () => input.removeEventListener('keydown', onKeyDown);
  }, [disabled, field, insert, map, talk]);
  useLayoutEffect(() => () => cancel(insert), [cancel, insert]);
  useLayoutEffect(() => {
    if (speech.target === insert && field.current?.closest('[hidden]')) cancel(insert);
  });
  const busy =
    speech.target === insert && speech.view.phase !== 'idle' && speech.view.phase !== 'error';
  useLayoutEffect(() => {
    if (!busy) return;
    onBusy?.(true);
    const composer = field.current?.closest<HTMLElement>('[data-composer]');
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) {
        ignoreFocusKey(event);
        event.preventDefault();
        event.stopPropagation();
        cancel(insert);
      }
    };
    composer?.addEventListener('keydown', escape);
    return () => {
      composer?.removeEventListener('keydown', escape);
      onBusy?.(false);
    };
  }, [busy, onBusy, cancel, insert, field]);
  return (
    <span className={styles.draftControls}>
      {busy && (
        <button
          type="button"
          className={cancelClassName}
          aria-label="Cancel dictation"
          onClick={() => cancel(insert)}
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
