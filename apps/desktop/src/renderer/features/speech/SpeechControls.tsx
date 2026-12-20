import { useShortcuts } from '../../keys/useShortcuts.ts';
import { MicButton } from './MicButton.tsx';
import { SpeechOverlay } from './SpeechOverlay.tsx';
import styles from './Speech.module.css';

/**
 * The speech box and the microphone button of the agent terminal of the session sessionId.
 * With `microphone` false, there is no microphone button, but the box still shows the errors
 * of a run.
 */
export function SpeechControls({
  sessionId,
  microphone = true,
}: {
  sessionId: string;
  microphone?: boolean;
}) {
  const shortcut = useShortcuts().label('pushToTalk');
  return (
    <span className={styles.controls}>
      <SpeechOverlay target={sessionId} />
      {microphone && <MicButton shortcut={shortcut} target={sessionId} />}
    </span>
  );
}
