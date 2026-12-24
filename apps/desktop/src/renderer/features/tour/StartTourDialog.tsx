import type { TourId } from '../../../shared/page-address.ts';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { tours } from './tours.ts';
import { useStartTour } from './useStartTour.ts';

/** Asks before it starts `tour`, because the start loses text that is not sent. */
export function StartTourDialog({ tour, onClose }: { tour: TourId; onClose: () => void }) {
  const startTour = useStartTour();
  return (
    <ConfirmDialog
      title={`Start the ${tours[tour].subject} tour?`}
      icon="warning"
      confirm="Start"
      variant="primary"
      busy={false}
      error={null}
      onClose={onClose}
      onConfirm={() => startTour(tour)}
    >
      Text that you did not send is lost. Your sessions keep running.
    </ConfirmDialog>
  );
}
