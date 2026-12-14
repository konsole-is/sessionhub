import { useId, useState, type KeyboardEvent } from 'react';
import { request } from '../../api/bridge.ts';
import { useConfig, useLauncher } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Dialog } from '../../components/Dialog.tsx';
import styles from './Launcher.module.css';

interface LauncherProps {
  onClose: () => void;
  onStarted: (sessionId: string) => void;
}

const kindLabel = { repo: 'repo', pinned: 'pinned', folder: 'folder' } as const;

/** Finds a folder by name or path and starts an agent in it. Tab picks the agent. */
export function Launcher({ onClose, onStarted }: LauncherProps) {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [agentIndex, setAgentIndex] = useState(0);
  const starting = useAction();
  const entries = useLauncher(query).data ?? [];
  const config = useConfig().data;
  const agents = config
    ? [
        config.defaultAgent,
        ...Object.keys(config.agents).filter((name) => name !== config.defaultAgent),
      ]
    : [];
  const agent = agents[agentIndex % Math.max(agents.length, 1)];
  const active = Math.min(index, Math.max(entries.length - 1, 0));
  const optionId = (position: number) => `${listId}-${position}`;

  const start = (cwd: string) =>
    void starting.run(async () => {
      const session = await request('sessions.create', { cwd, ...(agent ? { agent } : {}) });
      onStarted(session.id);
    });

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setIndex(Math.min(active + 1, entries.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setIndex(Math.max(active - 1, 0));
    } else if (event.key === 'Tab' && agents.length > 1) {
      event.preventDefault();
      // The footer names the agent that is starting, so it stays the same until the start ends.
      if (!starting.busy) setAgentIndex(agentIndex + (event.shiftKey ? agents.length - 1 : 1));
    } else if (event.key === 'Enter' && entries[active] && !event.nativeEvent.isComposing) {
      event.preventDefault();
      start(entries[active].path);
    }
  };

  return (
    <Dialog label="Open a repo" onClose={onClose} top width={620}>
      <input
        className={styles.input}
        value={query}
        placeholder="Type a repo name or a path"
        role="combobox"
        aria-label="Repo name or path"
        aria-expanded="true"
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={entries[active] ? optionId(active) : undefined}
        onChange={(event) => {
          setQuery(event.target.value);
          setIndex(0);
        }}
        onKeyDown={onKeyDown}
      />
      <ul id={listId} className={styles.results} role="listbox" aria-label="Folders">
        {entries.map((entry, position) => (
          <li
            key={entry.path}
            id={optionId(position)}
            role="option"
            aria-selected={position === active}
            onMouseEnter={() => setIndex(position)}
            // Keeps the focus in the field, which owns the keyboard of the list.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => start(entry.path)}
          >
            <span className={styles.name}>{entry.name}</span>
            <span className={styles.detail}>{entry.detail}</span>
            <span className={styles.kind}>{kindLabel[entry.kind]}</span>
          </li>
        ))}
      </ul>
      {entries.length === 0 && <p className={styles.none}>No folder matches.</p>}
      <footer className={styles.footer} aria-live="polite">
        {starting.error ? (
          <span className={styles.error} role="alert">
            {starting.error}
          </span>
        ) : starting.busy ? (
          <span>
            Starting <strong>{agent ?? 'the agent'}</strong>
          </span>
        ) : (
          <>
            <span>
              Enter starts <strong>{agent ?? 'the agent'}</strong>
            </span>
            {agents.length > 1 && <span>Tab picks another agent</span>}
            <span>Esc closes</span>
          </>
        )}
      </footer>
    </Dialog>
  );
}
