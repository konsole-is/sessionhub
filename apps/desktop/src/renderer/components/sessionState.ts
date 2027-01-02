import type { Session, SessionState } from '@sessionhub/protocol';
import { endLabel, isDone, isLive } from '../../shared/session-state.ts';
import { agentLabel } from './format.ts';

export { endLabel, isDone, isLive };

export const stateLabel: Record<SessionState, string> = {
  starting: 'Starting',
  working: 'Working',
  needs_you: 'Needs you',
  idle: 'Idle',
  waiting: 'Waiting',
  ended: 'Ended',
  archived: 'Archived',
};

/**
 * The number of live sessions below the session with the id `id`: the sessions that it
 * started, the sessions that they started, and so on. It counts a live session below an
 * ended one too.
 */
export function liveBelow(sessions: Pick<Session, 'id' | 'parentId' | 'state'>[], id: string) {
  const seen = new Set([id]);
  let count = 0;
  for (let level = [id]; level.length > 0;) {
    const next: string[] = [];
    for (const session of sessions) {
      if (!session.parentId || !level.includes(session.parentId) || seen.has(session.id)) continue;
      seen.add(session.id);
      next.push(session.id);
      if (isLive(session)) count += 1;
    }
    level = next;
  }
  return count;
}

/** True for a review whose pull request changed while its agent does not run. */
function reviewStopped({ state, review }: Pick<Session, 'state' | 'review'>): boolean {
  return (
    review?.turn === 'stopped' && (state === 'idle' || state === 'waiting' || state === 'ended')
  );
}

/** True for a session that the sidebar shows as one that needs the owner. */
export function needsYou(session: Pick<Session, 'state' | 'done' | 'review'>): boolean {
  if (session.state === 'needs_you') return true;
  const inDoneGroup = session.done?.clearedAt === null;
  return reviewStopped(session) && !session.review?.ended && !inDoneGroup;
}

/** Whose turn it is in a review where nothing else happens, or null when its state says more. */
function turnText({
  state,
  agent,
  review,
}: Pick<Session, 'state' | 'review'> & { agent?: string }) {
  const turn = review?.turn;
  if (state === 'idle' || state === 'ended' || state === 'waiting') {
    if (turn === 'verifying') return 'Waiting to verify the pull request target';
    if (turn === 'discussion') return 'Waiting for the latest discussion from GitHub';
  }
  if (reviewStopped({ state, review }))
    return 'Needs you: the pull request changed, and the agent does not run';
  if (turn === 'agent' && (state === 'idle' || state === 'waiting'))
    return `${agent ? agentLabel(agent) : 'The agent'} is checking`;
  if (state !== 'idle') return null;
  if (turn === 'author') return 'Waiting for the author';
  return turn === 'approved' ? 'Approved' : null;
}

/**
 * What a session waits for when it needs the owner, what it waits on when it waits on
 * outside work, "Done" when it is done, with how the pull request of a review ended, whose turn
 * it is in a review, otherwise the name of its state.
 */
export function statusText(
  session: Pick<Session, 'state' | 'attention' | 'done' | 'review'> & { agent?: string },
): string {
  if (session.state === 'needs_you' && session.attention) return session.attention;
  if (isDone(session) && !needsYou(session))
    return session.review?.ended ? `Done · ${endLabel[session.review.ended]}` : 'Done';
  const turn = turnText(session);
  if (turn) return turn;
  if (session.state === 'waiting' && session.attention) return `Waiting: ${session.attention}`;
  return stateLabel[session.state];
}
