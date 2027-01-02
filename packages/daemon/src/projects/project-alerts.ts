import type {
  DecisionComment,
  PendingPlanChange,
  Project,
  ProjectAlert,
  ProjectAlertItem,
  ProjectDecision,
} from '@sessionhub/protocol';
import { firstLine } from '../review/alerts.ts';

function decisionItem({ id, revision }: ProjectDecision): ProjectAlertItem {
  return { kind: 'decision', decisionId: id, revision };
}

/** The alert about the current revision of a pending decision or correction. */
export function decisionAlert(project: Project, decision: ProjectDecision): ProjectAlert {
  const { id, kind, revision, proposal } = decision;
  return {
    projectId: project.id,
    item: decisionItem(decision),
    title: `${project.name}: ${kind} ${id} ${revision > 1 ? 'has a new revision' : 'waits for you'}`,
    body: firstLine(proposal.title),
  };
}

/** The alert about a plan change that stopped. */
export function planChangeAlert(project: Project, pending: PendingPlanChange): ProjectAlert {
  const [touch] = pending.touches;
  const touches =
    touch && pending.touches.length === 1
      ? `It touches the step "${touch.stepTitle}" of ${touch.sessionTitle}.`
      : `It touches ${pending.touches.length} steps of other sessions.`;
  return {
    projectId: project.id,
    item: { kind: 'planChange', changeId: pending.id },
    title: `${project.name}: a plan change waits for you`,
    body: firstLine(pending.reason ?? touches),
  };
}

/** The alert about the answer of an agent to a question of the owner. */
export function answerAlert(
  project: Project,
  decision: ProjectDecision,
  answer: DecisionComment,
): ProjectAlert {
  return {
    projectId: project.id,
    item: { kind: 'answer', decisionId: decision.id, commentId: answer.id },
    title: `${project.name}: your agent answered on ${decision.kind} ${decision.id}`,
    body: firstLine(answer.text),
  };
}

/**
 * What waits for the owner. An answer of an agent waits until the owner writes on that decision
 * or decides on it. A plan change that the owner asked for in the app does not wait here.
 */
export function waitingItems(
  decisions: ProjectDecision[],
  pending: PendingPlanChange[],
): ProjectAlertItem[] {
  return [
    ...decisions.flatMap((decision) => [
      ...(decision.status === 'pending' && !decision.reviewing ? [decisionItem(decision)] : []),
      ...openAnswers(decision),
    ]),
    ...pending
      .filter((change) => change.requestedBy !== null)
      .map(({ id }): ProjectAlertItem => ({ kind: 'planChange', changeId: id })),
  ];
}

function openAnswers({ id, comments, outcome }: ProjectDecision): ProjectAlertItem[] {
  // The id of a comment and the change id of an outcome are both seqs of the project log.
  const lastOfOwner = Math.max(
    outcome?.sessionId ? 0 : Number(outcome?.changeId ?? 0),
    ...comments
      .filter((comment) => comment.sessionId === null)
      .map((comment) => Number(comment.id)),
  );
  return comments
    .filter((comment) => comment.replyTo && Number(comment.id) > lastOfOwner)
    .map((comment) => ({ kind: 'answer', decisionId: id, commentId: comment.id }));
}
