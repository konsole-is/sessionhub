import { useState } from 'react';
import { Button, IconButton } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import type { SaveOutcome } from './fields.tsx';
import styles from './Settings.module.css';

/**
 * A list of folders with a Remove button on each and a field with an Add button below. Each
 * change saves the whole list. A folder that the list has already is not added twice.
 */
export function FolderList({
  label,
  folders,
  onSave,
  hint,
  error,
}: {
  label: string;
  folders: string[];
  onSave: (folders: string[]) => Promise<SaveOutcome>;
  hint?: string;
  error?: string;
}) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const folder = draft.trim();
    if (!folder) return;
    if (folders.includes(folder)) {
      setDraft('');
      return;
    }
    void onSave([...folders, folder]).then((outcome) => {
      if (outcome === 'saved') setDraft('');
    });
  };
  return (
    <fieldset className={styles.fieldset}>
      <legend className={styles.label}>{label}</legend>
      {hint && <span className={styles.hint}>{hint}</span>}
      <ul className={styles.folders}>
        {folders.length === 0 && <li className={styles.none}>None</li>}
        {folders.map((folder) => (
          <li key={folder} className={styles.folder}>
            <span className={styles.path}>{folder}</span>
            <IconButton
              label={`Remove ${folder}`}
              onClick={() => void onSave(folders.filter((item) => item !== folder))}
            >
              <Icon name="close" size={12} />
            </IconButton>
          </li>
        ))}
      </ul>
      <form
        className={styles.addRow}
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <input
          className={styles.input}
          aria-label="New folder"
          placeholder="~/projects"
          spellCheck={false}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button type="submit" size="sm">
          Add
        </Button>
      </form>
      {error && (
        <span className={styles.error} role="alert">
          {error}
        </span>
      )}
    </fieldset>
  );
}
