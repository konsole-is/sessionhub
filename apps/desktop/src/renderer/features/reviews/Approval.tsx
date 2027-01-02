import { useId, useState, type ReactNode } from 'react';
import type {
  ApprovalWait,
  ReviewPermission,
  ReviewReminder,
  ReviewView,
} from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useFeature } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { ErrorText } from '../../components/ErrorText.tsx';
import { plural, when } from '../../components/format.ts';
import changes from '../changes/Changes.module.css';
import git from '../git/Git.module.css';
import { autoreviewHint } from './review.ts';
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
    case 'verifying':
      return 'Waiting to verify the pull request target';
    case 'discussion':
      return 'Waiting for the latest discussion from GitHub';
    case 'confirming':
      return 'Waiting for GitHub to confirm approval';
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
  ['autoreview', 'Run the whole review', autoreviewHint(agent)],
];

const ownLevels = (agent: string): Array<[ReviewPermission, label: string, hint: string]> => [
  ['ask', 'I review it myself', 'You write the comments and decide when it is ready.'],
  ['autoreview', 'Run the whole review', autoreviewHint(agent, true)],
];

const settledText = (agent: string, isOwn = false): Record<ReviewPermission, string> => ({
  ask: isOwn ? 'You review it yourself' : 'You get a notification',
  after_review: `${agent} approves for you`,
  without_review: `${agent} approves for you, also without your review`,
  autoreview: `${agent} runs the review`,
});

/** A choice of the review, as a row that opens to `children`, where the owner changes it. */
function ChoiceRow({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children: (id: string) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <li>
      <button
        type="button"
        className={git.action}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <span className={git.actionLabel}>{label}</span>
        <span className={git.actionValue}>{value}</span>
        <span className={git.actionHint}>{open ? 'Close' : 'Change'}</span>
      </button>
      {open && children(id)}
    </li>
  );
}

function ReminderRow({ view, reminder }: { view: ReviewView; reminder: ReviewReminder }) {
  const action = useAction();
  const { sessionId, host, pullRequest } = view;
  const { author } = pullRequest;
  const last = host?.sentReviews.at(-1);
  const value =
    last && reminder.sent.includes(last.id)
      ? `Reminded ${author}, ${when(last.submittedAt)}`
      : reminder.on
        ? `${author} gets a reminder`
        : 'You get a notification';
  return (
    <ChoiceRow label="Early request" value={value}>
      {(id) => (
        <div id={id} className={styles.levels}>
          <label>
            <input
              type="checkbox"
              className={changes.checkbox}
              checked={reminder.on}
              onChange={({ target }) => {
                const on = target.checked;
                if (!action.busy)
                  void action.run(() => request('reviews.setReminder', { sessionId, on }));
              }}
            />
            <span>
              Remind the author of open concerns
              <small>
                sessionhub posts one comment for you when {author} requests your review again and
                did nothing about some of your concerns.
              </small>
            </span>
          </label>
          <ErrorText error={action.error} />
        </div>
      )}
    </ChoiceRow>
  );
}

/** What the approval of the owner waits on, who sends it, and if the author gets reminders. */
export function ApprovalRows() {
  const { view, agent } = useReviewState();
  const action = useAction();
  const canAutoreview = useFeature('autoreview') ?? false;
  const canOwnAutoreview = useFeature('autoreview-own') ?? false;
  const { approval, reminder, pullRequest, sessionId } = view;
  const isEnded = pullRequest.state === 'merged' || pullRequest.state === 'closed';
  if (!approval || isEnded || (pullRequest.isOwn && !canOwnAutoreview)) return null;
  const { waitsOn, permission } = approval;
  const choices = pullRequest.isOwn
    ? ownLevels(agent)
    : levels(agent).filter(([level]) => level !== 'autoreview' || canAutoreview);
  const current: ReviewPermission =
    pullRequest.isOwn && permission !== 'autoreview' ? 'ask' : permission;
  const tone = needsOwner.has(waitsOn)
    ? 'waiting'
    : waitsOn === null || waitsOn === 'approved' || waitsOn === 'permission'
      ? 'good'
      : undefined;
  return (
    <ul
      className={`${git.actions} ${styles.approval}`}
      aria-label={pullRequest.isOwn ? 'The review' : 'The approval'}
      data-part
    >
      {!pullRequest.isOwn && (
        <li>
          <button type="button" className={git.action} data-tone={tone} disabled>
            <span className={git.actionLabel}>Approval</span>
            <span className={git.actionValue}>{waitText(view, agent, waitsOn)}</span>
          </button>
        </li>
      )}
      <ChoiceRow label="When settled" value={settledText(agent, pullRequest.isOwn)[current]}>
        {(id) => (
          <div
            id={id}
            role="radiogroup"
            aria-label={pullRequest.isOwn ? 'Who runs this review' : 'Who approves'}
            className={styles.levels}
          >
            {choices.map(([level, label, hint]) => (
              <label key={level}>
                <input
                  type="radio"
                  name={id}
                  checked={current === level}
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
      </ChoiceRow>
      {!pullRequest.isOwn && reminder && <ReminderRow view={view} reminder={reminder} />}
    </ul>
  );
}
