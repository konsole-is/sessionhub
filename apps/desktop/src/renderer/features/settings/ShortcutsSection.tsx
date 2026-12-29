import { useMemo, useState, type KeyboardEvent } from 'react';
import { Button } from '../../components/Button.tsx';
import { Kbd } from '../../components/Kbd.tsx';
import {
  buildShortcutMap,
  checkShortcut,
  defaultShortcuts,
  keyFromEvent,
  keyLabel,
  keyParts,
  type ActionId,
  type KeyRefusal,
  type LetterId,
  type ShortcutId,
} from '../../keys/shortcuts-map.ts';
import { platform } from '../../platform.ts';
import type { SaveOutcome } from './fields.tsx';
import styles from './Settings.module.css';

const actionLabels: Record<ActionId, string> = {
  launcher: 'Open the launcher',
  tab1: 'Terminal tab',
  tab2: 'Overview tab',
  tab3: 'Changes tab',
  tab4: 'Git tab',
  shell: 'Open a shell',
  closeShell: 'Close the focused or last used shell',
  phases: 'Show the next tab beside the agent terminal',
  switchPanel: 'Switch and focus a session panel tab',
  nextShellTab: 'Next shell tab in a row',
  prevShellTab: 'Previous shell tab in a row',
  back: 'Back',
  prevSession: 'Previous session',
  nextSession: 'Next session',
  nextNeedsYou: 'Next session that needs you (hold)',
  editor: 'Open the session in the editor',
  external: 'Open the session in an external terminal',
  rename: 'Rename the session',
  stop: 'Stop or reopen the session',
  archive: 'Archive the session',
  settings: 'Open settings',
  moveLeft: 'Move the focus left',
  moveRight: 'Move the focus right',
  moveUp: 'Move the focus up',
  moveDown: 'Move the focus down',
  pushToTalk: 'Push to talk (hold)',
  prompts: 'Open the saved prompts',
  resizePane: 'Focus the handle next to the focused pane',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  zoomReset: 'Reset the zoom',
};

const letterLabels: Record<LetterId, string> = {
  letterTerminal: 'Back to the agent terminal',
  letterEditor: 'Open the session in the editor',
  letterExternal: 'Open the session in an external terminal',
  letterRename: 'Rename the session',
  letterStop: 'Stop or reopen the session',
  letterArchive: 'Archive the session',
};

const isLetter = (id: ShortcutId): id is LetterId => id.startsWith('letter');
const labelOf = (id: ShortcutId) => (isLetter(id) ? letterLabels[id] : actionLabels[id]);

const mac = platform === 'mac';
const refusals: Record<KeyRefusal, string> = {
  unreadable: 'sessionhub cannot use this key.',
  escape: 'Esc stays with the terminal and the dialogs.',
  sessionSwitcher: 'Ctrl+Tab and Ctrl+Shift+Tab switch sessions.',
  reserved: 'Enter, Tab and the arrows act on the focused item, so a single key cannot use them.',
  moveModifier: mac
    ? 'A move needs Control, Option, Shift or Command.'
    : 'A move needs Ctrl, Alt or Shift.',
  modifier: mac
    ? 'This action needs Control, Option or Command, because the terminal needs the other keys.'
    : 'This action needs Ctrl or Alt, because the terminal needs the other keys.',
};

// A modifier alone does not end a recording.
const modifierCode = /^(Shift|Control|Alt|Meta|OS)(Left|Right)?$/;

type Shortcuts = Record<string, unknown>;

/** Why the action `id` cannot take the key `text`, or null when it can. */
function problemOf(shortcuts: Shortcuts, id: ShortcutId, text: string): string | null {
  const check = checkShortcut(shortcuts, id, text, platform);
  if (!check) return null;
  if ('refused' in check) return refusals[check.refused];
  const kind = isLetter(check.taken) ? 'single key' : 'key';
  return `${keyLabel(text, platform)} is the ${kind} of ${labelOf(check.taken)}.`;
}

/**
 * Every shortcut with its keys. Change records the next key press: a key that the app cannot
 * use, or that another action has, is refused with the reason, and Escape cancels. Reset gives
 * an action its default key, and Reset all every action. A key equal to the default is saved
 * as no entry, so `config.shortcuts` holds only what the owner changed.
 */
export function ShortcutsSection({
  shortcuts,
  onSave,
  error,
}: {
  shortcuts: Shortcuts;
  /** Saves what `edit` makes of the newest shortcuts. */
  onSave: (edit: (shortcuts: Shortcuts) => Shortcuts) => Promise<SaveOutcome>;
  error?: string;
}) {
  const map = useMemo(() => buildShortcutMap(shortcuts, platform), [shortcuts]);
  const defaults = useMemo(() => defaultShortcuts(platform), []);
  const [recording, setRecording] = useState<ShortcutId | null>(null);
  const [problem, setProblem] = useState<{ id: ShortcutId; text: string } | null>(null);

  const reset = (id: ShortcutId) =>
    onSave((newest) => Object.fromEntries(Object.entries(newest).filter(([name]) => name !== id)));

  const save = (id: ShortcutId, text: string | null) =>
    onSave((newest) => {
      const taken = text && problemOf(newest, id, text);
      if (taken) throw new Error(taken);
      const { [id]: _, ...others } = newest;
      return text === defaults[id] ? others : { ...others, [id]: text };
    });

  const record = (id: ShortcutId, event: KeyboardEvent<HTMLButtonElement>) => {
    // The app and the page must not act on the key that the owner records.
    event.preventDefault();
    event.stopPropagation();
    if (event.nativeEvent.isComposing || modifierCode.test(event.code)) return;
    if (event.key === 'Escape' || event.code === 'Escape') {
      setRecording(null);
      return;
    }
    const text = keyFromEvent(event, platform);
    setRecording(null);
    const refused = text ? problemOf(shortcuts, id, text) : refusals.unreadable;
    if (refused) {
      setProblem({ id, text: refused });
      return;
    }
    setProblem(null);
    void save(id, text);
  };

  const row = (id: ShortcutId) => {
    const current = map.get(id)?.text;
    const changed = Object.hasOwn(shortcuts, id);
    return (
      <tr key={id}>
        <th scope="row" className={styles.action}>
          {labelOf(id)}
          {problem?.id === id && (
            <span className={styles.error} role="alert">
              {' '}
              {problem.text}
            </span>
          )}
        </th>
        <td className={styles.keys}>
          {recording === id ? (
            <span className={styles.hint}>Press the new keys. Esc cancels.</span>
          ) : current ? (
            keyParts(current, platform).map((part, index) => (
              <span key={part}>
                {index > 0 && ' '}
                <Kbd>{part}</Kbd>
              </span>
            ))
          ) : (
            <span className={styles.hint}>Off</span>
          )}
        </td>
        <td className={styles.rowButtons}>
          <Button
            size="sm"
            data-key-recorder={recording === id ? '' : undefined}
            aria-pressed={recording === id}
            onClick={() => {
              setProblem(null);
              setRecording(recording === id ? null : id);
            }}
            onKeyDown={(event) => {
              if (recording === id) record(id, event);
            }}
            onBlur={() => {
              if (recording === id) setRecording(null);
            }}
          >
            Change
          </Button>
          {current && (
            <Button size="sm" variant="ghost" onClick={() => void save(id, null)}>
              Turn off
            </Button>
          )}
          {changed && (
            <Button size="sm" variant="ghost" onClick={() => void reset(id)}>
              Reset
            </Button>
          )}
        </td>
      </tr>
    );
  };

  return (
    <div className={styles.shortcuts}>
      <div className={styles.shortcutsBar}>
        <p className={styles.hint}>A change works at once.</p>
        <Button size="sm" onClick={() => void onSave(() => ({}))}>
          Reset all
        </Button>
      </div>
      {error && (
        <span className={styles.error} role="alert">
          {error}
        </span>
      )}
      <table className={styles.table}>
        <caption>
          Shortcuts. The terminal does not get these keys, except Back. Back also leaves text fields
          alone.
        </caption>
        <tbody>{(Object.keys(actionLabels) as ActionId[]).map(row)}</tbody>
      </table>
      <table className={styles.table}>
        <caption>Single keys. They work outside the terminal and outside text fields.</caption>
        <tbody>{(Object.keys(letterLabels) as LetterId[]).map(row)}</tbody>
      </table>
    </div>
  );
}
