import type { Session, SessionState } from '@sessionhub/protocol';

export const stateLabel: Record<SessionState, string> = {
  starting: 'Starting',
  working: 'Working',
  needs_you: 'Needs you',
  idle: 'Idle',
  waiting: 'Waiting',
  ended: 'Ended',
  archived: 'Archived',
};

/** True until a session ends or is archived. */
export function isLive(session: Pick<Session, 'state'>): boolean {
  return session.state !== 'ended' && session.state !== 'archived';
}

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

/**
 * What a session waits for when it needs the owner, what it waits on when it waits on
 * outside work, otherwise the name of its state.
 */
export function statusText(session: Pick<Session, 'state' | 'attention'>): string {
  if (session.state === 'needs_you' && session.attention) return session.attention;
  if (session.state === 'waiting' && session.attention) return `Waiting: ${session.attention}`;
  return stateLabel[session.state];
}
