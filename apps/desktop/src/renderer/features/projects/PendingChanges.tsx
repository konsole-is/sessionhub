import {
  touchLine,
  type PendingPlanChange,
  type ProjectStep,
  type Session,
} from '@sessionhub/protocol';
import { useProject, useSessions } from '../../api/queries.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { describeChange, usePlanChange, type PlanChangeFlow } from './planChange.ts';
import { StopDialog } from './StopDialog.tsx';
import styles from './PendingChanges.module.css';

interface PendingChangesProps {
  pending: PendingPlanChange[];
  /** The plan and the sessions that name the steps and the sessions of each change. */
  steps: ProjectStep[];
  sessions: Session[];
  busy: boolean;
  error: string | null;
  /** Opens the stop dialog for the change, where the owner gives the reason. */
  onConfirm: (pending: PendingPlanChange) => void;
  onDrop: (pending: PendingPlanChange) => void;
  /** Makes the box a part for Shift and an arrow, in a view whose column is no part itself. */
  part?: boolean;
}

/** The plan changes that stopped and wait for the owner, each with what it touches. */
export function PendingChanges({
  pending,
  steps,
  sessions,
  busy,
  error,
  onConfirm,
  onDrop,
  part = false,
}: PendingChangesProps) {
  if (pending.length === 0) return null;
  return (
    <section
      className={styles.box}
      aria-label="Plan changes that wait for you"
      data-part={part || undefined}
    >
      <h2 className={styles.heading}>
        {pending.length === 1
          ? 'A plan change waits for you'
          : `${pending.length} plan changes wait for you`}
      </h2>
      <ul className={styles.list}>
        {pending.map((change) => {
          const asker = change.requestedBy
            ? sessions.find((session) => session.id === change.requestedBy)
            : undefined;
          return (
            <li key={change.id} className={styles.change} data-change-id={change.id} tabIndex={-1}>
              <ul className={styles.lines}>
                {change.changes.map((one, index) => (
                  <li key={index}>{describeChange(one, steps, sessions)}</li>
                ))}
              </ul>
              <p className={styles.muted}>
                {change.requestedBy
                  ? `Asked by ${asker?.title ?? 'a session that left'}`
                  : 'Asked in the app'}
              </p>
              {change.reason && <p className={styles.muted}>Reason: {change.reason}</p>}
              <ul className={styles.touches}>
                {change.touches.map((touch) => (
                  <li key={`${touch.stepId}:${touch.sessionId}`}>{touchLine(touch)}</li>
                ))}
              </ul>
              <div className={styles.actions}>
                <Button variant="primary" size="sm" onClick={() => onConfirm(change)}>
                  Confirm
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-disabled={busy}
                  onClick={() => !busy && onDrop(change)}
                >
                  Drop
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      <ErrorText error={error} />
    </section>
  );
}

/** The stop dialog of a flow while it is open, and the lines of a confirm that no longer applied. */
export function PlanChangeAnswers({
  flow,
  steps,
  sessions,
}: {
  flow: PlanChangeFlow;
  steps: ProjectStep[];
  sessions: Session[];
}) {
  return (
    <>
      {flow.skipped.length > 0 && (
        <div className={styles.notice} role="status">
          <div>
            <p>These changes no longer applied, so they were left out:</p>
            <ul>
              {flow.skipped.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
          </div>
          <Button variant="ghost" size="sm" onClick={flow.dismissSkipped}>
            Dismiss
          </Button>
        </div>
      )}
      {flow.stop && (
        <StopDialog
          // A new change starts with an empty reason. New touches of the same change keep it.
          key={flow.stop.id}
          pending={flow.stop}
          changes={flow.stop.changes.map((change) => describeChange(change, steps, sessions))}
          busy={flow.answering.busy}
          error={flow.answering.error}
          onConfirm={flow.confirm}
          onDrop={() => flow.drop()}
          onClose={flow.close}
        />
      )}
    </>
  );
}

/**
 * The plan changes that a session asked and that wait for the owner, for the overview of that
 * session. The owner answers the stop where the agent asked it.
 */
export function SessionPendingChanges({
  projectId,
  sessionId,
}: {
  projectId: string;
  sessionId: string;
}) {
  const { data: view } = useProject(projectId);
  const { data: sessions = [] } = useSessions();
  const flow = usePlanChange(projectId);
  const asked = view?.pending.filter((pending) => pending.requestedBy === sessionId) ?? [];
  const steps = view?.steps ?? [];
  return (
    <>
      <PendingChanges
        pending={asked}
        steps={steps}
        sessions={sessions}
        busy={flow.answering.busy}
        error={flow.stop ? null : flow.answering.error}
        onConfirm={flow.review}
        onDrop={flow.drop}
      />
      <PlanChangeAnswers flow={flow} steps={steps} sessions={sessions} />
    </>
  );
}
