import type { Session } from '@sessionhub/protocol';
import { isDone, isLive } from '../../components/sessionState.ts';

export interface SessionGroup {
  session: Session;
  children: Session[];
}

export interface GroupedSessions {
  active: SessionGroup[];
  /**
   * Sessions whose agent said that the work is done, open and idle or ended, until the owner
   * stops or clears them. The latest done comes first.
   */
  done: Session[];
  /** The other ended sessions: stopped before the work was done, or stopped or cleared from done. */
  ended: Session[];
  /** The review sessions, live and ended, in the order they started. */
  reviews: Session[];
}

/** True for a session that the sidebar lists under Done. */
function listedDone(session: Session): boolean {
  return isDone(session) && session.done?.clearedAt === null;
}

/** True for a session that the sidebar lists under Active. */
function isActive(session: Session): boolean {
  return isLive(session) && !listedDone(session);
}

/**
 * Groups sessions for the sidebar. Active sessions come first, the oldest at the top. A
 * change of state does not move a session within Active, so each row keeps its place and
 * Ctrl+Tab visits the rows in the same order each time. A session that is done moves to Done,
 * and back to Active when it works again. Each active descendant of an active session sits under
 * its highest active ancestor below any review session, in tree order with the oldest sibling
 * first, also when a session between them ended. A session with no active ancestor stands alone. A review
 * session is only in `reviews`, and a session that it started stands alone. Archived
 * sessions are left out.
 */
export function groupSessions(all: Session[]): GroupedSessions {
  const sessions = all.filter((session) => !session.review);
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const childrenOf = new Map<string, Session[]>();
  for (const session of sessions) {
    if (!session.parentId || !byId.has(session.parentId)) continue;
    childrenOf.set(session.parentId, [...(childrenOf.get(session.parentId) ?? []), session]);
  }
  const hasActiveAncestor = (session: Session) => {
    const seen = new Set([session.id]);
    for (let id = session.parentId; id && !seen.has(id); id = byId.get(id)?.parentId ?? null) {
      seen.add(id);
      const ancestor = byId.get(id);
      if (ancestor && isActive(ancestor)) return true;
    }
    return false;
  };
  const activeDescendants = (top: Session) => {
    const found: Session[] = [];
    const seen = new Set([top.id]);
    const visit = (parentId: string) => {
      const children = [...(childrenOf.get(parentId) ?? [])].sort(
        (a, b) => a.createdAt - b.createdAt,
      );
      for (const child of children) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        if (isActive(child)) found.push(child);
        visit(child.id);
      }
    };
    visit(top.id);
    return found;
  };
  const ended = sessions
    .filter((session) => session.state === 'ended')
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
  const done = sessions
    .filter(listedDone)
    .sort((a, b) => b.done!.at - a.done!.at || (b.endedAt ?? 0) - (a.endedAt ?? 0));
  const tops = sessions.filter((session) => isActive(session) && !hasActiveAncestor(session));
  const order = (a: Session, b: Session) => a.createdAt - b.createdAt || a.id.localeCompare(b.id);
  return {
    active: tops.sort(order).map((session) => ({ session, children: activeDescendants(session) })),
    done,
    ended: ended.filter((session) => !listedDone(session)),
    reviews: all.filter((session) => session.review && session.state !== 'archived').sort(order),
  };
}

/**
 * The order in which keyboard navigation visits sessions, as the sidebar lists them: the
 * active sessions, then the live review sessions.
 */
export function navigationOrder(grouped: GroupedSessions): string[] {
  return [
    ...grouped.active.flatMap((group) => [
      group.session.id,
      ...group.children.map((child) => child.id),
    ]),
    ...grouped.reviews.filter(isLive).map((session) => session.id),
  ];
}
