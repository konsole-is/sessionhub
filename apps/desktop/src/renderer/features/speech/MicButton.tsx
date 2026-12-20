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
 * The microphone button for one draft or terminal. A click starts
 * listening, and the next click stops it. It shows the state of a run of that draft or terminal only.
 */
export function MicButton({
  sessionId,
  onTranscript,
}: {
  sessionId: string;
  onTranscript?: (text: string) => void;
}) {
  const speech = useSpeech();
  const shortcut = useShortcuts().label('pushToTalk');
  if (!speech) return null;
  const state = speech.sessionId === sessionId ? buttonState(speech.view) : 'idle';
  const open = state === 'listening' || state === 'downloading';
  const label = open ? 'Stop listening' : 'Start listening';
  return (
    <IconButton
      label={label}
      title={shortcut && !onTranscript ? `${label} (${shortcut})` : label}
      aria-pressed={open}
      data-state={state}
      className={styles.mic}
      // Keep focus in the terminal or draft so Enter still sends the prompt.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        if (onTranscript) speech.talk({ kind: 'click' }, sessionId, onTranscript);
        else speech.talk({ kind: 'click' }, sessionId);
      }}
    >
      <Icon name="mic" size={14} />
    </IconButton>
  );
}
