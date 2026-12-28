import { IconButton } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import { type SpeechTarget, useSpeech, type SpeechView } from './useSpeech.tsx';
import styles from './Speech.module.css';

type ButtonState = 'idle' | 'downloading' | 'listening' | 'transcribing';

function buttonState(view: SpeechView): ButtonState {
  switch (view.phase) {
    case 'starting':
    case 'listening':
      return 'listening';
    case 'downloading':
    case 'transcribing':
      return view.phase;
    default:
      return 'idle';
  }
}

export function MicButton({
  target,
  disabled = false,
}: {
  target: SpeechTarget;
  disabled?: boolean;
}) {
  const speech = useSpeech();
  const shortcut = useShortcuts().label('pushToTalk');
  if (!speech) return null;
  const state = speech.target === target ? buttonState(speech.view) : 'idle';
  const open = state === 'listening' || state === 'downloading';
  const busy = speech.view.phase !== 'idle' && speech.view.phase !== 'error';
  const otherDraft =
    speech.target !== target &&
    (typeof target === 'function' || typeof speech.target === 'function');
  const label = open ? 'Stop listening' : 'Start listening';
  return (
    <IconButton
      label={label}
      disabled={disabled || (busy && (otherDraft || state === 'transcribing'))}
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-pressed={open}
      data-state={state}
      className={styles.mic}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void speech.talk({ kind: 'click' }, target)}
    >
      <Icon name="mic" size={14} />
    </IconButton>
  );
}
