import { useId, useState, type FormEvent } from 'react';
import { touchLine, type PendingPlanChange } from '@sessionhub/protocol';
import { Button } from '../../components/Button.tsx';
import { Dialog, DialogActions } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import dialogs from './ProjectDialogs.module.css';
import styles from './StopDialog.module.css';

interface StopDialogProps {
  pending: PendingPlanChange;
  /** One plain line for each change of `pending`, such as `Remove the step "Export"`. */
  changes: string[];
  busy: boolean;
  error: string | null;
  /** Gets the reason of the owner, never empty. */
  onConfirm: (reason: string) => void;
  onDrop: () => void;
  /** Closes the dialog. The change keeps waiting in the project. */
  onClose: () => void;
}

/**
 * A plan change that touches steps of other sessions, before it lands. It shows each touched
 * step with the line that the asking agent got, and confirms only with a reason.
 */
export function StopDialog({
  pending,
  changes,
  busy,
  error,
  onConfirm,
  onDrop,
  onClose,
}: StopDialogProps) {
  const [reason, setReason] = useState('');
  const effectId = useId();
  const blocked = busy || !reason.trim();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!blocked) onConfirm(reason.trim());
  };
  return (
    <Dialog
      label="Confirm the plan change"
      describedBy={effectId}
      onClose={onClose}
      busy={busy}
      width={520}
    >
      <form className={dialogs.body} onSubmit={submit}>
        <h2 className={dialogs.title}>Confirm the plan change</h2>
        <ul className={styles.changes}>
          {changes.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
        {pending.requestedBy && pending.reason && (
          <p className={styles.asked}>
            Reason of the agent: <span>{pending.reason}</span>
          </p>
        )}
        <div id={effectId} className={styles.touches}>
          <p>It touches the work of other sessions:</p>
          <ul>
            {pending.touches.map((touch) => (
              <li key={`${touch.stepId}:${touch.sessionId}`}>{touchLine(touch)}</li>
            ))}
          </ul>
          <p className={styles.hint}>
            Those sessions keep their phases. Close this dialog to decide later: the change waits in
            the project.
          </p>
        </div>
        <label className={dialogs.field}>
          <span>Reason</span>
          <textarea
            className={styles.reason}
            value={reason}
            rows={2}
            maxLength={2000}
            autoFocus
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        <DialogActions>
          <Button type="submit" variant="primary" aria-disabled={blocked}>
            Confirm
          </Button>
          <Button variant="ghost" aria-disabled={busy} onClick={() => !busy && onDrop()}>
            Drop
          </Button>
        </DialogActions>
        <ErrorText error={error} />
      </form>
    </Dialog>
  );
}
