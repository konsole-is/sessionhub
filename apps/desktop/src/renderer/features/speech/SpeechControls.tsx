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
  return (
    <span className={styles.controls}>
      <SpeechOverlay sessionId={sessionId} />
      {microphone && <MicButton sessionId={sessionId} />}
    </span>
  );
}
