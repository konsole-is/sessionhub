import { MicButton } from './MicButton.tsx';
import { SpeechOverlay } from './SpeechOverlay.tsx';
import styles from './Speech.module.css';

/**
 * With onTranscript, the microphone dictates into the draft identified by sessionId.
 * Otherwise it dictates into the agent terminal of that session.
 * With `microphone` false, there is no microphone button, but the box still shows the errors
 * of a run.
 */
export function SpeechControls({
  sessionId,
  microphone = true,
  onTranscript,
}: {
  sessionId: string;
  microphone?: boolean;
  onTranscript?: (text: string) => void;
}) {
  return (
    <span className={styles.controls}>
      <SpeechOverlay sessionId={sessionId} />
      {microphone && <MicButton sessionId={sessionId} onTranscript={onTranscript} />}
    </span>
  );
}
