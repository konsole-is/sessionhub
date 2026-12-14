import type { Session } from '@sessionhub/protocol';
import { isLive } from '../../components/sessionState.ts';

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

/**
 * Groups sessions for the sidebar. Active sessions come first, the ones that need the
 * owner at the top, then the newest. Each live descendant of an active session sits under
 * its highest live ancestor, in tree order with the oldest sibling first, also when a
 * session between them ended. A session with no live ancestor stands alone. Archived
 * sessions are left out.
 */
export function groupSessions(sessions: Session[]): GroupedSessions {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const childrenOf = new Map<string, Session[]>();
  for (const session of sessions) {
    if (!session.parentId || !byId.has(session.parentId)) continue;
    childrenOf.set(session.parentId, [...(childrenOf.get(session.parentId) ?? []), session]);
  }
  const hasLiveAncestor = (session: Session) => {
    const seen = new Set([session.id]);
    for (let id = session.parentId; id && !seen.has(id); id = byId.get(id)?.parentId ?? null) {
      seen.add(id);
      const ancestor = byId.get(id);
      if (ancestor && isLive(ancestor)) return true;
    }
    return false;
  };
  const liveDescendants = (top: Session) => {
    const found: Session[] = [];
    const seen = new Set([top.id]);
    const visit = (parentId: string) => {
      const children = [...(childrenOf.get(parentId) ?? [])].sort(
        (a, b) => a.createdAt - b.createdAt,
      );
      for (const child of children) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        if (isLive(child)) found.push(child);
        visit(child.id);
      }
    };
    visit(top.id);
    return found;
  };
  const tops = sessions.filter((session) => isLive(session) && !hasLiveAncestor(session));
  const order = (a: Session, b: Session) =>
    urgency[a.state] - urgency[b.state] || b.updatedAt - a.updatedAt;
  return {
    active: tops.sort(order).map((session) => ({ session, children: liveDescendants(session) })),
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
