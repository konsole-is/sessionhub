import { useCallback, useLayoutEffect, type RefObject } from 'react';
import { MicButton } from './MicButton.tsx';
import { SpeechOverlay } from './SpeechOverlay.tsx';
import { useSpeech } from './useSpeech.tsx';
import styles from './Speech.module.css';

/** Inserts speech at the draft's current selection, preserving edits made during transcription. */
export function DraftSpeech({ field }: { field: RefObject<HTMLTextAreaElement | null> }) {
  const speech = useSpeech();
  const insert = useCallback((text: string) => insertText(field, text), [field]);
  const cancel = speech?.cancelDraft;
  useLayoutEffect(() => () => cancel?.(insert), [cancel, insert]);
  useLayoutEffect(() => {
    if (speech?.target === insert && field.current?.closest('[hidden]')) cancel?.(insert);
  });
  if (!speech) return null;
  return (
    <span className={styles.draftControls}>
      <SpeechOverlay target={insert} />
      <MicButton target={insert} />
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
