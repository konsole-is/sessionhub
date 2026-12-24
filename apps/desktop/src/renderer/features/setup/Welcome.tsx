import type { Ref } from 'react';
import logoUrl from '../../assets/logo.svg';
import { Button } from '../../components/Button.tsx';
import styles from './SetupPage.module.css';

export function Welcome({
  titleRef,
  onStart,
  onSkip,
}: {
  titleRef?: Ref<HTMLHeadingElement>;
  onStart: () => void;
  onSkip: () => void;
}) {
  return (
    <div className={styles.center}>
      <img src={logoUrl} alt="" className={styles.logo} />
      <h1 ref={titleRef} tabIndex={-1} className={styles.title}>
        Welcome to sessionhub
      </h1>
      <p className={styles.intro}>
        Run your coding agents side by side, and see in one window what each one does, what it
        changed and when it needs you.
      </p>
      <div className={styles.actions}>
        <Button variant="primary" onClick={onStart}>
          Set up sessionhub
        </Button>
        <Button variant="ghost" onClick={onSkip}>
          Skip setup
        </Button>
      </div>
      <p className={styles.small}>
        Three short steps. You can change everything later in Settings.
      </p>
    </div>
  );
}
