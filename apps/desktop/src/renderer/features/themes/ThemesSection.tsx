import {
  builtInThemes,
  deleteTheme,
  KEPT_THEME,
  keptTheme,
  MAX_SAVED_THEMES,
  savedThemes,
  saveTheme,
  themeInUse,
  type OwnTheme,
  type Theme,
  type ThemeSettings,
} from '@sessionhub/protocol/themes';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { CheckSetting } from '../settings/fields.tsx';
import { useSettingsSearch } from '../settings/search.ts';
import { SettingsGroup } from '../settings/SettingsGroup.tsx';
import type { SectionProps } from '../settings/SettingsView.tsx';
import { useThemeDraft, useThemeSaving, whileSaving } from './draft.ts';
import { ThemeEditor } from './ThemeEditor.tsx';
import { ThemeSample } from './ThemeSample.tsx';
import styles from './Themes.module.css';

/** A new theme with the values of `theme`. */
const copyOf = (theme: Theme, name = theme.name, description = ''): Theme => {
  const { seasonal: _, ...values } = theme;
  return { ...values, id: crypto.randomUUID(), name: name.slice(0, 40), description };
};

function ThemeCard({
  theme,
  inUse,
  animated,
  unreadable = false,
  onApply,
  children,
}: {
  theme: Theme;
  inUse: boolean;
  animated: boolean;
  /** Set when a part of the theme shows in other colors, because no text is readable there. */
  unreadable?: boolean;
  onApply: () => void;
  children: ReactNode;
}) {
  const shown = useMemo(() => (animated ? theme : { ...theme, scenes: [] }), [theme, animated]);
  return (
    <li id={`theme-${theme.id}`} className={styles.card} data-in-use={inUse || undefined}>
      <div className={styles.picture}>
        <ThemeSample theme={shown} />
      </div>
      <div className={styles.about}>
        <div className={styles.nameRow}>
          <h4 className={styles.name}>{theme.name}</h4>
          {inUse && <Badge tone="accent">In use</Badge>}
          {theme.seasonal && <Badge>Seasonal</Badge>}
        </div>
        {theme.description && <p className={styles.description}>{theme.description}</p>}
        {unreadable && (
          <p className={styles.description}>
            Text is not readable in a part of this theme, so that part has other colors. Press Edit
            to correct it.
          </p>
        )}
        <div className={styles.cardButtons}>
          {/* The button stays in place after a click, so that the focus stays on it. */}
          <Button
            size="sm"
            variant={inUse ? 'default' : 'primary'}
            aria-label={inUse ? `${theme.name} is in use` : `Apply ${theme.name}`}
            aria-disabled={inUse}
            onClick={() => !inUse && onApply()}
          >
            {inUse ? 'Applied' : 'Apply'}
          </Button>
          {children}
        </div>
      </div>
    </li>
  );
}

const themeOf = (themes: OwnTheme[], id: string) =>
  themes.find(({ theme }) => theme.id === id)?.theme;

/** The look that the owner kept from an agent, as the settings hold it. */
type Kept = ThemeSettings['kept'];

const sameLook = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other);

interface Saving {
  theme: Theme;
  apply: boolean;
  /** Set when `theme` is a copy of this kept look, which then leaves the settings. */
  kept?: Kept;
  /** Set when `theme` is an edit of this saved theme. The save fails when that changed since. */
  start?: Theme;
}

/** What the owner has to answer before the page goes on. */
type Question =
  | { ask: 'replace'; saving: Saving; replace: string }
  | { ask: 'delete'; theme: Theme; kept?: Kept }
  | { ask: 'discard' };

/** The Themes page: the built-in themes, the saved ones, and the editor in their place. */
export function ThemesSection({ config, save, errors }: SectionProps) {
  const settings: ThemeSettings | undefined = config.theme;
  const [draft, setDraft] = useThemeDraft();
  const [question, setQuestion] = useState<Question | null>(null);
  const busy = useThemeSaving();
  const [closed, setClosed] = useState<string | null>(null);
  const searching = useSettingsSearch().query.trim() !== '';
  const saved = useMemo(() => (settings?.saved ? savedThemes(settings) : []), [settings]);
  const kept = useMemo(() => settings && keptTheme(settings), [settings]);
  useEffect(() => {
    if (closed && !draft)
      document.getElementById(`theme-${closed}`)?.querySelector('button')?.focus();
  }, [closed, draft]);

  if (!settings?.saved)
    return <p className={styles.description}>Restart the sessionhub daemon to use themes.</p>;
  const used = themeInUse(settings).id;
  const error = errors.theme ?? null;

  const change = (next: (theme: ThemeSettings) => ThemeSettings) =>
    whileSaving(save('theme', (current) => ({ ...current, theme: next(current.theme) })));
  const closeEditor = (theme: string) => {
    setDraft(null);
    setClosed(theme);
  };
  const store = async ({ theme, apply, kept, start }: Saving, replace?: string) => {
    const outcome = await change((current) => {
      if (start && !sameLook(start, themeOf(savedThemes(current), start.id)))
        throw new Error(`“${start.name}” is not the same any more. Nothing was saved.`);
      // The owner can keep a newer look before this save runs. The app then goes on with that one.
      const newest = kept !== undefined && sameLook(kept, current.kept);
      const applies = kept ? newest && (apply || current.use === KEPT_THEME) : apply;
      const target = current.saved.find(({ id }) => id === (replace ?? theme.id));
      if (target && !applies && current.use === target.id)
        throw new Error(
          `The app uses “${target.name}” now. ` +
            (replace
              ? 'Choose another theme to replace.'
              : 'Save your changes as a new theme, or save and apply them.'),
        );
      return saveTheme(newest ? { ...current, kept: null } : current, theme, {
        apply: applies,
        replace,
      });
    });
    if (outcome !== 'saved') return;
    setQuestion(null);
    // The editor can hold another theme by now, when the look that was saved is the kept one.
    if (!kept) setDraft(null);
    setClosed(theme.id);
  };
  // The app follows the theme in use, so only a theme that the app then uses can replace that one.
  const places = (apply: boolean) =>
    saved.map(({ theme }) => theme).filter(({ id }) => apply || id !== used);
  const askOrStore = (saving: Saving) => {
    const known = saved.some(({ theme }) => theme.id === saving.theme.id);
    if (known || saved.length < MAX_SAVED_THEMES) void store(saving);
    else setQuestion({ ask: 'replace', saving, replace: places(saving.apply)[0]!.id });
  };
  const edit = (theme: Theme, from: string) => setDraft({ theme, start: theme, from });

  // Every kept look has the same id, so a question about one must not go on with a newer one.
  const asked =
    question?.ask === 'replace'
      ? question.saving.kept
      : question?.ask === 'delete'
        ? question.kept
        : null;
  if (asked && !sameLook(asked, settings.kept)) setQuestion(null);

  const offered = question?.ask === 'replace' ? places(question.saving.apply) : [];
  // Another window can apply or delete the chosen theme while the question shows.
  const replace =
    question?.ask === 'replace' && offered.some(({ id }) => id === question.replace)
      ? question.replace
      : '';

  const dialog = question && (
    <>
      {question.ask === 'replace' && (
        <ConfirmDialog
          title="Replace a saved theme?"
          icon="warning"
          confirm={question.saving.apply ? 'Replace and apply' : 'Replace'}
          variant="danger"
          busy={busy}
          disabled={!replace}
          error={error}
          options={{
            legend: `You have ${MAX_SAVED_THEMES} saved themes. Choose the one that “${question.saving.theme.name}” replaces.`,
            items: offered.map(({ id, name }) => [id, name] as const),
            value: replace,
            onChange: (replace) => setQuestion({ ...question, replace }),
          }}
          onClose={() => setQuestion(null)}
          onConfirm={() => void store(question.saving, replace)}
        />
      )}
      {question.ask === 'delete' && (
        <ConfirmDialog
          title={`Delete “${question.theme.name}”?`}
          icon="warning"
          confirm="Delete"
          variant="danger"
          busy={busy}
          error={error}
          onClose={() => setQuestion(null)}
          onConfirm={() =>
            void change((current) =>
              question.kept && !sameLook(question.kept, current.kept)
                ? current
                : deleteTheme(current, question.theme.id),
            ).then((outcome) => outcome === 'saved' && setQuestion(null))
          }
        >
          <p>
            {question.theme.id === used
              ? 'This look is in use. The app goes back to Midnight.'
              : 'You cannot undo this.'}
          </p>
        </ConfirmDialog>
      )}
      {question.ask === 'discard' && draft && (
        <ConfirmDialog
          title="Discard your changes?"
          icon="warning"
          confirm="Discard"
          variant="danger"
          busy={false}
          error={null}
          onClose={() => setQuestion(null)}
          onConfirm={() => {
            setQuestion(null);
            closeEditor(draft.from);
          }}
        >
          <p>The changes to “{draft.theme.name}” are not saved.</p>
        </ConfirmDialog>
      )}
    </>
  );

  const animations = (
    <SettingsGroup id="theme-animations">
      <CheckSetting
        label="Animate themes"
        hint="Show the moving drawings of a theme, such as the snow of Christmas. They also stop when your system asks for less motion."
        checked={settings.animations}
        onSave={(animations) => change((current) => ({ ...current, animations }))}
      />
    </SettingsGroup>
  );

  if (draft && searching)
    return (
      <>
        <ErrorText error={error} />
        <SettingsGroup
          id="your-themes"
          card={false}
          names={[draft.theme, ...saved.map(({ theme }) => theme), ...builtInThemes].map(
            ({ name }) => name,
          )}
        >
          <p className={styles.description}>
            The editor holds “{draft.theme.name}”. Clear the search to go on with it. The other
            themes show again when you close the editor.
          </p>
        </SettingsGroup>
        {animations}
      </>
    );

  if (draft) {
    const theme = { ...draft.theme, name: draft.theme.name.trim() };
    const stored = themeOf(saved, draft.from);
    const start = draft.from === theme.id ? draft.start : undefined;
    const overtaken = !busy && start && !sameLook(start, stored);
    const saveAsNew = (apply: boolean) => {
      const name =
        stored && theme.name === draft.start.name ? `${theme.name.slice(0, 38)} 2` : theme.name;
      askOrStore({ theme: copyOf(theme, name), apply });
    };
    return (
      <>
        <ThemeEditor
          theme={draft.theme}
          animated={settings.animations}
          busy={busy}
          error={error}
          notice={
            overtaken
              ? `“${start.name}” ${stored ? 'changed' : 'was deleted'} after you opened it. When you save, your edit becomes a new theme.`
              : null
          }
          onChange={(next) => setDraft({ ...draft, theme: next })}
          onCancel={() =>
            JSON.stringify(draft.theme) === JSON.stringify(draft.start)
              ? closeEditor(draft.from)
              : setQuestion({ ask: 'discard' })
          }
          onSave={(apply) => (overtaken ? saveAsNew(apply) : askOrStore({ theme, apply, start }))}
          onSaveAsNew={overtaken || theme.id === used ? () => saveAsNew(false) : null}
        />
        {dialog}
      </>
    );
  }

  const keptInUse = used === KEPT_THEME;
  const saveKept = (apply: boolean) =>
    kept &&
    askOrStore({
      theme: copyOf(kept.shown, kept.theme.name, kept.theme.description),
      apply,
      kept: settings.kept,
    });
  return (
    <>
      {kept && (
        <section className={styles.unsaved} aria-label="Look that is not saved">
          <div>
            <h3 className={styles.nameRow}>
              <span className={styles.name}>{kept.theme.name}</span>
              <Badge tone="attention">Not saved</Badge>
            </h3>
            <p className={styles.description}>
              {keptInUse
                ? 'You kept this look from an agent, and the app uses it now.'
                : 'You kept this look from an agent. The app uses another theme now.'}{' '}
              The next look that you keep replaces it.
            </p>
          </div>
          <div className={styles.cardButtons}>
            {/* The look in use stays in use when it is saved, so there is only one way to save it. */}
            {keptInUse ? (
              <Button size="sm" variant="primary" disabled={busy} onClick={() => saveKept(true)}>
                Save
              </Button>
            ) : (
              <>
                <Button size="sm" variant="primary" disabled={busy} onClick={() => saveKept(true)}>
                  Save and apply
                </Button>
                <Button size="sm" disabled={busy} onClick={() => saveKept(false)}>
                  Save
                </Button>
              </>
            )}
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              aria-label={`Delete ${kept.theme.name}`}
              onClick={() => setQuestion({ ask: 'delete', theme: kept.theme, kept: settings.kept })}
            >
              Delete
            </Button>
          </div>
        </section>
      )}
      {!question && <ErrorText error={error} />}
      <SettingsGroup id="built-in-themes" card={false}>
        <ul className={styles.grid}>
          {builtInThemes.map((theme) => (
            <ThemeCard
              key={theme.id}
              theme={theme}
              inUse={theme.id === used}
              animated={settings.animations}
              onApply={() => void change((current) => ({ ...current, use: theme.id }))}
            >
              <Button
                size="sm"
                aria-label={`Customize ${theme.name}`}
                onClick={() => edit(copyOf(theme, `My ${theme.name}`), theme.id)}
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
        names={saved.map(({ theme }) => theme.name)}
        description={`Make up to ${MAX_SAVED_THEMES} themes of your own. You have ${saved.length} of ${MAX_SAVED_THEMES}.`}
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
            {saved.map(({ theme, shown }) => (
              <ThemeCard
                key={theme.id}
                theme={shown}
                inUse={theme.id === used}
                animated={settings.animations}
                unreadable={shown !== theme}
                onApply={() => void change((current) => ({ ...current, use: theme.id }))}
              >
                <Button
                  size="sm"
                  aria-label={`Edit ${theme.name}`}
                  onClick={() => edit(theme, theme.id)}
                >
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  aria-label={`Delete ${theme.name}`}
                  onClick={() => setQuestion({ ask: 'delete', theme })}
                >
                  Delete
                </Button>
              </ThemeCard>
            ))}
          </ul>
        )}
      </SettingsGroup>
      {animations}
      {dialog}
    </>
  );
}
