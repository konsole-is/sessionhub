import { Button } from '../../components/Button.tsx';
import { useSpeech, WAVE_BARS } from './useSpeech.tsx';
import styles from './Speech.module.css';

/** A level above this is sound, and its bar is red. Below it the bar is gray. */
const SOUND_LEVEL = 0.07;

const percent = (part: number, whole: number) =>
  whole > 0 ? Math.min(100, Math.round((part / whole) * 100)) : 0;

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/**
 * A box beside the microphone button of the agent terminal of the session called sessionId: the
 * download of the model, the waveform while the owner speaks, or an error. It shows only for a
 * run of that session.
 */
export function SpeechOverlay({ sessionId }: { sessionId: string }) {
  const speech = useSpeech();
  if (!speech || speech.sessionId !== sessionId) return null;
  const { view } = speech;
  if (view.phase === 'idle') return null;
  if (view.phase === 'error') {
    return (
      <div className={styles.error}>
        <p role="alert">{view.message}</p>
        <Button size="sm" variant="ghost" onClick={speech.dismiss}>
          Dismiss
        </Button>
      </div>
    );
  }
  return (
    <div className={styles.overlay} data-phase={view.phase}>
      {view.phase === 'starting' && (
        <span role="status" className={styles.label}>
          Starting
        </span>
      )}
      {view.phase === 'downloading' && <Download percent={percent(view.received, view.total)} />}
      {view.phase === 'listening' && (
        <>
          <span role="status" className={styles.hidden}>
            Listening
          </span>
          <Wave levels={view.levels} />
          <span className={styles.clock}>{clock(view.seconds)}</span>
        </>
      )}
      {view.phase === 'transcribing' && (
        <>
          <Wave levels={view.levels} />
          <span role="status" className={styles.label}>
            <span className={styles.spinner} aria-hidden="true" />
            Transcribing
          </span>
        </>
      )}
    </div>
  );
}

function Download({ percent }: { percent: number }) {
  return (
    <span role="status" className={styles.download}>
      <span className={styles.label}>Downloading the speech model</span>
      <span
        className={styles.track}
        role="progressbar"
        aria-label="Download"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <span className={styles.fill} style={{ width: `${percent}%` }} />
      </span>
      <span className={styles.percent}>{percent}%</span>
    </span>
  );
}

/**
 * The last levels as bars, the newest at the right. Places without a level yet, at the left,
 * show as dots.
 */
function Wave({ levels }: { levels: number[] }) {
  const empty = Math.max(0, WAVE_BARS - levels.length);
  const shown = levels.slice(-WAVE_BARS);
  const last = shown.at(-1) ?? 0;
  return (
    <span
      className={styles.wave}
      role="meter"
      aria-label="Microphone level"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(last * 100)}
    >
      {Array.from({ length: empty }, (_, index) => (
        <span key={`empty-${index}`} className={styles.bar} data-bar="" />
      ))}
      {shown.map((level, index) => (
        <span
          // The bars move left as levels come in, so the place is the key.
          key={empty + index}
          className={styles.bar}
          data-bar=""
          data-level={level}
          data-sound={level > SOUND_LEVEL ? '' : undefined}
          style={{ height: `${Math.max(2, Math.round(level * 16))}px` }}
        />
      ))}
    </span>
  );
}
