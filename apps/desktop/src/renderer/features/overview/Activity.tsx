import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  isFromOwner,
  type Activity as Entry,
  type ActivityFilter,
  type ActivityPage,
} from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { Chip, ChipRow } from '../../components/Chip.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { when } from '../../components/format.ts';
import { useArrowList } from '../../keys/useArrowList.ts';
import styles from './Overview.module.css';

/** Remembers the chosen filter, for every session and the next start. */
const FILTER = 'sessionhub.activityFilter';
const listeners = new Set<() => void>();
function subscribeFilter(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const ASKED = 'You asked: ';

export const activityActions =
  ':is(button:enabled, a[href], summary):not(details:not([open]) > :not(summary), details:not([open]) > :not(summary) *)';

/** The entry with its kind, which an older daemon leaves out. */
function withKind(entry: Entry): Entry {
  if (entry.kind || !entry.text.startsWith(ASKED)) return entry;
  const text = entry.text.slice(ASKED.length);
  return isFromOwner(text) ? { ...entry, kind: 'message', text } : entry;
}

/** How many messages of the owner after entry look the same as it. Activity goes newest first. */
export function newerAlike(
  activity: Entry[],
  entry: Entry,
  alike: (a: string, b: string) => boolean,
): number {
  return activity
    .slice(
      0,
      activity.findIndex(({ id }) => id === entry.id),
    )
    .map(withKind)
    .filter(
      (other) =>
        other.kind === 'message' &&
        other.sessionId === entry.sessionId &&
        alike(other.text, entry.text),
    ).length;
}

/** Moves the agent terminal to a message of the owner. */
export interface MessageJump {
  /** The newest owner message known to the overview, if the daemon supplied a summary. */
  latestOwnerMessageId?: number | null;
  ownerMessageMaxId?: number | null;
  /** The entry that the terminal moves to or shows, or null. */
  entryId: number | null;
  /** True when the terminal does not have that message. */
  missing: boolean;
  /** Includes every loaded page so the terminal can skip newer copies of the same text. */
  onJump: (entry: Entry, activity: Entry[]) => void;
}

/**
 * What the session did and what the owner sent to it, newest first, with a filter for the
 * messages of the owner. A message that the owner sent to a session below this one is an
 * entry like the others. With jump, only the owner’s messages to this session become buttons.
 * Up and Down move between the actions of the request and the messages that have buttons.
 */
export function Activity({
  sessionId,
  activity,
  paged = false,
  visible = true,
  jump,
  request,
}: {
  sessionId: string;
  activity: Entry[];
  paged?: boolean;
  visible?: boolean;
  jump?: MessageJump;
  request?: ReactNode;
}) {
  const filter = useSyncExternalStore<ActivityFilter>(subscribeFilter, () =>
    localStorage.getItem(FILTER) === 'mine' ? 'mine' : 'all',
  );
  const list = useRef<HTMLDivElement>(null);
  useArrowList(list, {
    items: `${activityActions}, [data-agent-request]:focus, [data-agent-request]:not(:has(button, a[href], summary))`,
    rows: true,
  });
  const choose = (next: ActivityFilter) => {
    localStorage.setItem(FILTER, next);
    for (const listener of listeners) listener();
  };
  const listProps = { sessionId, filter, jump };
  return (
    <div className={styles.activityPane}>
      <ChipRow>
        <Chip pressed={filter === 'all'} onClick={() => choose('all')}>
          All
        </Chip>
        <Chip pressed={filter === 'mine'} onClick={() => choose('mine')}>
          My messages
        </Chip>
      </ChipRow>
      <div ref={list} style={{ display: 'contents' }}>
        {request && <div className={styles.pinned}>{request}</div>}
        {paged ? (
          <PagedActivity key={sessionId + ':' + filter} {...listProps} visible={visible} />
        ) : (
          <ActivityList {...listProps} entries={activity.map(withKind)} />
        )}
      </div>
    </div>
  );
}

interface ListProps {
  sessionId: string;
  filter: ActivityFilter;
  jump?: MessageJump;
}

interface ExpandedActivity extends ActivityPage {
  first: ActivityPage;
  limit: number;
}

function retained(entries: Entry[], first: ActivityPage) {
  const limits = first.retention;
  if (!limits) return entries;
  const counts = new Map<string, number>();
  return entries.filter(({ sessionId, kind = 'event' }) => {
    const key = kind + ':' + sessionId;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count <= limits[kind];
  });
}

function refresh(first: ActivityPage, loaded: ExpandedActivity): ExpandedActivity | undefined {
  if (!first.hasOlder) return;
  // Delayed hooks keep their original timestamps. A new ID below the first page
  // means we can no longer count repeated messages from the cached pages.
  const known = Math.max(loaded.first.olderMaxId ?? 0, ...loaded.first.entries.map(({ id }) => id));
  if (first.olderMaxId && first.olderMaxId > known) return;
  const boundary = first.entries.at(-1)?.id;
  const overlap = loaded.entries.findIndex(({ id }) => id === boundary);
  // A burst can replace the whole first page. A gap would send a jump to the wrong occurrence.
  if (overlap < 0) return;
  const entries = retained([...first.entries, ...loaded.entries.slice(overlap + 1)], first);
  return {
    first,
    limit: loaded.limit,
    entries: entries.slice(0, loaded.limit),
    hasOlder: loaded.hasOlder || entries.length > loaded.limit,
  };
}

function PagedActivity({ visible, ...props }: ListProps & { visible: boolean }) {
  const { sessionId, filter } = props;
  const first = useQuery({
    queryKey: [...keys.overview(sessionId), 'activity', filter],
    queryFn: async ({ signal }) => {
      const page = await request('activity.list', { sessionId, filter });
      signal.throwIfAborted();
      return page;
    },
    enabled: visible,
    gcTime: 0,
  });
  const older = useAction();
  const [expanded, setExpanded] = useState<ExpandedActivity>();
  if (expanded && first.data && expanded.first !== first.data)
    setExpanded(refresh(first.data, expanded));
  const loaded = expanded ?? first.data;
  const list = useRef<HTMLOListElement>(null);
  const focusAfter = useRef<number | null>(null);
  useLayoutEffect(() => {
    const id = focusAfter.current;
    focusAfter.current = null;
    if (id === null || !visible || !list.current || document.activeElement !== document.body)
      return;
    const boundary = loaded?.entries.findIndex((entry) => entry.id === id) ?? -1;
    if (boundary < 0) return;
    const next = list.current.querySelector<HTMLButtonElement>(
      `li:nth-child(n + ${boundary + 2}) button:enabled`,
    );
    if (next) next.focus();
    else list.current.focus({ preventScroll: true });
  }, [loaded, visible]);
  const showOlder = ({ currentTarget, detail }: MouseEvent<HTMLButtonElement>) =>
    void older.run(async () => {
      const last = loaded?.entries.at(-1);
      if (!last || !loaded || !first.data) return;
      // Reserve one page for new arrivals so a refresh keeps the reader's place.
      setExpanded({
        ...loaded,
        first: first.data,
        limit: loaded.entries.length + first.data.entries.length,
      });
      const { at, id } = last;
      const next = await request('activity.list', { sessionId, filter, before: { at, id } });
      if (!next.hasOlder && detail === 0 && document.activeElement === currentTarget)
        focusAfter.current = id;
      setExpanded((current) =>
        current?.entries.at(-1)?.id === id
          ? {
              first: current.first,
              limit: current.limit + next.entries.length,
              entries: retained([...current.entries, ...next.entries], current.first),
              hasOlder: next.hasOlder,
            }
          : current,
      );
    });
  return (
    <>
      {loaded && (
        <ActivityList
          {...props}
          ref={list}
          entries={loaded.entries}
          ownerMessageMaxId={first.data?.ownerMessageMaxId}
        />
      )}
      <ErrorText error={first.error?.message ?? older.error} />
      {first.error && (
        <Button size="sm" onClick={() => void first.refetch()}>
          Retry
        </Button>
      )}
      {loaded?.hasOlder && (
        <Button size="sm" aria-disabled={older.busy} onClick={showOlder}>
          {older.busy ? 'Loading…' : 'Show older'}
        </Button>
      )}
    </>
  );
}

function ActivityList({
  sessionId,
  filter,
  entries,
  jump,
  ownerMessageMaxId,
  ref,
}: ListProps & {
  entries: Entry[];
  ownerMessageMaxId?: number | null;
  ref?: Ref<HTMLOListElement>;
}) {
  const isMine = (entry: Entry) => entry.kind === 'message' && entry.sessionId === sessionId;
  const shown = filter === 'mine' ? entries.filter(isMine) : entries;
  // The overview can refresh first. A stale list would count too few copies.
  const newest = shown.find(isMine);
  const current =
    (jump?.latestOwnerMessageId === undefined || newest?.id === jump.latestOwnerMessageId) &&
    (jump?.ownerMessageMaxId === undefined || ownerMessageMaxId === jump.ownerMessageMaxId);
  return shown.length === 0 ? (
    <p className={styles.empty}>
      {filter === 'mine'
        ? 'The messages that you send to the agent appear here.'
        : 'What the session does appears here.'}
    </p>
  ) : (
    <ol
      ref={ref}
      className={styles.activity}
      data-list-scroller
      tabIndex={jump && newest && current ? -1 : 0}
    >
      {shown.map((entry) => {
        const mine = isMine(entry);
        const at = jump?.entryId === entry.id;
        const content = (
          <>
            <span className={styles.time}>{when(entry.at)}</span>
            <span className={styles.entryText}>
              {entry.kind === 'message' && !mine && ASKED}
              {entry.text}
            </span>
          </>
        );
        return (
          <li key={entry.id} data-tone={entry.tone} data-mine={mine || undefined}>
            {mine && jump ? (
              <button
                type="button"
                className={styles.jump}
                disabled={!current}
                title="Scroll the terminal to this message"
                aria-current={(at && !jump.missing) || undefined}
                onClick={() => jump.onJump(entry, shown)}
              >
                {content}
                <span className={styles.go} aria-hidden="true">
                  ←
                </span>
              </button>
            ) : (
              content
            )}
            {at && jump?.missing && (
              <p className={styles.gone} role="status">
                Couldn’t find this message in the terminal.
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}
