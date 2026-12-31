import type { Project, Session } from '@sessionhub/protocol';
import { awaitsClear, isLive } from '../../../shared/session-state.ts';
import { needsYou } from '../../components/sessionState.ts';

export { awaitsClear };

export interface SessionGroup {
  session: Session;
  children: Session[];
}

/** A project with its sessions. */
export interface ProjectGroup {
  project: Project;
  /** The live sessions of the project, grouped as in `GroupedSessions.active`. */
  active: SessionGroup[];
  /** The ended sessions of the project, the latest ended first. */
  stopped: Session[];
}

/** The review sessions, grouped by activity as the other sessions are. */
export interface ReviewGroups {
  /** The live reviews that are not done, in the order they started. */
  active: Session[];
  /** The reviews that are done, until the owner stops or clears them, in the order they started. */
  done: Session[];
  /** The other ended reviews, the latest ended first. */
  stopped: Session[];
}

export interface GroupedSessions {
  /** Every project, in the order the projects were made, with its sessions. */
  projects: ProjectGroup[];
  active: SessionGroup[];
  /**
   * Sessions whose agent said that the work is done, open and idle or ended, until the owner
   * stops or clears them. The latest done comes first. One below an active session is in the
   * group of that session in `active` instead.
   */
  done: Session[];
  /** The other ended sessions: stopped before the work was done, or stopped or cleared from done. */
  ended: Session[];
  reviews: ReviewGroups;
}

/** True for a session that can head a group under Active. */
function isActive(session: Session): boolean {
  return isLive(session) && !awaitsClear(session);
}

/**
 * Puts each active session of `sessions` in a group under its highest active ancestor among
 * them, in tree order with the oldest sibling first, also when a session between them is not
 * active. A session with no active ancestor heads a group. The groups come oldest first. A
 * session that is not active but for which `nests` is true joins the group of its highest
 * active ancestor, and is in no group without one.
 */
function treeGroups(
  sessions: Session[],
  isActive: (session: Session) => boolean,
  nests: (session: Session) => boolean = () => false,
): SessionGroup[] {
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
  const descendants = (top: Session) => {
    const found: Session[] = [];
    const seen = new Set([top.id]);
    const visit = (parentId: string) => {
      const children = [...(childrenOf.get(parentId) ?? [])].sort(
        (a, b) => a.createdAt - b.createdAt,
      );
      for (const child of children) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        if (isActive(child) || nests(child)) found.push(child);
        visit(child.id);
      }
    };
    visit(top.id);
    return found;
  };
  return sessions
    .filter((session) => isActive(session) && !hasActiveAncestor(session))
    .sort(byStart)
    .map((session) => ({ session, children: descendants(session) }));
}

const byStart = (a: Session, b: Session) => a.createdAt - b.createdAt || a.id.localeCompare(b.id);
const latestEndFirst = (a: Session, b: Session) => (b.endedAt ?? 0) - (a.endedAt ?? 0);

/**
 * Groups sessions for the sidebar. Active sessions come first, the oldest at the top. A
 * change of state does not move a session within Active, so each row keeps its place and
 * Ctrl+Tab visits the rows in the same order each time. A session that is done moves to Done,
 * and back to Active when it works again. A done session below an active one keeps its place
 * there until the owner stops it or no session above it is active. Each active descendant of
 * an active session sits under its highest active ancestor below any review session, in tree
 * order with the oldest sibling first, also when a session between them ended. An active
 * session with no active ancestor stands alone. A review session is only in `reviews`, and a
 * session that it started stands alone. Archived sessions are left out.
 *
 * A session of one of `projects` is only in the group of its project: there a live session
 * is active, also when it is done, and an ended one is stopped. A session nests only under a
 * session of its own project. A review session stays in `reviews`, and a session whose
 * project is not in `projects` is grouped as if it had none.
 */
export function groupSessions(all: Session[], projects: Project[] = []): GroupedSessions {
  const known = new Set(projects.map((project) => project.id));
  const inProject = (session: Session) =>
    !session.review && !!session.projectId && known.has(session.projectId);
  const sessions = all.filter((session) => !session.review && !inProject(session));
  const reviews = all.filter((session) => session.review);
  const ended = sessions.filter((session) => session.state === 'ended').sort(latestEndFirst);
  const active = treeGroups(sessions, isActive, awaitsClear);
  const nested = new Set(active.flatMap((group) => group.children.map((child) => child.id)));
  const done = sessions
    .filter((session) => awaitsClear(session) && !nested.has(session.id))
    .sort((a, b) => b.done!.at - a.done!.at || (b.endedAt ?? 0) - (a.endedAt ?? 0));
  return {
    projects: [...projects]
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      .map((project) => {
        const members = all.filter(
          (session) => inProject(session) && session.projectId === project.id,
        );
        return {
          project,
          active: treeGroups(members, isLive),
          stopped: members.filter((session) => session.state === 'ended').sort(latestEndFirst),
        };
      }),
    active,
    done,
    ended: ended.filter((session) => !awaitsClear(session)),
    reviews: {
      active: reviews.filter(isActive).sort(byStart),
      done: reviews.filter(awaitsClear).sort(byStart),
      stopped: reviews
        .filter((session) => session.state === 'ended' && !awaitsClear(session))
        .sort(latestEndFirst),
    },
  };
}

const rowsOf = (groups: SessionGroup[]) =>
  groups.flatMap((group) => [group.session.id, ...group.children.map((child) => child.id)]);

/**
 * The order in which keyboard navigation visits sessions, as the sidebar lists them: the
 * active sessions of each project that `folded` does not fold, then the other active
 * sessions, then the active review sessions.
 */
export function navigationOrder(
  grouped: GroupedSessions,
  folded: (projectId: string) => boolean = () => false,
): string[] {
  return [
    ...grouped.projects.flatMap((group) => (folded(group.project.id) ? [] : rowsOf(group.active))),
    ...rowsOf(grouped.active),
    ...grouped.reviews.active.map((session) => session.id),
  ];
}

/**
 * The sessions that need the owner, in the order of the sidebar. It holds the sessions of a
 * folded project and the stopped reviews too, which `navigationOrder` can leave out.
 */
export function needsYouOrder(grouped: GroupedSessions): string[] {
  const groups = [...grouped.projects.flatMap((group) => group.active), ...grouped.active];
  const { active, done, stopped } = grouped.reviews;
  return [
    ...groups.flatMap(({ session, children }) => [session, ...children]),
    ...active,
    ...done,
    ...stopped,
  ]
    .filter(needsYou)
    .map((session) => session.id);
}
