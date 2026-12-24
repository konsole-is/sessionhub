import { useId, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { integrationConfigured, type InstallStatus } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useConfig, useLauncher, useProjects } from '../../api/queries.ts';
import { AgentIcon } from '../../components/AgentIcon.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { keyLabel, matchesKey } from '../../keys/shortcuts-map.ts';
import { platform } from '../../platform.ts';
import { SetupDialog } from './SetupDialog.tsx';
import type { StartRequest } from './starts.ts';
import pickerStyles from '../../components/Picker.module.css';
import styles from './Launcher.module.css';

interface LauncherProps {
  initialProjectId?: string | null;
  onClose: () => void;
  /** Starts a session. The app shows it at once and closes the launcher. */
  onStart: (start: StartRequest) => void;
  /** False while a tour shows the launcher, with its card outside it. */
  modal?: boolean;
}

const kindLabel = { repo: 'repo', pinned: 'pinned', folder: 'folder' } as const;

/**
 * Opens the list of projects. Tab picks the agent, so it cannot reach the Project field.
 * Option and a letter types a character on macOS, and Control+Option types none.
 */
const projectKey = platform === 'mac' ? 'Ctrl+Alt+J' : 'Alt+J';

/** Checks the chosen profile and offers setup before starting an agent for the selected folder. */
export function Launcher({ initialProjectId, onClose, onStart, modal = true }: LauncherProps) {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [agentIndex, setAgentIndex] = useState(0);
  const projects = useProjects();
  // Empty for no project.
  const [projectId, setProjectId] = useState(initialProjectId ?? '');
  const destination = projects.find((project) => project.id === projectId);
  const unavailable = !!projectId && !destination;
  const showProject = projects.length > 0 || !!initialProjectId || unavailable;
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
  const field = useRef<HTMLInputElement>(null);
  const [checking, setChecking] = useState(false);
  const [setup, setSetup] = useState<{
    start: StartRequest;
    status?: InstallStatus;
    error?: string;
  }>();
  const start = async (entry: { path: string; name: string }, inMainCheckout = false) => {
    if (started.current || unavailable) return;
    started.current = true;
    setChecking(true);
    const selection: StartRequest = {
      cwd: entry.path,
      name: entry.name,
      ...(agent ? { agent } : {}),
      ...(inMainCheckout ? { inMainCheckout: true } : {}),
      ...(projectId ? { projectId } : {}),
    };
    let rows: InstallStatus[];
    try {
      rows = await request('install.status', { profile: agent ?? '' });
    } catch (error) {
      setSetup({ start: selection, error: (error as Error).message });
      return;
    }
    if (!field.current) return;
    // Older daemons ignore the profile and return unrelated Claude folders without an agent.
    const status = rows[0];
    if (rows.length === 1 && status?.agent && !integrationConfigured(status)) {
      setSetup({ start: selection, status });
    } else {
      onStart(selection);
    }
  };

  if (setup) {
    return (
      <SetupDialog
        {...setup}
        onStart={onStart}
        onCancel={() => {
          started.current = false;
          setChecking(false);
          setSetup(undefined);
        }}
      />
    );
  }

  const openProjects = (event: KeyboardEvent) => {
    event.preventDefault();
    projectField.current?.focus();
    projectField.current?.showPicker();
  };

  const onProjectKeyDown = (event: KeyboardEvent<HTMLSelectElement>) => {
    // An open list sends its keys from the option that has the focus.
    const listOpen = event.target instanceof HTMLOptionElement;
    if (matchesKey(projectKey, event, platform)) {
      // Focus on the field would take the arrow keys and Escape away from an open list.
      if (listOpen) event.preventDefault();
      else openProjects(event);
      return;
    }
    // Escape closes only the list, not the dialog.
    if (listOpen && event.key === 'Escape') event.stopPropagation();
  };

  const onProjectFocus = (event: FocusEvent<HTMLSelectElement>) => {
    // The browser moves the focus from an option to the field each time that the list closes.
    if (event.target !== projectField.current) return;
    if (!(event.relatedTarget instanceof HTMLOptionElement)) return;
    // The browser is still closing the list during this event.
    setTimeout(() => field.current?.focus());
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (checking) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setIndex(Math.min(active + 1, entries.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setIndex(Math.max(active - 1, 0));
    } else if (showProject && matchesKey(projectKey, event, platform)) {
      openProjects(event);
    } else if (event.key === 'Tab' && agents.length > 1) {
      event.preventDefault();
      setAgentIndex(agentIndex + (event.shiftKey ? agents.length - 1 : 1));
    } else if (event.key === 'Enter' && entries[active] && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void start(entries[active], event.shiftKey);
    }
  };

  return (
    <Dialog
      label="Open a repo"
      onClose={onClose}
      top
      width={620}
      modal={modal}
      data-tour="launcher"
    >
      {showProject && (
        <label className={styles.project} data-selected={destination ? 'true' : undefined}>
          <span>New session in</span>
          <select
            aria-label="Project"
            className={pickerStyles.picker}
            disabled={checking}
            ref={projectField}
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            onKeyDown={onProjectKeyDown}
            onFocus={onProjectFocus}
          >
            <button type="button" aria-hidden="true">
              {destination?.name ?? (unavailable ? 'Project unavailable' : 'No project')}
            </button>
            {unavailable && (
              <option value={projectId} disabled>
                Project unavailable
              </option>
            )}
            <option value="">No project</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
          <span>{keyLabel(projectKey, platform)} picks a project</span>
        </label>
      )}
      <input
        data-dialog-focus
        ref={field}
        readOnly={checking}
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
      {unavailable && (
        <p role="alert" className={styles.none}>
          Choose another project or select No project to continue.
        </p>
      )}
      {checking && (
        <p className={styles.none} role="status">
          Checking integrations…
        </p>
      )}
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
            onClick={() => void start(entry)}
          >
            <span className={styles.name}>{entry.name}</span>
            <span className={styles.detail}>{entry.detail}</span>
            <span className={styles.kind}>{kindLabel[entry.kind]}</span>
          </li>
        ))}
      </ul>
      {entries.length === 0 && <p className={styles.none}>No folder matches.</p>}
      <footer className={styles.footer}>
        <span className={styles.agent}>
          Enter starts
          {agent && <AgentIcon agent={agent} command={config?.agents[agent]?.command} />}
          <strong>{agent ?? 'the agent'}</strong>
          {destination && (
            <span className={styles.destination} title={destination.name}>
              in {destination.name}
            </span>
          )}
        </span>
        <span>Shift+Enter starts in the main checkout</span>
        {agents.length > 1 && <span>Tab picks another agent</span>}
        <span>Esc closes</span>
      </footer>
    </Dialog>
  );
}
