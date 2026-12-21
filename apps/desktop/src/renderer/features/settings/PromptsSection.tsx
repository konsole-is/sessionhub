import { useState } from 'react';
import { Button, IconButton } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Kbd } from '../../components/Kbd.tsx';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import type { SavedPrompt } from '../prompts/prompt-bar.ts';
import { TextAreaSetting, TextSetting, type SaveOutcome } from './fields.tsx';
import styles from './Settings.module.css';

/**
 * The saved prompts that the prompt bar sends to an agent, in the order that the bar shows
 * them. Each row has a name and a text, which save when they lose the focus, and buttons that
 * move the row up or down or delete it. Add prompt adds an empty row at the end.
 */
export function PromptsSection({
  prompts,
  onSave,
  error,
}: {
  prompts: readonly SavedPrompt[];
  /** Saves the list that `edit` makes from the saved list, at the time the save runs. */
  onSave: (edit: (prompts: SavedPrompt[]) => SavedPrompt[]) => Promise<SaveOutcome>;
  error?: string;
}) {
  const shortcut = useShortcuts().label('prompts');
  // The edit applies to the list of the last save, so a save on blur that is still queued
  // keeps its change.
  const change = (edit: (list: SavedPrompt[]) => void) =>
    onSave((saved) => {
      const list = saved.map((prompt) => ({ ...prompt }));
      edit(list);
      return list;
    });
  // A row index names a place in the rendered list. While a change that adds, moves or deletes a
  // prompt saves, that list is out of date, so the section takes no edit until the save is done.
  const [reshaping, setReshaping] = useState(false);
  const reshape = (edit: (list: SavedPrompt[]) => void) => {
    if (reshaping) return;
    setReshaping(true);
    void change(edit).finally(() => setReshaping(false));
  };
  const move = (from: number, to: number) =>
    reshape((list) => list.splice(to, 0, ...list.splice(from, 1)));

  return (
    <>
      <p className={styles.hint}>
        {shortcut ? (
          <>
            <Kbd>{shortcut}</Kbd> opens the prompt bar under the agent terminal.{' '}
          </>
        ) : null}
        The bar shows the names in this order, and keys 1 to 9 pick the first nine. Enter sends a
        prompt, and Shift+Enter only types it into the input box. The text goes to the agent as you
        wrote it.
      </p>
      {prompts.map((prompt, index) => (
        <div key={index} className={styles.prompt}>
          <TextSetting
            label={`Name of prompt ${index + 1}`}
            value={prompt.name}
            wide
            readOnly={reshaping}
            onSave={(name) =>
              change((list) => {
                list[index]!.name = name;
              })
            }
          />
          <TextAreaSetting
            label={`Text of prompt ${index + 1}`}
            value={prompt.text}
            rows={3}
            readOnly={reshaping}
            onSave={(text) =>
              change((list) => {
                list[index]!.text = text;
              })
            }
          />
          <div className={styles.promptButtons}>
            <IconButton
              label={`Move prompt ${index + 1} up`}
              disabled={index === 0}
              aria-disabled={reshaping}
              onClick={() => move(index, index - 1)}
            >
              <Icon name="up" size={14} />
            </IconButton>
            <IconButton
              label={`Move prompt ${index + 1} down`}
              disabled={index === prompts.length - 1}
              aria-disabled={reshaping}
              onClick={() => move(index, index + 1)}
            >
              <Icon name="down" size={14} />
            </IconButton>
            <IconButton
              label={`Delete prompt ${index + 1}`}
              aria-disabled={reshaping}
              onClick={() => reshape((list) => list.splice(index, 1))}
            >
              <Icon name="close" size={14} />
            </IconButton>
          </div>
        </div>
      ))}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div>
        <Button
          aria-disabled={reshaping}
          onClick={() => reshape((list) => list.push({ name: '', text: '' }))}
        >
          Add prompt
        </Button>
      </div>
    </>
  );
}
