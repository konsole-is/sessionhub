import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  PendingPlanChange,
  PlanChange,
  PlanChangeResult,
  ProjectStep,
  Session,
} from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';

/** One plain line that says what a plan change does, such as `Remove the step "Export"`. */
export function describeChange(
  change: PlanChange,
  steps: ProjectStep[],
  sessions: Session[],
): string {
  const step = (stepId: string) => {
    const title = steps.find((candidate) => candidate.id === stepId)?.title;
    return title === undefined ? 'a step that is gone' : `the step "${title}"`;
  };
  const session = (sessionId: string) =>
    sessions.find((candidate) => candidate.id === sessionId)?.title ?? 'a session that left';
  switch (change.kind) {
    case 'summary':
      return change.text.trim() ? `Change the summary to: ${change.text}` : 'Clear the summary';
    case 'add':
      return change.sessionId
        ? `Add the step "${change.title}" for ${session(change.sessionId)}`
        : `Add the step "${change.title}"`;
    case 'rename':
      return `Rename ${step(change.stepId)} to "${change.title}"`;
    case 'move':
      return change.after === null
        ? `Move ${step(change.stepId)} to the top`
        : `Move ${step(change.stepId)} after ${step(change.after)}`;
    case 'assign':
      return change.sessionId
        ? `Give ${step(change.stepId)} to ${session(change.sessionId)}`
        : `Take ${step(change.stepId)} from its session`;
    case 'remove':
      return `Remove ${step(change.stepId)}`;
    case 'declare': {
      const waits = change.waitsFor.length
        ? `waits for ${change.waitsFor.map(step).join(' and ')}`
        : 'has no prerequisites';
      const destination = change.repository
        ? `Use ${change.repository}.`
        : 'Leave no repository selected.';
      return `Confirm that ${step(change.stepId)} ${waits}. ${destination}`;
    }
    case 'wait':
      return `Let ${step(change.stepId)} wait for ${step(change.on)}: ${change.reason}`;
    case 'unwait':
      return `Let ${step(change.stepId)} no longer wait for ${step(change.on)}`;
    case 'recommend':
      return `Recommend one session for ${change.stepIds.map(step).join(' and ')}: ${change.reason}`;
    case 'unrecommend':
      return `Remove the recommendation of ${step(change.stepId)}`;
  }
}

/** What the owner does with the plan of one project, and the stopped change that waits for an answer. */
export interface PlanChangeFlow {
  /** Sends changes. A change that touches a step of another session opens `stop`. Resolves false on a failure. */
  change: (changes: PlanChange[]) => Promise<boolean>;
  /** The busy state and the error of `change`. */
  editing: { busy: boolean; error: string | null };
  /** The change that the stop dialog shows, or null while it is closed. */
  stop: PendingPlanChange | null;
  /** Opens the stop dialog for a change that waits, such as one that an agent asked. */
  review: (pending: PendingPlanChange) => void;
  /**
   * Confirms the change of the dialog. When a touched step got another session since, the
   * dialog stays open with the new touches, so that the owner confirms what they saw.
   */
  confirm: (reason: string) => void;
  /** Drops a change that waits, the one of the dialog when none is given. */
  drop: (pending?: PendingPlanChange) => void;
  /** The busy state and the error of `confirm` and `drop`. */
  answering: { busy: boolean; error: string | null };
  /** Closes the dialog. The change keeps waiting in the project. */
  close: () => void;
  /** One plain line for each change that no longer applied at the last confirm. */
  skipped: string[];
  dismissSkipped: () => void;
}

/** Sends plan changes of a project, and confirms or drops the ones that stop. */
export function usePlanChange(projectId: string): PlanChangeFlow {
  const client = useQueryClient();
  const editing = useAction();
  const answering = useAction();
  const [stop, setStop] = useState<PendingPlanChange | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);

  // The daemon also sends a `projects` notice, but the result of the request comes first.
  const refresh = () => client.invalidateQueries({ queryKey: keys.project(projectId) });
  const settle = (result: PlanChangeResult) => {
    if (result.applied) {
      setStop(null);
      setSkipped(result.skipped);
    } else setStop(result.pending);
  };

  return {
    change: async (changes) => {
      // The edit ends when the plan is read again, so that the next edit builds on the new plan.
      return editing.run(async () => {
        try {
          settle(await request('projects.changePlan', { projectId, changes }));
        } finally {
          await refresh();
        }
      });
    },
    editing: { busy: editing.busy, error: editing.error },
    stop,
    review: setStop,
    confirm: (reason) => {
      if (!stop) return;
      const changeId = stop.id;
      void answering
        .run(async () => settle(await request('projects.confirmChange', { changeId, reason })))
        .then(refresh);
    },
    drop: (pending) => {
      const target = pending ?? stop;
      if (!target) return;
      void answering
        .run(async () => {
          await request('projects.dropChange', { changeId: target.id });
          setStop((open) => (open?.id === target.id ? null : open));
        })
        .then(refresh);
    },
    answering: { busy: answering.busy, error: answering.error },
    close: () => setStop(null),
    skipped,
    dismissSkipped: () => setSkipped([]),
  };
}
