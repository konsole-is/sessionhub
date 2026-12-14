import { useState } from 'react';
import type { Session } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { Button } from '../../components/Button.tsx';
import { clock, plural } from '../../components/format.ts';
import { shortcutLabels } from '../../platform.ts';
import styles from './Session.module.css';

/** The title of a session, which a click renames, with its actions. */
export function SessionHeader({ session, childCount }: { session: Session; childCount: number }) {
  const [editing, setEditing] = useState(false);
  const active = session.state !== 'ended' && session.state !== 'archived';
  const id = { sessionId: session.id };
  const meta = [
    childCount > 0 ? `Orchestrates ${plural(childCount, 'session')}` : null,
    session.agent,
    session.cwd,
    `since ${clock(session.createdAt)}`,
  ].filter(Boolean);

  return (
    <header className={styles.header}>
      <div className={styles.heading}>
        {editing ? (
          <input
            className={styles.titleInput}
            defaultValue={session.title}
            aria-label="Session title"
            autoFocus
            onBlur={(event) => {
              setEditing(false);
              const title = event.target.value.trim();
              if (title && title !== session.title)
                void request('sessions.rename', { ...id, title });
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
              if (event.key === 'Escape') setEditing(false);
            }}
          />
        ) : (
          <h1 className={styles.title} title="Click to rename" onClick={() => setEditing(true)}>
            {session.title}
          </h1>
        )}
        <span className={styles.meta}>{meta.join(' · ')}</span>
      </div>
      <div className={styles.actions}>
        {active && !session.outside && (
          <Button
            shortcut={shortcutLabels().shell}
            onClick={() => void request('terminals.openShell', id)}
          >
            Shell
          </Button>
        )}
        <Button variant="ghost" onClick={() => void request('terminals.openExternal', id)}>
          External terminal
        </Button>
        {!active && !session.outside && (
          <Button onClick={() => void request('sessions.reopen', id)}>Reopen</Button>
        )}
        {active && !session.outside && (
          <Button variant="ghost" onClick={() => void request('sessions.stop', id)}>
            Stop
          </Button>
        )}
        <Button variant="ghost" onClick={() => void request('sessions.archive', id)}>
          Archive
        </Button>
      </div>
    </header>
  );
}
