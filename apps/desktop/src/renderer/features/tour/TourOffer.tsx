import { useState } from 'react';
import type { TourId } from '../../../shared/page-address.ts';
import { Icon } from '../../components/Icon.tsx';
import { StartTourDialog } from './StartTourDialog.tsx';
import { isNewTour, markTour } from './taken.ts';
import styles from './TourOffer.module.css';
import { tours } from './tours.ts';

/** One line that offers `tour`, until the user takes the tour or dismisses the line. */
export function TourOffer({
  tour,
  onDismiss,
}: {
  tour: TourId;
  /** The line goes away, and the focus in it needs a new place. */
  onDismiss: () => void;
}) {
  const [offered, setOffered] = useState(() => isNewTour(tour));
  const [asking, setAsking] = useState(false);
  if (!offered) return null;
  const { subject } = tours[tour];
  return (
    <div className={styles.offer}>
      <p>
        New to {subject}?{' '}
        <button
          type="button"
          className={styles.take}
          aria-label={`Take the ${subject} tour`}
          onClick={() => setAsking(true)}
        >
          Take the tour
        </button>
      </p>
      <button
        type="button"
        className={styles.dismiss}
        aria-label={`Dismiss the ${subject} tour`}
        title="Dismiss"
        onClick={() => {
          markTour(tour, 'dismissed');
          setOffered(false);
          onDismiss();
        }}
      >
        <Icon name="close" size={11} />
      </button>
      {asking && <StartTourDialog tour={tour} onClose={() => setAsking(false)} />}
    </div>
  );
}
