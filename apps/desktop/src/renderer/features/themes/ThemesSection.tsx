import { useState } from 'react';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { SettingsGroup } from '../settings/SettingsGroup.tsx';
import { builtInThemes } from './builtInThemes.ts';
import { MAX_SAVED, useThemes } from './store.tsx';
import type { Theme } from './theme.ts';
import { ThemeEditor } from './ThemeEditor.tsx';
import { ThemeSample } from './ThemeSample.tsx';
import styles from './Themes.module.css';

/** A new theme that starts as a copy of `theme`. */
const copyOf = (theme: Theme, name: string): Theme => ({
  ...structuredClone(theme),
  id: crypto.randomUUID(),
  name,
  description: '',
  seasonal: false,
});

function ThemeCard({
  theme,
  inUse,
  onApply,
  children,
}: {
  theme: Theme;
  inUse: boolean;
  onApply: () => void;
  children: React.ReactNode;
}) {
  return (
    <li className={styles.card} data-in-use={inUse || undefined}>
      <div className={styles.picture}>
        <ThemeSample theme={theme} small />
      </div>
      <div className={styles.about}>
        <div className={styles.nameRow}>
          <h4 className={styles.name}>{theme.name}</h4>
          {inUse && <Badge tone="accent">In use</Badge>}
          {theme.seasonal && <Badge>Seasonal</Badge>}
        </div>
        {theme.description && <p className={styles.description}>{theme.description}</p>}
        <div className={styles.cardButtons}>
          {!inUse && (
            <Button
              size="sm"
              variant="primary"
              aria-label={`Apply ${theme.name}`}
              onClick={onApply}
            >
              Apply
            </Button>
          )}
          {children}
        </div>
      </div>
    </li>
  );
}

/** The Themes page: the built-in themes, the saved ones, and the editor in their place. */
export function ThemesSection({ editing: start = null }: { editing?: Theme | null }) {
  const themes = useThemes();
  const [draft, setDraft] = useState<Theme | null>(start);
  const [pending, setPending] = useState<{ theme: Theme; apply: boolean } | null>(null);
  const [replace, setReplace] = useState('');
  const [deleting, setDeleting] = useState<Theme | null>(null);
  if (!themes) return null;
  const { activeId, saved, unsaved } = themes;

  const save = (theme: Theme, apply: boolean) => {
    if (!saved.some((item) => item.id === theme.id) && saved.length >= MAX_SAVED) {
      setReplace(saved[0]!.id);
      setPending({ theme, apply });
      return;
    }
    themes.save(theme, { apply });
    setDraft(null);
  };
  const dialogs = (
    <>
      {pending && (
        <ConfirmDialog
          title="Replace a saved theme?"
          icon="warning"
          confirm={pending.apply ? 'Replace and apply' : 'Replace'}
          variant="danger"
          busy={false}
          error={null}
          options={{
            legend: `You have ${MAX_SAVED} saved themes. Choose the one that “${pending.theme.name}” replaces.`,
            // The app follows the theme in use, so only an apply can replace it.
            items: saved
              .filter((item) => pending.apply || item.id !== activeId)
              .map((item) => [item.id, item.name] as const),
            value: replace,
            onChange: setReplace,
          }}
          onClose={() => setPending(null)}
          onConfirm={() => {
            themes.save(pending.theme, { apply: pending.apply, replace });
            setPending(null);
            setDraft(null);
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete “${deleting.name}”?`}
          icon="warning"
          confirm="Delete"
          variant="danger"
          busy={false}
          error={null}
          onClose={() => setDeleting(null)}
          onConfirm={() => {
            themes.remove(deleting.id);
            setDeleting(null);
          }}
        >
          <p>
            {deleting.id === activeId
              ? 'This theme is in use. The app goes back to Midnight.'
              : 'You cannot undo this.'}
          </p>
        </ConfirmDialog>
      )}
    </>
  );

  if (draft)
    return (
      <>
        <ThemeEditor
          theme={draft}
          onChange={setDraft}
          onCancel={() => setDraft(null)}
          onSave={(apply) => save(draft, apply)}
          onSaveAsNew={
            draft.id === activeId
              ? () => save({ ...draft, id: crypto.randomUUID(), name: `${draft.name} 2` }, false)
              : null
          }
        />
        {dialogs}
      </>
    );

  return (
    <>
      {unsaved && (
        <section className={styles.unsaved} aria-label="Look that is not saved">
          <div>
            <h3 className={styles.name}>
              {unsaved.name} <Badge tone="attention">Not saved</Badge>
            </h3>
            <p className={styles.description}>
              {unsaved.description} Save it before you apply another theme.
            </p>
          </div>
          <div className={styles.cardButtons}>
            <Button size="sm" variant="primary" onClick={() => save(unsaved, true)}>
              Save and apply
            </Button>
            <Button size="sm" onClick={() => save(unsaved, false)}>
              Save
            </Button>
          </div>
        </section>
      )}
      <SettingsGroup id="built-in-themes" card={false}>
        <ul className={styles.grid}>
          {builtInThemes.map((theme) => (
            <ThemeCard
              key={theme.id}
              theme={theme}
              inUse={theme.id === activeId}
              onApply={() => themes.apply(theme.id)}
            >
              <Button
                size="sm"
                aria-label={`Customize ${theme.name}`}
                onClick={() => setDraft(copyOf(theme, `My ${theme.name}`))}
              >
                Customize
              </Button>
            </ThemeCard>
          ))}
        </ul>
      </SettingsGroup>
      <SettingsGroup
        id="your-themes"
        card={false}
        description={`Make up to ${MAX_SAVED} themes of your own. ${saved.length} of ${MAX_SAVED} places used.`}
      >
        <div className={styles.ways}>
          <div>
            <h4 className={styles.name}>By hand</h4>
            <p className={styles.description}>
              Press Customize on a built-in theme above. Pick a section of the app, such as the
              sidebar, and change its colors, borders, corners or fonts. Then press Save, or Save
              and apply to use it at once.
            </p>
          </div>
          <div>
            <h4 className={styles.name}>With an agent</h4>
            <p className={styles.description}>
              Ask the agent in any session for a look, such as “Make the sidebar dark green with
              thin gold borders”. The app shows it at once and asks you to keep it. If you do not
              answer in 10 seconds, the old look comes back. A look that you keep shows at the top
              of this page, where you can save it. You can also ask the agent to change one of your
              saved themes.
            </p>
          </div>
        </div>
        {saved.length > 0 && (
          <ul className={styles.grid}>
            {saved.map((theme) => (
              <ThemeCard
                key={theme.id}
                theme={theme}
                inUse={theme.id === activeId}
                onApply={() => themes.apply(theme.id)}
              >
                <Button size="sm" aria-label={`Edit ${theme.name}`} onClick={() => setDraft(theme)}>
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  aria-label={`Delete ${theme.name}`}
                  onClick={() => setDeleting(theme)}
                >
                  Delete
                </Button>
              </ThemeCard>
            ))}
          </ul>
        )}
      </SettingsGroup>
      {dialogs}
    </>
  );
}
