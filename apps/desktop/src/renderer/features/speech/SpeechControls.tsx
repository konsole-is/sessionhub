import { MicButton } from './MicButton.tsx';
import { SpeechOverlay } from './SpeechOverlay.tsx';
import styles from './Speech.module.css';

/** The speech box and the microphone button of the agent terminal of the session sessionId. */
export function SpeechControls({ sessionId }: { sessionId: string }) {
  return (
    <span className={styles.controls}>
      <SpeechOverlay sessionId={sessionId} />
      <MicButton sessionId={sessionId} />
    </span>
  );
}
