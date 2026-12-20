import { useId, useLayoutEffect, useRef } from 'react';
import { Icon } from '../../components/Icon.tsx';
import { SpeechControls } from './SpeechControls.tsx';
import { useSpeech } from './useSpeech.tsx';

/** Key this component by draft. Unmounting discards any pending dictation. */
export function DraftSpeech({
  onTranscript,
  onBusy,
  cancelClassName,
}: {
  onTranscript: (text: string) => void;
  onBusy: (busy: boolean) => void;
  cancelClassName?: string;
}) {
  const draftId = useId();
  const speech = useSpeech();
  const cancel = speech?.cancel;
  const busy =
    speech?.sessionId === draftId && speech.view.phase !== 'error' && speech.view.phase !== 'idle';
  const button = useRef<HTMLButtonElement>(null);
  const transcript = useRef(onTranscript);

  useLayoutEffect(() => {
    transcript.current = onTranscript;
  }, [onTranscript]);

  useLayoutEffect(() => () => cancel?.(draftId), [cancel, draftId]);

  useLayoutEffect(() => {
    if (!busy) return;
    onBusy(true);
    const composer = button.current?.closest<HTMLElement>('[data-composer]');
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      cancel?.(draftId);
    };
    composer?.addEventListener('keydown', escape);
    return () => {
      composer?.removeEventListener('keydown', escape);
      onBusy(false);
    };
  }, [busy, cancel, draftId, onBusy]);

  if (!speech) return null;
  return (
    <>
      {busy && (
        <button
          ref={button}
          type="button"
          className={cancelClassName}
          aria-label="Cancel dictation"
          onClick={() => cancel?.(draftId)}
        >
          <Icon name="close" />
        </button>
      )}
      <SpeechControls sessionId={draftId} onTranscript={(text) => transcript.current(text)} />
    </>
  );
}
