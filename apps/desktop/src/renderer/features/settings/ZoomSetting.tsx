import { DEFAULT_ZOOM, MAX_ZOOM, MIN_ZOOM, stepZoom } from '@sessionhub/protocol';
import { useEffect, useId, useRef, useState } from 'react';
import { Button, IconButton } from '../../components/Button.tsx';
import { SettingRow, useDescription, type SaveOutcome } from './fields.tsx';
import styles from './Settings.module.css';

const PAUSE_MS = 600;

/**
 * The zoom of the app, in percent, with a button for each direction. The number follows each
 * click at once. The save waits until the clicks pause, because the app then grows and the
 * buttons move away from the pointer.
 */
export function ZoomSetting({
  value,
  hint,
  error,
  onSave,
}: {
  value: number;
  hint: string;
  error?: string;
  onSave: (zoom: number) => Promise<SaveOutcome>;
}) {
  const labelId = useId();
  const description = useDescription(hint, error);
  const [clicked, setClicked] = useState<number | null>(null);
  const zoom = clicked ?? value;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const saveNow = useRef<(() => void) | null>(null);
  const saving = useRef<number | null>(null);
  useEffect(() => () => saveNow.current?.(), []);

  const change = (next: number, pause: number) => {
    clearTimeout(timer.current);
    saveNow.current = null;
    if (next === (saving.current ?? value)) return setClicked(saving.current);
    setClicked(next);
    const save = () => {
      clearTimeout(timer.current);
      saveNow.current = null;
      saving.current = next;
      void onSave(next).then(() => {
        if (saving.current === next) saving.current = null;
        // A click during the save shows its own number, so that one stays.
        setClicked((now) => (now === next ? null : now));
      });
    };
    if (pause === 0) return save();
    saveNow.current = save;
    timer.current = setTimeout(save, pause);
  };
  const step = (by: 1 | -1) => {
    const next = stepZoom(zoom, by);
    if (next !== zoom) change(next, PAUSE_MS);
  };

  return (
    <SettingRow
      label="Zoom"
      labelId={labelId}
      searchTerms={['text size', 'scale', 'magnify']}
      hint={hint}
      error={error}
      group
      {...description}
    >
      <div className={styles.controlRow}>
        <div className={styles.stepper}>
          <IconButton
            label="Zoom out"
            aria-describedby={description.describedBy}
            aria-disabled={zoom === MIN_ZOOM}
            onClick={() => step(-1)}
          >
            −
          </IconButton>
          <output className={styles.stepperValue}>{zoom}%</output>
          <IconButton
            label="Zoom in"
            aria-describedby={description.describedBy}
            aria-disabled={zoom === MAX_ZOOM}
            onClick={() => step(1)}
          >
            +
          </IconButton>
        </div>
        <Button
          size="sm"
          variant="ghost"
          aria-label="Reset zoom"
          disabled={zoom === DEFAULT_ZOOM}
          onClick={() => change(DEFAULT_ZOOM, 0)}
        >
          Reset
        </Button>
      </div>
    </SettingRow>
  );
}
