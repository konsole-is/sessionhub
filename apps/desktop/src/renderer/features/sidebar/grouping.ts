import type { Session } from '@sessionhub/protocol';

export interface SessionGroup {
  session: Session;
  children: Session[];
}

export interface GroupedSessions {
  active: SessionGroup[];
  ended: Session[];
}

const urgency: Record<Session['state'], number> = {
  needs_you: 0,
  working: 1,
  starting: 1,
  idle: 2,
  ended: 3,
  archived: 4,
};

const isActive = (session: Session) => session.state !== 'ended' && session.state !== 'archived';

/**
 * Groups sessions for the sidebar. Active sessions come first, the ones that need the
 * owner at the top, then the newest. A child sits under its parent while the parent
 * is active, and stands alone otherwise. Archived sessions are left out.
 */
export function groupSessions(sessions: Session[]): GroupedSessions {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const childrenOf = new Map<string, Session[]>();
  const tops: Session[] = [];
  for (const session of sessions) {
    if (!isActive(session)) continue;
    const parent = session.parentId ? byId.get(session.parentId) : undefined;
    if (parent && isActive(parent))
      childrenOf.set(parent.id, [...(childrenOf.get(parent.id) ?? []), session]);
    else tops.push(session);
  }
  const order = (a: Session, b: Session) =>
    urgency[a.state] - urgency[b.state] || b.updatedAt - a.updatedAt;
  return {
    active: tops.sort(order).map((session) => ({
      session,
      children: (childrenOf.get(session.id) ?? []).sort((a, b) => a.createdAt - b.createdAt),
    })),
    ended: sessions
      .filter((session) => session.state === 'ended')
      .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0)),
  };
}

/** The order in which keyboard navigation visits sessions: as the sidebar lists them. */
export function navigationOrder(grouped: GroupedSessions): string[] {
  return grouped.active.flatMap((group) => [
    group.session.id,
    ...group.children.map((child) => child.id),
  ]);
}
