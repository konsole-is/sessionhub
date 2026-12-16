import { IconButton } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import { useSpeech, type SpeechView } from './useSpeech.tsx';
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

/**
 * The microphone button of the agent terminal of the session called sessionId. A click starts
 * listening, and the next click stops it. It shows the state of a run of that session only.
 */
export function MicButton({ sessionId }: { sessionId: string }) {
  const speech = useSpeech();
  const shortcut = useShortcuts().label('pushToTalk');
  if (!speech) return null;
  const state = speech.sessionId === sessionId ? buttonState(speech.view) : 'idle';
  const open = state === 'listening' || state === 'downloading';
  const label = open ? 'Stop listening' : 'Start listening';
  return (
    <IconButton
      label={label}
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-pressed={open}
      data-state={state}
      className={styles.mic}
      // The focus stays in the terminal, so Enter sends the prompt and does not click again.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void speech.talk({ kind: 'click' }, sessionId)}
    >
      <Icon name="mic" size={14} />
    </IconButton>
  );
}
