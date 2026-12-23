import { useRef, useState, type ReactNode } from 'react';
import { isFromOwner, type Activity as Entry } from '@sessionhub/protocol';
import { Chip, ChipRow } from '../../components/Chip.tsx';
import { when } from '../../components/format.ts';
import { useArrowList } from '../../keys/useArrowList.ts';
import styles from './Overview.module.css';

/** Remembers the chosen filter, for every session and the next start. */
const FILTER = 'sessionhub.activityFilter';

type Filter = 'all' | 'mine';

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
  /** The entry that the terminal moves to or shows, or null. */
  entryId: number | null;
  /** True when the terminal does not have that message. */
  missing: boolean;
  onJump: (entry: Entry) => void;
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
  jump,
  request,
}: {
  sessionId: string;
  activity: Entry[];
  jump?: MessageJump;
  request?: ReactNode;
}) {
  const [filter, setFilter] = useState<Filter>(() =>
    localStorage.getItem(FILTER) === 'mine' ? 'mine' : 'all',
  );
  const list = useRef<HTMLDivElement>(null);
  useArrowList(list, {
    items: `${activityActions}, [data-agent-request]:focus, [data-agent-request]:not(:has(button, a[href], summary))`,
    rows: true,
  });
  const choose = (next: Filter) => {
    setFilter(next);
    localStorage.setItem(FILTER, next);
  };
  const isMine = (entry: Entry) => entry.kind === 'message' && entry.sessionId === sessionId;
  const entries = activity.map(withKind);
  const shown = filter === 'mine' ? entries.filter(isMine) : entries;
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
        {shown.length === 0 ? (
          <p className={styles.empty}>
            {filter === 'mine'
              ? 'The messages that you send to the agent appear here.'
              : 'What the session does appears here.'}
          </p>
        ) : (
          <ol
            className={styles.activity}
            data-list-scroller
            tabIndex={jump && shown.some(isMine) ? undefined : 0}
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
                      title="Scroll the terminal to this message"
                      aria-current={(at && !jump.missing) || undefined}
                      onClick={() => jump.onJump(entry)}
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
        )}
      </div>
    </div>
  );
}
