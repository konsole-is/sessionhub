import { useState } from 'react';
import type { TourId } from '../../../shared/page-address.ts';
import { Button } from '../../components/Button.tsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { loadPage } from '../../load-page.ts';
import { tours, type TourInfo } from '../tour/tours.ts';
import { SettingsGroup } from './SettingsGroup.tsx';
import styles from './Settings.module.css';

const rows = Object.entries(tours) as [TourId, TourInfo][];

/** Setup and the tours, each with a button that starts it. */
export function WalkthroughGroup({ onRunSetup }: { onRunSetup?: () => void }) {
  const [asked, setAsked] = useState<TourId | null>(null);
  return (
    <SettingsGroup id="walkthrough">
      {onRunSetup && (
        <div className={styles.row}>
          <div className={styles.rowText}>
            <span className={styles.label}>Setup</span>
            <span className={styles.hint}>
              Connect your agents, find your repositories and see the recommended settings.
            </span>
          </div>
          <Button size="sm" aria-label="Run setup again" onClick={onRunSetup}>
            Run again
          </Button>
        </div>
      )}
      {rows.map(([id, { subject, summary }]) => (
        <div key={id} className={styles.row}>
          <div className={styles.rowText}>
            <span className={styles.label}>The {subject} tour</span>
            <span className={styles.hint}>{summary}</span>
          </div>
          <Button size="sm" aria-label={`Start the ${subject} tour`} onClick={() => setAsked(id)}>
            Start
          </Button>
        </div>
      ))}
      {asked && (
        <ConfirmDialog
          title={`Start the ${tours[asked].subject} tour?`}
          icon="warning"
          confirm="Start"
          variant="primary"
          busy={false}
          error={null}
          onClose={() => setAsked(null)}
          onConfirm={() => loadPage({ page: 'tour', tour: asked })}
        >
          Text that you did not send is lost. Your sessions keep running.
        </ConfirmDialog>
      )}
    </SettingsGroup>
  );
}
