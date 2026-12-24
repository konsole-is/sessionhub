import { bridge } from '../../api/bridge.ts';
import { Button } from '../../components/Button.tsx';
import styles from './SetupPage.module.css';

/** A command that the user runs in a terminal, with a button that copies it. */
export function Command({ children }: { children: string }) {
  return (
    <span className={styles.command}>
      <code>{children}</code>
      <Button
        size="sm"
        aria-label={`Copy ${children}`}
        onClick={() => void bridge().clipboard.writeText(children)}
      >
        Copy
      </Button>
    </span>
  );
}
