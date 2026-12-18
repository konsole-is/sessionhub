import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { useConfig, useLauncher, useProjects } from '../../api/queries.ts';
import { AgentIcon } from '../../components/AgentIcon.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { keyLabel, matchesKey } from '../../keys/shortcuts-map.ts';
import { platform } from '../../platform.ts';
import type { StartRequest } from './starts.ts';
import styles from './Launcher.module.css';

interface LauncherProps {
  onClose: () => void;
  /** Starts a session. The app shows it at once and closes the launcher. */
  onStart: (start: StartRequest) => void;
}

const kindLabel = { repo: 'repo', pinned: 'pinned', folder: 'folder' } as const;

/**
 * Moves the focus to the Project field. Tab picks the agent, so it cannot reach the field.
 * Option and a letter types a character on macOS, and Control+Option types none.
 */
const projectKey = platform === 'mac' ? 'Ctrl+Alt+J' : 'Alt+J';

/** Finds a folder by name or path and starts an agent for it, in a project if the owner picks one. */
export function Launcher({ onClose, onStart }: LauncherProps) {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [agentIndex, setAgentIndex] = useState(0);
  const projects = useProjects();
  // Empty for no project.
  const [projectId, setProjectId] = useState('');
  const projectField = useRef<HTMLSelectElement>(null);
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
  // One start for each launcher, also when Enter comes twice before the launcher closes.
  const started = useRef(false);
  const start = (entry: { path: string; name: string }, inMainCheckout = false) => {
    if (started.current) return;
    started.current = true;
    onStart({
      cwd: entry.path,
      name: entry.name,
      ...(agent ? { agent } : {}),
      ...(inMainCheckout ? { inMainCheckout: true } : {}),
      ...(projectId ? { projectId } : {}),
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setIndex(Math.min(active + 1, entries.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setIndex(Math.max(active - 1, 0));
    } else if (projects.length > 0 && matchesKey(projectKey, event, platform)) {
      event.preventDefault();
      projectField.current?.focus();
    } else if (event.key === 'Tab' && agents.length > 1) {
      event.preventDefault();
      setAgentIndex(agentIndex + (event.shiftKey ? agents.length - 1 : 1));
    } else if (event.key === 'Enter' && entries[active] && !event.nativeEvent.isComposing) {
      event.preventDefault();
      start(entries[active], event.shiftKey);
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
        aria-expanded={entries.length > 0}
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
            onClick={() => start(entry)}
          >
            <span className={styles.name}>{entry.name}</span>
            <span className={styles.detail}>{entry.detail}</span>
            <span className={styles.kind}>{kindLabel[entry.kind]}</span>
          </li>
        ))}
      </ul>
      {entries.length === 0 && <p className={styles.none}>No folder matches.</p>}
      {projects.length > 0 && (
        <label className={styles.project}>
          <span>Project</span>
          <select
            ref={projectField}
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
          >
            <option value="">No project</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <footer className={styles.footer}>
        <span className={styles.agent}>
          Enter starts
          {agent && <AgentIcon agent={agent} command={config?.agents[agent]?.command} />}
          <strong>{agent ?? 'the agent'}</strong>
        </span>
        <span>Shift+Enter starts in the main checkout</span>
        {agents.length > 1 && <span>Tab picks another agent</span>}
        {projects.length > 0 && <span>{keyLabel(projectKey, platform)} picks a project</span>}
        <span>Esc closes</span>
      </footer>
    </Dialog>
  );
}
