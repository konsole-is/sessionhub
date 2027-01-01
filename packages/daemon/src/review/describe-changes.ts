import type { PullRequestStatus } from '@sessionhub/protocol';

export interface ChangeEvent {
  text: string;
  tone: 'info' | 'attention' | 'done';
  attention: boolean;
  /** Set on the event of checks that started to fail. */
  checks?: true;
}

/** The line that tells the owner of a review that asks for changes on the pull request `name`. */
export const changesRequestedText = (name: string) => `${name}: a reviewer requested changes`;

/**
 * What changed between two snapshots that the owner wants to hear about. Nothing for the
 * first snapshot (`before` is null).
 */
export function describeChanges(
  name: string,
  before: PullRequestStatus | null,
  after: PullRequestStatus,
): ChangeEvent[] {
  const events: ChangeEvent[] = [];
  if (!before) return events;
  const newlyFailing = after.checks.failing.filter(
    (check) => !before.checks.failing.includes(check),
  );
  if (newlyFailing.length > 0) {
    events.push({
      text: `${name}: ${newlyFailing.join(', ')} failed`,
      tone: 'attention',
      attention: true,
      checks: true,
    });
  }
  if (after.reviewDecision !== before.reviewDecision) {
    if (after.reviewDecision === 'approved')
      events.push({ text: `${name} was approved`, tone: 'done', attention: false });
    if (after.reviewDecision === 'changes_requested') {
      events.push({
        text: changesRequestedText(name),
        tone: 'attention',
        attention: true,
      });
    }
  }
  if (after.unresolvedThreads > before.unresolvedThreads) {
    const added = after.unresolvedThreads - before.unresolvedThreads;
    events.push({
      text: `${name}: ${added} new unresolved review ${added === 1 ? 'thread' : 'threads'}`,
      tone: 'info',
      attention: false,
    });
  }
  if (after.state !== before.state && (after.state === 'merged' || after.state === 'closed')) {
    events.push({ text: `${name} was ${after.state}`, tone: 'done', attention: false });
  }
  return events;
}
