import { useId, useState } from 'react';
import type { ApprovalWait, ReviewPermission, ReviewView } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { ErrorText } from '../../components/ErrorText.tsx';
import { plural } from '../../components/format.ts';
import git from '../git/Git.module.css';
import { useReviewState } from './reviewState.ts';
import styles from './Concerns.module.css';

/** What waits on the owner, and not on the author or the agent. */
const needsOwner: ReadonlySet<ApprovalWait | null> = new Set([
  'decision',
  'review_again',
  'unfinished',
  'pending',
  'failed',
]);

function waitText(view: ReviewView, agent: string, wait: ApprovalWait | null): string {
  const open = view.concerns?.filter(({ group }) => group !== 'settled').length ?? 0;
  switch (wait) {
    case 'review':
      return 'Waits for your first review';
    case 'draft':
      return 'Waits until the pull request is no draft';
    case 'concerns':
      return `Waits on ${plural(open, 'concern')}`;
    case 'agent':
      return `${agent} is checking`;
    case 'stopped':
      return `Waits for ${agent}, which does not run`;
    case 'author':
      return `Waits for ${view.pullRequest.author}`;
    case 'decision':
      return 'Waits for your decision';
    case 'review_again':
      return 'Waits for you to review again';
    case 'unfinished':
      return 'Waits for you to finish your review';
    case 'pending':
      return 'Waits for your pending review on GitHub';
    case 'failed':
      return 'GitHub refused it';
    case 'permission':
      return 'Ready to approve';
    case 'approved':
      return 'Approved';
    default:
      return 'Every concern is settled';
  }
}

const levels = (agent: string): Array<[ReviewPermission, label: string, hint: string]> => [
  ['ask', 'Ask me first', 'You get a notification, and you approve.'],
  [
    'after_review',
    'After my review',
    `When ${agent} finds nothing left, sessionhub approves. It also resolves the threads that ${agent} settles.`,
  ],
  [
    'without_review',
    'Also without my review',
    `${agent} goes through the pull request, and sessionhub can approve before you review it.`,
  ],
];

const settledText = (agent: string): Record<ReviewPermission, string> => ({
  ask: 'You get a notification',
  after_review: `${agent} approves for you`,
  without_review: `${agent} approves for you, also without your review`,
});

/** What the approval of the owner waits on, and who sends it. */
export function ApprovalRows() {
  const { view, agent } = useReviewState();
  const [open, setOpen] = useState(false);
  const action = useAction();
  const id = useId();
  const { approval, pullRequest, sessionId } = view;
  const isEnded = pullRequest.state === 'merged' || pullRequest.state === 'closed';
  if (!approval || pullRequest.isOwn || isEnded) return null;
  const { waitsOn, permission } = approval;
  const tone = needsOwner.has(waitsOn)
    ? 'waiting'
    : waitsOn === null || waitsOn === 'approved' || waitsOn === 'permission'
      ? 'good'
      : undefined;
  return (
    <ul className={`${git.actions} ${styles.approval}`} aria-label="The approval" data-part>
      <li>
        <button type="button" className={git.action} data-tone={tone} disabled>
          <span className={git.actionLabel}>Approval</span>
          <span className={git.actionValue}>{waitText(view, agent, waitsOn)}</span>
        </button>
      </li>
      <li>
        <button
          type="button"
          className={git.action}
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => setOpen(!open)}
        >
          <span className={git.actionLabel}>When settled</span>
          <span className={git.actionValue}>{settledText(agent)[permission]}</span>
          <span className={git.actionHint}>{open ? 'Close' : 'Change'}</span>
        </button>
        {open && (
          <div id={id} role="radiogroup" aria-label="Who approves" className={styles.levels}>
            {levels(agent).map(([level, label, hint]) => (
              <label key={level}>
                <input
                  type="radio"
                  name={id}
                  checked={permission === level}
                  onChange={() => {
                    if (!action.busy)
                      void action.run(() =>
                        request('reviews.setPermission', { sessionId, permission: level }),
                      );
                  }}
                />
                <span>
                  {label}
                  <small>{hint}</small>
                </span>
              </label>
            ))}
            <ErrorText error={action.error} />
          </div>
        )}
      </li>
    </ul>
  );
}
