import { Button } from '../../components/Button.tsx';
import { useSpeech } from './useSpeech.tsx';
import styles from './Speech.module.css';

const percent = (part: number, whole: number) =>
  whole > 0 ? Math.min(100, Math.round((part / whole) * 100)) : 0;

/**
 * A box at the bottom of the agent terminal of the session called sessionId: the download of
 * the model, the words while the owner speaks, or an error. It shows only for a run of that
 * session.
 */
export function SpeechOverlay({ sessionId }: { sessionId: string }) {
  const speech = useSpeech();
  if (!speech || speech.sessionId !== sessionId) return null;
  const { view } = speech;
  if (view.phase === 'idle') return null;
  if (view.phase === 'error') {
    return (
      <div className={styles.overlay} data-phase="error">
        <p className={styles.error} role="alert">
          {view.message}
        </p>
        <Button size="sm" variant="ghost" onClick={speech.dismiss}>
          Dismiss
        </Button>
      </div>
    );
  }
  return (
    <div className={styles.overlay} role="status" data-phase={view.phase}>
      {view.phase === 'starting' && <span className={styles.label}>Starting</span>}
      {view.phase === 'downloading' && <Download percent={percent(view.received, view.total)} />}
      {view.phase === 'listening' && (
        <>
          <span className={styles.label}>Listening</span>
          <Level level={view.level} />
          {view.text && <span className={styles.text}>{view.text}</span>}
        </>
      )}
      {view.phase === 'transcribing' && (
        <>
          <span className={styles.label}>Transcribing</span>
          {view.text && <span className={styles.text}>{view.text}</span>}
        </>
      )}
    </div>
  );
}

function Download({ percent }: { percent: number }) {
  return (
    <>
      <span className={styles.label}>Downloading the speech model</span>
      <div
        className={styles.track}
        role="progressbar"
        aria-label="Download"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div className={styles.fill} style={{ width: `${percent}%` }} />
      </div>
      <span className={styles.percent}>{percent}%</span>
    </>
  );
}

function Level({ level }: { level: number }) {
  const value = Math.round(level * 100);
  return (
    <div
      className={styles.track}
      role="meter"
      aria-label="Microphone level"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
    >
      <div className={styles.fill} style={{ width: `${value}%` }} />
    </div>
  );
}
