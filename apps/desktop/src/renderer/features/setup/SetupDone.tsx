import type { Ref } from 'react';
import { Button } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import styles from './SetupPage.module.css';

export interface TourOffer<Id extends string> {
  id: Id;
  /** The subject of the tour, as a sentence names it. */
  subject: string;
  summary: string;
}

/** The end of setup. The first of `offers` is the main action. */
export function SetupDone<Id extends string>({
  titleRef,
  offers,
  onStartTour,
  onOpenLauncher,
}: {
  titleRef?: Ref<HTMLHeadingElement>;
  offers: ReadonlyArray<TourOffer<Id>>;
  onStartTour: (tour: Id) => void;
  onOpenLauncher: () => void;
}) {
  return (
    <div className={styles.center}>
      <span className={styles.doneMark} aria-hidden="true">
        <Icon name="check" size={22} />
      </span>
      <h1 ref={titleRef} tabIndex={-1} className={styles.title}>
        sessionhub is ready
      </h1>
      <p className={styles.intro}>
        See how it works in a short tour with demo data, or start with a repository of your own.
      </p>
      <ul className={styles.offers}>
        {offers.map(({ id, subject, summary }, index) => (
          <li key={id} className={styles.offer}>
            <span className={styles.offerText}>
              <strong>The {subject} tour</strong>
              <span>{summary}</span>
            </span>
            <Button
              variant={index === 0 ? 'primary' : 'default'}
              aria-label={`Take the ${subject} tour`}
              onClick={() => onStartTour(id)}
            >
              Take the tour
            </Button>
          </li>
        ))}
      </ul>
      <Button variant="ghost" onClick={onOpenLauncher}>
        Open a repo
      </Button>
      <p className={`${styles.small} ${styles.closeHint}`}>
        You can close sessionhub at any time. Your agents keep working.
      </p>
    </div>
  );
}
