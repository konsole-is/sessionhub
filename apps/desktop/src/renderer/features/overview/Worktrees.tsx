import { useId, useRef, useState } from 'react';
import type { Worktree, WorktreeRemoval, WorktreeState } from '@sessionhub/protocol';
import { bridge, request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Badge, type Tone } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { ago } from '../../components/format.ts';
import { useNow } from '../../components/useNow.ts';
import { useArrowList } from '../../keys/useArrowList.ts';
import styles from './Overview.module.css';

const stateBadge: Record<WorktreeState, { text: string; tone: Tone }> = {
  in_use: { text: 'In use', tone: 'accent' },
  unsaved: { text: 'Unsaved work', tone: 'attention' },
  pr_open: { text: 'Pull request open', tone: 'neutral' },
  safe: { text: 'Safe to remove', tone: 'done' },
  no_pr: { text: 'No pull request', tone: 'neutral' },
};

/** What a removal deletes, for the confirmation. */
function removalEffect(worktree: Worktree): string {
  const branch = worktree.branch ? ` and the local branch ${worktree.branch}` : '';
  const remote =
    worktree.pullRequest?.state === 'merged' && worktree.branch
      ? ` The remote branch goes too, if it still has only the commits of pull request #${worktree.pullRequest.number}.`
      : '';
  const moved =
    worktree.rootOf.length > 0
      ? ` ${sessionNames(worktree.rootOf)} ${worktree.rootOf.length === 1 ? 'works' : 'work'} in this folder and will continue in ${worktree.mainCheckout}.`
      : '';
  return `This deletes the folder ${worktree.path}${branch}.${remote}${moved}`;
}

/** "a", "a and b", "a, b and c". */
function sessionNames(sessions: Array<{ title: string }>): string {
  const titles = sessions.map((session) => session.title);
  return titles.length <= 1
    ? (titles[0] ?? '')
    : `${titles.slice(0, -1).join(', ')} and ${titles.at(-1)}`;
}

/** What the removal did, for the line under the tab. */
function removalNotice(worktree: Worktree, removal: WorktreeRemoval): string {
  const removed =
    removal.message ??
    `Removed ${worktree.name}${removal.remoteDeleted ? ' and its remote branch' : ''}.`;
  return removal.movedSessions.length > 0
    ? `${removed} ${sessionNames(removal.movedSessions)} now ${removal.movedSessions.length === 1 ? 'works' : 'work'} in ${worktree.mainCheckout}.`
    : removed;
}

function RemoveDialog({
  sessionId,
  worktree,
  onClose,
  onRemoved,
}: {
  sessionId: string;
  worktree: Worktree;
  onClose: () => void;
  onRemoved: (removal: WorktreeRemoval) => void;
}) {
  const remove = useAction();
  const effectId = useId();
  return (
    <Dialog
      label={`Remove ${worktree.name}?`}
      describedBy={effectId}
      onClose={onClose}
      busy={remove.busy}
      width={440}
    >
      <div className={styles.confirm}>
        <h2 className={styles.confirmTitle}>Remove {worktree.name}?</h2>
        <p id={effectId}>{removalEffect(worktree)}</p>
        <div className={styles.confirmActions}>
          <Button
            variant="ghost"
            aria-disabled={remove.busy}
            onClick={() => !remove.busy && onClose()}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            aria-disabled={remove.busy}
            onClick={() => {
              let removal: WorktreeRemoval | null = null;
              void remove
                .run(async () => {
                  removal = await request('worktrees.remove', { sessionId, path: worktree.path });
                })
                .then((ok) => ok && removal && onRemoved(removal));
            }}
          >
            Remove
          </Button>
        </div>
        <ErrorText error={remove.error} />
      </div>
    </Dialog>
  );
}

function WorktreeItem({
  sessionId,
  worktree,
  onRemove,
}: {
  sessionId: string;
  worktree: Worktree;
  onRemove: (worktree: Worktree) => void;
}) {
  const open = useAction();
  const now = useNow();
  const badge = stateBadge[worktree.state];
  const pr = worktree.pullRequest;
  return (
    <li className={styles.worktree} data-worktree>
      <div className={styles.worktreeHead}>
        <span className={styles.worktreeName} title={worktree.path}>
          {worktree.label ?? worktree.name}
        </span>
        <Badge tone={badge.tone} title={worktree.reason}>
          {badge.text}
        </Badge>
      </div>
      <div className={styles.muted}>
        {worktree.branch ?? 'detached HEAD'} · {worktree.repo}
        {worktree.createdAt > 0 && ` · made ${ago(worktree.createdAt, now)} ago`}
        {pr && (
          <>
            {' · '}
            <a
              href={pr.url}
              data-pr-state={pr.state}
              className={styles.phaseLink}
              onClick={(event) => {
                event.preventDefault();
                void bridge().openUrl(pr.url);
              }}
            >
              #{pr.number}
            </a>
          </>
        )}
      </div>
      <p className={styles.worktreeReason}>{worktree.reason}</p>
      <div className={styles.worktreeActions}>
        <Button
          size="sm"
          variant="ghost"
          aria-disabled={open.busy}
          onClick={() =>
            void open.run(() =>
              request('worktrees.openInEditor', { sessionId, path: worktree.path }),
            )
          }
        >
          Open in editor
        </Button>
        {worktree.state === 'safe' && (
          <Button size="sm" variant="ghost" onClick={() => onRemove(worktree)}>
            Remove
          </Button>
        )}
      </div>
      <ErrorText error={open.error} />
    </li>
  );
}

/**
 * The git worktrees that the session and the sessions it started made or work in, newest
 * first, with what can happen to each. Only a worktree that is safe to remove has Remove.
 */
export function Worktrees({ sessionId, worktrees }: { sessionId: string; worktrees: Worktree[] }) {
  const [removing, setRemoving] = useState<Worktree | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Down and Up move between the worktrees, and Tab goes into the one with the focus.
  const list = useRef<HTMLUListElement>(null);
  useArrowList(list, { items: '[data-worktree]', rows: true });
  return (
    <>
      {notice && <p className={styles.muted}>{notice}</p>}
      {worktrees.length === 0 ? (
        <p className={styles.empty}>The git worktrees that the session makes appear here.</p>
      ) : (
        <ul ref={list} className={styles.artifacts}>
          {worktrees.map((worktree) => (
            <WorktreeItem
              key={worktree.path}
              sessionId={sessionId}
              worktree={worktree}
              onRemove={(item) => {
                setNotice(null);
                setRemoving(item);
              }}
            />
          ))}
        </ul>
      )}
      {removing && (
        <RemoveDialog
          sessionId={sessionId}
          worktree={removing}
          onClose={() => setRemoving(null)}
          onRemoved={(removal) => {
            setNotice(removalNotice(removing, removal));
            setRemoving(null);
          }}
        />
      )}
    </>
  );
}
