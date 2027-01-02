import type { IssueDetail, PullRequestDetail } from '@sessionhub/protocol';
import { itemKey, type ItemRef } from '../hosts/code-host.ts';
import type { HostItemRecord, TrackedItem } from '../store/store.ts';

const MINUTE = 60_000;

/** A pull request or an issue that one or more sessions work on. */
export interface ItemMember {
  key: string;
  ref: ItemRef;
  url: string;
  /** The sessions that list it, with the time each one added it. */
  sessions: Map<string, number>;
  /** The pull request artifacts that keep its status, empty for an issue or a linked item. */
  artifacts: TrackedItem[];
  /**
   * The session that hears of it: the last one that added it, but a child session comes before
   * its ancestors until it ends. For a linked item, the owner of the first pull request that names it.
   */
  ownerSessionId: string;
  /** When the owner added it, which orders the list. */
  addedAt: number;
  /** True when no session added it, and a pull request of a session names it. */
  linkedOnly: boolean;
}

/** Whether `entry` leaves the item that both list to `other`, a session of the same tree. */
const yieldsTo = (entry: TrackedItem, other: TrackedItem): boolean =>
  !other.ended &&
  (other.ancestorIds.includes(entry.sessionId) ||
    (entry.ended && entry.ancestorIds.includes(other.sessionId)));

/** The entry of the session that owns the item that all of `entries` list. */
function ownerOf(entries: TrackedItem[]): TrackedItem {
  const own = entries.filter((entry) => !entries.some((other) => yieldsTo(entry, other)));
  // A cycle in the parent links leaves no entry.
  return (own.length > 0 ? own : entries).reduce((last, entry) =>
    entry.createdAt > last.createdAt ? entry : last,
  );
}

/**
 * The items that the sessions of `tracked` work on, by key: their pull request and issue
 * artifacts, and the issues that those pull requests close or mention. `keep` also holds
 * the keys of the mentions that a read found to be pull requests, so that their reads
 * stay and they are not read again.
 */
export function itemMembers(
  tracked: TrackedItem[],
  rows: ReadonlyMap<string, HostItemRecord>,
  parseItemUrl: (url: string) => ItemRef | null,
): { members: Map<string, ItemMember>; keep: Set<string>; entriesOf: Map<string, TrackedItem[]> } {
  const members = new Map<string, ItemMember>();
  const entriesOf = new Map<string, TrackedItem[]>();
  for (const entry of tracked) {
    const ref = parseItemUrl(entry.url);
    if (!ref) continue;
    const key = itemKey(ref);
    const member = members.get(key) ?? {
      key,
      ref,
      url: entry.url,
      sessions: new Map<string, number>(),
      artifacts: [],
      ownerSessionId: entry.sessionId,
      addedAt: entry.createdAt,
      linkedOnly: false,
    };
    member.sessions.set(
      entry.sessionId,
      Math.max(member.sessions.get(entry.sessionId) ?? 0, entry.createdAt),
    );
    if (ref.kind === 'pr') member.artifacts.push(entry);
    members.set(key, member);
    entriesOf.set(key, [...(entriesOf.get(key) ?? []), entry]);
  }
  for (const [key, entries] of entriesOf) {
    const owner = ownerOf(entries);
    const member = members.get(key)!;
    member.ownerSessionId = owner.sessionId;
    member.addedAt = owner.createdAt;
  }
  const keep = new Set(members.keys());
  for (const member of [...members.values()]) {
    const row = rows.get(member.key);
    if (row?.kind !== 'pr' || !row.detail) continue;
    for (const link of (row.detail as PullRequestDetail).issues ?? []) {
      const parsed = parseItemUrl(link.url);
      if (!parsed) continue;
      const key = itemKey(parsed);
      keep.add(key);
      const known = rows.get(key)?.kind ?? null;
      if (known === 'pr') continue;
      const linked = members.get(key);
      if (linked && !linked.linkedOnly) continue;
      const entry = linked ?? {
        key,
        ref: { ...parsed, kind: link.closes ? 'issue' : known },
        url: link.url,
        sessions: new Map<string, number>(),
        artifacts: [],
        ownerSessionId: member.ownerSessionId,
        addedAt: member.addedAt,
        linkedOnly: true,
      };
      for (const [sessionId, at] of member.sessions)
        entry.sessions.set(sessionId, Math.max(entry.sessions.get(sessionId) ?? 0, at));
      members.set(key, entry);
    }
  }
  return { members, keep, entriesOf };
}

/** A merged or closed pull request, or a closed issue. */
export function isFinal(detail: PullRequestDetail | IssueDetail | null): boolean {
  return detail?.state === 'merged' || detail?.state === 'closed';
}

export interface Intervals {
  liveMinutes: number;
  idleMinutes: number;
}

/**
 * Whether the poll reads an item now. An item is read at the live interval while one of
 * its sessions runs or one of its checks runs, and at the idle interval otherwise. An item
 * that the host did not find waits the idle interval. A merged or closed item is read one
 * more time after a read finds it so, and then no more; an item that was never open is not
 * read again.
 */
export function isDue(
  member: ItemMember,
  row: HostItemRecord | undefined,
  now: number,
  intervals: Intervals,
  live: (sessionId: string) => boolean,
): boolean {
  if (!row || row.fetchedAt === null) {
    return row?.missingAt == null || now - row.missingAt >= intervals.idleMinutes * MINUTE;
  }
  if (isFinal(row.detail)) return row.seenOpen && row.finalReads < 2;
  const checksRun =
    row.kind === 'pr' &&
    ((row.detail as PullRequestDetail | null)?.checks ?? []).some(
      (check) => check.state === 'running',
    );
  const minutes =
    checksRun || [...member.sessions.keys()].some(live)
      ? intervals.liveMinutes
      : intervals.idleMinutes;
  return now - row.fetchedAt >= minutes * MINUTE;
}
