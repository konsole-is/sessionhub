import type { Session, SessionState } from '@sessionhub/protocol';
import { awaitsClear, dotState, hasPrompt, isDone, isLive } from './session-state.ts';

/** What the tray icon and its menu show. */
export interface TrayView {
  /** The number of sessions that need the owner. */
  waiting: number;
  /** The number of sessions whose agent works. */
  working: number;
  summary: string;
  rows: (Pick<Session, 'id' | 'title' | 'state'> & {
    /** How the pull request of a review that is done ended. */
    ended?: NonNullable<Session['review']>['ended'];
  })[];
  /** The number of sessions that `rows` leaves out. */
  more: number;
}

const MAX_ROWS = 8;
const order: SessionState[] = ['needs_you', 'working', 'starting', 'waiting', 'idle'];

/** The view of the sessions that the floating panel lists too. Null means that they are unknown. */
export function trayView(sessions: Session[] | null): TrayView {
  if (!sessions) return { waiting: 0, working: 0, summary: 'Connecting…', rows: [], more: 0 };
  const active = sessions
    .filter((session) => isLive(session) && (session.review || !awaitsClear(session)))
    .sort((a, b) => order.indexOf(dotState(a)) - order.indexOf(dotState(b)));
  const waiting = active.filter(hasPrompt).length;
  const working = active.filter(({ state }) => state === 'working' || state === 'starting').length;
  const parts = [
    waiting > 0 && `${waiting} need${waiting === 1 ? 's' : ''} you`,
    working > 0 && `${working} working`,
  ].filter(Boolean);
  const rows = active.slice(0, MAX_ROWS).map((session) => {
    const { id, title, review } = session;
    return {
      id,
      title,
      state: dotState(session),
      ...(!hasPrompt(session) && isDone(session) && review?.ended && { ended: review.ended }),
    };
  });
  return {
    waiting,
    working,
    summary: parts.join(', ') || 'No agent is working',
    rows,
    more: active.length - rows.length,
  };
}
