import type {
  AutoFixedEntry,
  HostItem,
  HostState,
  Session,
  WaitingEntry,
} from '@sessionhub/protocol';
import { isLive } from '../../../shared/session-state.ts';
import type { ConversationFilter } from './conversation.ts';

export type GitFilter = 'all' | 'waiting' | 'autoFixed' | 'pr' | 'issue';

export const filterLabels: Record<GitFilter, string> = {
  all: 'All',
  waiting: 'Waits for me',
  autoFixed: 'Auto-fixed',
  pr: 'Pull requests',
  issue: 'Issues',
};

export const gitFilters = Object.keys(filterLabels) as GitFilter[];

/** The items that the filter shows, in the order of the list. */
export function filterItems(items: HostItem[], filter: GitFilter): HostItem[] {
  if (filter === 'waiting') return items.filter((item) => item.waiting.length > 0);
  if (filter === 'autoFixed') return items.filter((item) => item.autoFixed.length > 0);
  if (filter === 'pr' || filter === 'issue') return items.filter((item) => item.kind === filter);
  return items;
}

/**
 * The session that the Git tab of the session `sessionId` lists an item under: its owner
 * session, when that session is in the tree of the tab. The owner can be outside the tree.
 * The item then goes under the session of the tab when that session lists it, else under
 * the first session of the tree that lists it.
 */
export function sourceSession(item: HostItem, sessionId: string): string {
  if (item.sessionIds.includes(item.ownerSessionId)) return item.ownerSessionId;
  if (item.sessionIds.includes(sessionId)) return sessionId;
  return item.sessionIds[0] ?? item.ownerSessionId;
}

export interface SessionGroup {
  sessionId: string;
  /** "This session" for the session of the tab, else the title of the session. */
  title: string;
  items: HostItem[];
}

/**
 * The items by their session, for the Git tab of the session `sessionId`. The group of that
 * session comes first, and the other groups follow in the order of their first item. The
 * items of a group keep their order. A session with no title in `titles` shows as "Another
 * session". No group is empty.
 */
export function sessionGroups(
  items: HostItem[],
  sessionId: string,
  titles: ReadonlyMap<string, string>,
): SessionGroup[] {
  const groups = new Map<string, SessionGroup>();
  for (const item of items) {
    const id = sourceSession(item, sessionId);
    const group = groups.get(id) ?? {
      sessionId: id,
      title: id === sessionId ? 'This session' : (titles.get(id) ?? 'Another session'),
      items: [],
    };
    group.items.push(item);
    groups.set(id, group);
  }
  const own = groups.get(sessionId);
  groups.delete(sessionId);
  return [...(own ? [own] : []), ...groups.values()];
}

/**
 * The items that signal on the Git tab of the session `sessionId`. A child session that is
 * live signals its own items, so the tab counts them only after the child ended or was archived.
 */
export function signalingItems(
  items: HostItem[],
  sessionId: string,
  sessions: Pick<Session, 'id' | 'state'>[],
): HostItem[] {
  const live = new Set(sessions.filter(isLive).map((session) => session.id));
  return items.filter((item) => {
    const source = sourceSession(item, sessionId);
    return source === sessionId || !live.has(source);
  });
}

/** How many entries wait for the owner on all the items. */
export function waitingCount(items: HostItem[]): number {
  return items.reduce((sum, item) => sum + item.waiting.length, 0);
}

export type ItemState =
  'open' | 'draft' | 'merged' | 'closed' | 'completed' | 'not_planned' | 'unknown';

/**
 * The state of an item, or "unknown" before its first read. A closed issue is completed
 * unless its host says that it closed as not planned, so a host with no close reason
 * shows its closed issues as completed.
 */
export function itemState(item: HostItem): ItemState {
  if (item.pullRequest) return item.pullRequest.state;
  if (!item.issue) return 'unknown';
  if (item.issue.state === 'open') return 'open';
  return item.issue.stateReason === 'not_planned' ? 'not_planned' : 'completed';
}

export const stateLabels: Record<ItemState, string> = {
  open: 'Open',
  draft: 'Draft',
  merged: 'Merged',
  closed: 'Closed',
  completed: 'Closed as completed',
  not_planned: 'Closed as not planned',
  unknown: 'Not read yet',
};

/**
 * The banner over an item: a merge conflict, a merged or a closed pull request, or a closed
 * issue. A completed issue has the tone of a merged pull request.
 */
export function banner(
  item: HostItem,
): { tone: 'conflict' | 'merged' | 'closed' | 'not_planned'; text: string } | null {
  const state = itemState(item);
  if (state === 'merged') return { tone: 'merged', text: 'This pull request is merged.' };
  if (state === 'closed') return { tone: 'closed', text: 'This pull request is closed.' };
  if (state === 'completed') return { tone: 'merged', text: 'This issue is closed as completed.' };
  if (state === 'not_planned')
    return { tone: 'not_planned', text: 'This issue is closed as not planned.' };
  if (item.pullRequest?.mergeable === 'conflicting')
    return {
      tone: 'conflict',
      text: `This branch has conflicts with ${item.pullRequest.baseRefName}. It cannot merge until they are resolved.`,
    };
  return null;
}

export type ItemTab = 'summary' | 'conversation' | 'conflicts' | 'commits' | 'checks' | 'pulls';

export const itemTabLabels: Record<ItemTab, string> = {
  summary: 'Summary',
  conversation: 'Conversation',
  conflicts: 'Conflicts',
  commits: 'Commits',
  checks: 'Checks',
  pulls: 'Pull requests',
};

/** What waits for the owner on an item, and the discussions in which a session owes an answer. */
export function openEntries(item: HostItem): WaitingEntry[] {
  return [...item.waiting, ...(item.withAgent ?? [])];
}

/** The finished fix of the merge conflicts that the owner did not review. */
export function fixedConflict(item: HostItem): AutoFixedEntry | undefined {
  return item.autoFixed.find((entry) => entry.id === 'conflict');
}

/** An agent id such as "codex" as a name. */
export function agentLabel(agent: string): string {
  return agent.charAt(0).toUpperCase() + agent.slice(1);
}

/** The tabs of an item. Conflicts stays while its discussion or the review of its fix is open. */
export function itemTabs(item: HostItem): ItemTab[] {
  if (item.kind === 'issue') return ['summary', 'conversation', 'pulls'];
  const tabs: ItemTab[] = ['summary', 'conversation'];
  if (
    item.pullRequest?.mergeable === 'conflicting' ||
    openEntries(item).some((entry) => entry.kind === 'conflict' && entry.discussion) ||
    fixedConflict(item)
  )
    tabs.push('conflicts');
  tabs.push('commits', 'checks');
  return tabs;
}

/** What a click on a row of the action list does. */
export type RowAction =
  | { kind: 'browser'; url: string }
  | { kind: 'tab'; tab: ItemTab; filter?: ConversationFilter }
  | null;

export interface ActionRow {
  id: 'waiting' | 'autoFixed' | 'issues' | 'merge' | 'checks';
  label: string;
  /** The state, such as "2 wait for you" or "Needs 1 approval". */
  value: string;
  /** What a click does, such as "Merge on GitHub". Null for a row that does nothing. */
  hint: string | null;
  tone: 'waiting' | 'fixed' | 'good' | 'bad' | 'neutral';
  /** The entries that the row counts, shown as the badge of the list row in place of the value. */
  count?: number;
  action: RowAction;
}

/** The action list at the top of the Summary of an item. */
export function actionRows(item: HostItem): ActionRow[] {
  const host = item.hostName;
  const browse = { kind: 'browser' as const, url: item.url };
  const waiting = item.waiting.length;
  const fixed = item.autoFixed.length;
  const entries = (count: number) => `${count} ${count === 1 ? 'entry' : 'entries'}`;
  const rows: ActionRow[] = [
    {
      id: 'waiting',
      label: 'Waits for you',
      value: waiting === 0 ? 'Nothing' : entries(waiting),
      hint: waiting === 0 ? null : 'Open them',
      tone: waiting === 0 ? 'neutral' : 'waiting',
      ...(waiting === 0 ? {} : { count: waiting }),
      action:
        waiting === 0
          ? null
          : waiting === 1 && item.waiting[0]?.kind === 'conflict'
            ? { kind: 'tab', tab: 'conflicts' }
            : { kind: 'tab', tab: 'conversation', filter: 'waiting' },
    },
    {
      id: 'autoFixed',
      label: 'Auto-fixed',
      value: fixed === 0 ? 'Nothing' : entries(fixed),
      hint: fixed === 0 ? null : 'Review them',
      tone: fixed === 0 ? 'neutral' : 'fixed',
      ...(fixed === 0 ? {} : { count: fixed }),
      action:
        fixed === 0
          ? null
          : fixed === 1 && fixedConflict(item)
            ? { kind: 'tab', tab: 'conflicts' }
            : { kind: 'tab', tab: 'conversation', filter: 'autoFixed' },
    },
  ];
  const links = item.pullRequest?.issues ?? item.issue?.pullRequests ?? [];
  if (links.length > 0)
    rows.push({
      id: 'issues',
      label: item.kind === 'pr' ? 'Linked issues' : 'Pull requests',
      value: links.map((link) => `#${link.number}`).join(', '),
      hint: item.kind === 'pr' ? 'Open them below the title' : 'See them',
      tone: 'neutral',
      action: item.kind === 'issue' ? { kind: 'tab', tab: 'pulls' } : null,
    });
  const status = item.mergeStatus;
  const pr = item.pullRequest;
  if (status && pr) {
    const merge: Record<typeof status.kind, Pick<ActionRow, 'hint' | 'tone' | 'action'>> = {
      merged: { hint: null, tone: 'good', action: null },
      closed: { hint: null, tone: 'neutral', action: null },
      draft: { hint: `Mark it ready on ${host}`, tone: 'neutral', action: browse },
      conflicts: {
        hint: 'See the conflicts',
        tone: 'bad',
        action: { kind: 'tab', tab: 'conflicts' },
      },
      changes_requested: { hint: `See the review on ${host}`, tone: 'bad', action: browse },
      failed_check: { hint: 'See the checks', tone: 'bad', action: { kind: 'tab', tab: 'checks' } },
      needs_approval: { hint: `Ask for a review on ${host}`, tone: 'waiting', action: browse },
      checks_running: {
        hint: 'See the checks',
        tone: 'neutral',
        action: { kind: 'tab', tab: 'checks' },
      },
      ready: { hint: `Merge on ${host}`, tone: 'good', action: browse },
    };
    rows.push({ id: 'merge', label: 'Merge', value: status.text, ...merge[status.kind] });
    const count = (state: string) => pr.checks.filter((check) => check.state === state).length;
    const parts = [
      count('failed') && `${count('failed')} failed`,
      count('running') && `${count('running')} running`,
      count('passed') && `${count('passed')} passed`,
    ].filter(Boolean);
    rows.push({
      id: 'checks',
      label: 'Checks',
      value: parts.length === 0 ? 'None' : parts.join(', '),
      hint: parts.length === 0 ? null : 'See the checks',
      tone: count('failed')
        ? 'bad'
        : count('running')
          ? 'neutral'
          : parts.length
            ? 'good'
            : 'neutral',
      action: parts.length === 0 ? null : { kind: 'tab', tab: 'checks' },
    });
  }
  return rows;
}

/** The message for a host that the daemon cannot read, or null when every host reads. */
export function hostProblem(hosts: HostState[]): string | null {
  const broken = hosts.find((host) => host.error);
  if (broken) return broken.error;
  const limited = hosts.find((host) => host.rateLimitedUntil && host.rateLimitedUntil > Date.now());
  if (limited)
    return `${limited.hostName} limits requests until ${new Date(limited.rateLimitedUntil!).toLocaleTimeString()}. The list shows the last read.`;
  return null;
}

/** A key event, or the fields of one that step reads. */
type KeyLike = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>;

/**
 * Moves the selection of a list of `count` entries with the arrow keys, Home and End. A key
 * event with Shift, Alt, Ctrl or Meta gives null.
 */
export function step(
  key: string | KeyLike,
  index: number,
  count: number,
  back: string,
  forward: string,
): number | null {
  if (typeof key !== 'string') {
    // A Shift move that no part or zone takes reaches the list handlers (App.tsx moveFocus),
    // and it must not move the selection.
    if (key.shiftKey || key.altKey || key.ctrlKey || key.metaKey) return null;
    key = key.key;
  }
  if (count === 0) return null;
  if (key === back) return Math.max(0, index - 1);
  if (key === forward) return Math.min(count - 1, index + 1);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}
