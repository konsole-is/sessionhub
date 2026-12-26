import type { TourId } from '../../../shared/page-address.ts';
import { useConfig } from '../../api/queries.ts';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { loadPage } from '../../load-page.ts';
import { tours } from './tours.ts';

/** Asks before it starts `tour`, because the start loses text that is not sent. */
export function StartTourDialog({ tour, onClose }: { tour: TourId; onClose: () => void }) {
  const { data: config, error } = useConfig();
  return (
    <ConfirmDialog
      title={`Start the ${tours[tour].subject} tour?`}
      icon="warning"
      confirm="Start"
      variant="primary"
      busy={false}
      disabled={!config}
      error={config ? null : (error?.message ?? null)}
      onClose={onClose}
      onConfirm={() => loadPage({ page: 'tour', tour, defaultAgent: config!.defaultAgent })}
    >
      Text that you did not send is lost. Your sessions keep running.
    </ConfirmDialog>
  );
}
