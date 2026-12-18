import { useState } from 'react';
import { isFromOwner, type Activity as Entry } from '@sessionhub/protocol';
import { Chip } from '../../components/Chip.tsx';
import { when } from '../../components/format.ts';
import styles from './Overview.module.css';

/** Remembers the chosen filter, for every session and the next start. */
const FILTER = 'sessionhub.activityFilter';

type Filter = 'all' | 'mine';

const ASKED = 'You asked: ';

/** The entry with its kind, which an older daemon leaves out. */
function withKind(entry: Entry): Entry {
  if (entry.kind || !entry.text.startsWith(ASKED)) return entry;
  const text = entry.text.slice(ASKED.length);
  return isFromOwner(text) ? { ...entry, kind: 'message', text } : entry;
}

/**
 * What the session did and what the owner sent to it, newest first, with a filter for the
 * messages of the owner. A message that the owner sent to a session below this one is an
 * entry like the others.
 */
export function Activity({ sessionId, activity }: { sessionId: string; activity: Entry[] }) {
  const [filter, setFilter] = useState<Filter>(() =>
    localStorage.getItem(FILTER) === 'mine' ? 'mine' : 'all',
  );
  const choose = (next: Filter) => {
    setFilter(next);
    localStorage.setItem(FILTER, next);
  };
  const isMine = (entry: Entry) => entry.kind === 'message' && entry.sessionId === sessionId;
  const entries = activity.map(withKind);
  const shown = filter === 'mine' ? entries.filter(isMine) : entries;
  return (
    <>
      <div className={styles.chips}>
        <Chip pressed={filter === 'all'} onClick={() => choose('all')}>
          All
        </Chip>
        <Chip pressed={filter === 'mine'} onClick={() => choose('mine')}>
          My messages
        </Chip>
      </div>
      {shown.length === 0 ? (
        <p className={styles.empty}>
          {filter === 'mine'
            ? 'The messages that you send to the agent appear here.'
            : 'What the session does appears here.'}
        </p>
      ) : (
        <ol className={styles.activity}>
          {shown.map((entry) => (
            <li key={entry.id} data-tone={entry.tone} data-mine={isMine(entry) || undefined}>
              <span className={styles.time}>{when(entry.at)}</span>
              <span className={styles.entryText}>
                {entry.kind === 'message' && !isMine(entry) && ASKED}
                {entry.text}
              </span>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
