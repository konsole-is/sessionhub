import styles from './LoadingDots.module.css';

/** Dots that go from none to three, after a text that says what loads. */
export const LoadingDots = () => (
  <span className={styles.dots} aria-hidden="true">
    ...
  </span>
);
