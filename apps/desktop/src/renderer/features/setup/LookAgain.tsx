import type { QueryKey } from '@tanstack/react-query';
import { bridge } from '../../api/bridge.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { useLookAgain } from './useLookAgain.ts';
import styles from './SetupPage.module.css';

/** A button that finds a program that the user just installed. `queryKey` is the data that shows it. */
export function LookAgain({ queryKey, missing }: { queryKey: QueryKey; missing: string[] }) {
  const { state, error, look } = useLookAgain(queryKey);
  return (
    <div className={styles.lookAgain}>
      <Button size="sm" disabled={state === 'looking'} onClick={look}>
        {state === 'looking' ? 'Looking…' : 'Look again'}
      </Button>
      <span role="status" className={styles.small}>
        {state === 'refused'
          ? 'A session or a terminal is open. Close it, then look again.'
          : state === 'looked'
            ? `Still not found: ${missing.join(', ')}.`
            : bridge().platform === 'win32'
              ? 'After the installation, close and open sessionhub first.'
              : ''}
      </span>
      <ErrorText error={error} />
    </div>
  );
}
