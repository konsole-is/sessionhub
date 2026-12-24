import {
  builtInThemes,
  codeIds,
  faintStates,
  lookOf,
  resolveTheme,
  sectionIds,
  sectionLabels,
  stateIds,
  type Look,
  type Place,
  type SectionId,
  type Theme,
} from '@sessionhub/protocol/themes';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import settings from '../settings/Settings.module.css';
import { Choice, ColorField, FillField, FontField, Slider } from './fields.tsx';
import { ThemeSample } from './ThemeSample.tsx';
import styles from './Themes.module.css';

type Page = Place | 'states' | 'code' | 'terminal-colors';

const pageLabels: Record<Page, string> = {
  base: 'Whole app',
  ...sectionLabels,
  states: 'Session states',
  code: 'Code',
  'terminal-colors': 'Terminal colors',
};

const stateNames = {
  working: 'Working',
  'needs-you': 'Needs you',
  waiting: 'Waiting',
  idle: 'Idle',
  done: 'Done',
  ended: 'Ended',
};

const paletteNames = [
  'Black',
  'Red',
  'Green',
  'Yellow',
  'Blue',
  'Magenta',
  'Cyan',
  'White',
].flatMap((name, index) => [
  { index, name },
  { index: index + 8, name: `Bright ${name.toLowerCase()}` },
]);

const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);

/** The colors that a terminal gets when the owner starts to choose them. */
const startPalette = builtInThemes.find(({ id }) => id === 'neon')!.terminal.palette;

const meanings = [
  ['attention', 'Attention'],
  ['success', 'Success'],
  ['danger', 'Danger'],
  ['recording', 'Recording'],
  ['agent', 'Agent'],
  ['private', 'Private'],
] as const;

/**
 * The editor of one theme. The sample follows each edit, and the app keeps its look.
 * `onSaveAsNew` takes the place of the plain save. It is set when that save would change the look of
 * the app, or a theme that changed after the owner opened it.
 */
export function ThemeEditor({
  theme,
  animated,
  busy,
  error,
  notice,
  onChange,
  onCancel,
  onSave,
  onSaveAsNew,
}: {
  theme: Theme;
  animated: boolean;
  busy: boolean;
  error: string | null;
  notice: string | null;
  onChange: (theme: Theme) => void;
  onCancel: () => void;
  onSave: (apply: boolean) => void;
  onSaveAsNew: (() => void) | null;
}) {
  const [page, setPage] = useState<Page>('base');
  const resolved = useMemo(() => resolveTheme(theme), [theme]);
  // The sample shows the code of Changes, so the page of the code colors goes with that section.
  const place: Place =
    page === 'code' ? 'changes' : page === 'states' || page === 'terminal-colors' ? 'base' : page;
  const clash = resolved.clashes[0];
  const blocked = busy || Boolean(clash) || theme.name.trim() === '';
  const faint = useMemo(() => faintStates(theme), [theme]);
  const sample = useMemo(() => (animated ? theme : { ...theme, scenes: [] }), [theme, animated]);
  const name = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const scroller = name.current?.closest('[data-main-scroller]');
    if (scroller) scroller.scrollTop = 0;
    name.current?.focus({ preventScroll: true });
  }, []);
  const shifts = resolved.shifts.filter(
    (shift) => shift.place === place && shift.name.startsWith('Code') === (page === 'code'),
  );

  const look = lookOf(theme, place);
  const own = place === 'base' ? null : theme.sections[place];
  const set = (patch: Partial<Look>) =>
    onChange(
      place === 'base'
        ? { ...theme, base: { ...theme.base, ...patch } }
        : { ...theme, sections: { ...theme.sections, [place]: { ...own, ...patch } } },
    );
  const reset = (keys: Array<keyof Look>) => {
    const { [place as SectionId]: _, ...sections } = theme.sections;
    const left = Object.entries(own ?? {}).filter(([key]) => !keys.includes(key as keyof Look));
    onChange({
      ...theme,
      sections: left.length ? { ...sections, [place]: Object.fromEntries(left) } : sections,
    });
  };
  const row = (label: string, keys: Array<keyof Look>, control: ReactNode) => {
    const changed = own && keys.some((key) => key in own);
    return (
      <div className={styles.row} key={label}>
        <span className={styles.rowLabel}>
          {label}
          {own !== null &&
            (changed ? (
              <button
                type="button"
                className={styles.reset}
                aria-label={`${label}: use the value of the whole app`}
                onClick={() => reset(keys)}
              >
                Reset
              </button>
            ) : (
              <small>As the whole app</small>
            ))}
        </span>
        {control}
      </div>
    );
  };
  const colorRow = (label: string, value: string, change: (value: string) => void) => (
    <div className={styles.row} key={label}>
      <span className={styles.rowLabel}>{label}</span>
      <ColorField label={label} value={value} onChange={change} />
    </div>
  );

  // The end of a save closes the editor, so an edit during the save would be lost.
  return (
    <fieldset className={styles.editor} disabled={busy}>
      <div className={styles.editorTop}>
        <div className={styles.editorHead}>
          <label className={styles.nameField}>
            Name
            <input
              ref={name}
              className={settings.input}
              value={theme.name}
              maxLength={40}
              onChange={(event) => onChange({ ...theme, name: event.target.value })}
            />
          </label>
          <span className={styles.editorButtons}>
            <Button onClick={onCancel}>Cancel</Button>
            <Button disabled={blocked} onClick={onSaveAsNew ?? (() => onSave(false))}>
              {onSaveAsNew ? 'Save as a new theme' : 'Save'}
            </Button>
            <Button variant="primary" disabled={blocked} onClick={() => onSave(true)}>
              Save and apply
            </Button>
          </span>
        </div>
        <div className={styles.editorPicture}>
          <ThemeSample theme={sample} picked={place} onPick={setPage} />
        </div>
        {clash && (
          <p role="alert" className={styles.clash}>
            {pageLabels[clash.place]}: no text color is readable on both{' '}
            <i style={{ background: clash.colors[0] }} /> {clash.colors[0]} and{' '}
            <i style={{ background: clash.colors[1] }} /> {clash.colors[1]}. Bring the two closer
            together to save this theme.
          </p>
        )}
        {notice && (
          <p role="status" className={styles.description}>
            {notice}
          </p>
        )}
        <ErrorText error={error} />
      </div>
      <div className={styles.columns}>
        <ul className={styles.pages} aria-label="Sections">
          {(['base', ...sectionIds, 'states', 'code', 'terminal-colors'] as const).map((id) => (
            <li key={id}>
              <button
                type="button"
                aria-current={page === id || undefined}
                data-first={id === 'states' || undefined}
                onClick={() => setPage(id)}
              >
                {pageLabels[id]}
                {id in theme.sections && (
                  <i
                    aria-hidden="true"
                    title="This section has values of its own"
                    className={styles.changed}
                  />
                )}
              </button>
            </li>
          ))}
        </ul>
        <div className={styles.values}>
          <h3 className={styles.name}>{pageLabels[page]}</h3>
          {page === 'states' ? (
            <>
              {stateIds.map((id) =>
                colorRow(stateNames[id], theme.states[id], (color) =>
                  onChange({ ...theme, states: { ...theme.states, [id]: color } }),
                ),
              )}
              {faint.length > 0 && (
                <p className={styles.text}>
                  These dots are hard to see in the sidebar:{' '}
                  {faint.map((id) => stateNames[id]).join(', ')}.
                </p>
              )}
            </>
          ) : page === 'code' ? (
            <>
              {codeIds.map((id) =>
                colorRow(capital(id), theme.code[id], (color) =>
                  onChange({ ...theme, code: { ...theme.code, [id]: color } }),
                ),
              )}
              {colorRow('Added line', theme.added, (added) => onChange({ ...theme, added }))}
              {colorRow('Removed line', theme.removed, (removed) =>
                onChange({ ...theme, removed }),
              )}
            </>
          ) : page === 'terminal-colors' ? (
            <>
              {colorRow('Cursor', theme.terminal.cursor, (cursor) =>
                onChange({ ...theme, terminal: { ...theme.terminal, cursor } }),
              )}
              {colorRow('Selection', theme.terminal.selection, (selection) =>
                onChange({ ...theme, terminal: { ...theme.terminal, selection } }),
              )}
              {theme.terminal.palette ? (
                paletteNames.map(({ index, name }) =>
                  colorRow(name, theme.terminal.palette![index]!, (color) =>
                    onChange({
                      ...theme,
                      terminal: {
                        ...theme.terminal,
                        palette: theme.terminal.palette!.with(index, color),
                      },
                    }),
                  ),
                )
              ) : (
                <p className={styles.description}>
                  The 16 standard colors come from the terminal.{' '}
                  <Button
                    size="sm"
                    onClick={() =>
                      onChange({
                        ...theme,
                        terminal: {
                          ...theme.terminal,
                          palette: startPalette,
                        },
                      })
                    }
                  >
                    Set my own
                  </Button>
                </p>
              )}
            </>
          ) : (
            <>
              {place === 'base' && Boolean(theme.scenes?.length) && (
                <div className={styles.row}>
                  <span className={styles.rowLabel}>Moving drawings</span>
                  <Button
                    size="sm"
                    aria-label="Remove the moving drawings"
                    onClick={() => onChange({ ...theme, scenes: [] })}
                  >
                    Remove
                  </Button>
                </div>
              )}
              {row(
                'Background',
                ['background'],
                <FillField
                  label="Background"
                  solidOnly={place === 'terminals'}
                  value={look.background}
                  onChange={(background) => set({ background })}
                />,
              )}
              {row(
                'Panels',
                ['panel'],
                <FillField
                  label="Panels"
                  solidOnly={false}
                  value={look.panel}
                  onChange={(panel) => set({ panel })}
                />,
              )}
              {row(
                'Border',
                ['border'],
                <div className={styles.fill}>
                  <ColorField
                    label="Border"
                    value={look.border.color}
                    onChange={(color) => set({ border: { ...look.border, color } })}
                  />
                  <Choice
                    label="Border width"
                    value={look.border.width}
                    options={[
                      [0, 'None'],
                      [1, '1 px'],
                      [2, '2 px'],
                      [3, '3 px'],
                    ]}
                    onChange={(width) => set({ border: { ...look.border, width } })}
                  />
                  <Choice
                    label="Border style"
                    value={look.border.style}
                    options={[
                      ['solid', 'Solid'],
                      ['dashed', 'Dashed'],
                      ['dotted', 'Dotted'],
                    ]}
                    onChange={(style) => set({ border: { ...look.border, style } })}
                  />
                </div>,
              )}
              {row(
                'Corners',
                ['corners'],
                <Slider
                  label="Corners"
                  max={3}
                  step={0.1}
                  value={look.corners}
                  onChange={(corners) => set({ corners })}
                />,
              )}
              {(['shadow', 'glow'] as const).map((key) =>
                row(
                  capital(key),
                  [key],
                  <div className={styles.fill}>
                    <ColorField
                      label={capital(key)}
                      value={look[key].color}
                      onChange={(color) => set({ [key]: { ...look[key], color } })}
                    />
                    <Slider
                      label={`${capital(key)} strength`}
                      value={look[key].strength}
                      onChange={(strength) => set({ [key]: { ...look[key], strength } })}
                    />
                  </div>,
                ),
              )}
              {row(
                'Accent',
                ['accent'],
                <ColorField
                  label="Accent"
                  value={look.accent}
                  onChange={(accent) => set({ accent })}
                />,
              )}
              {meanings.map(([key, label]) =>
                row(
                  label,
                  [key],
                  <ColorField
                    label={label}
                    value={look[key]}
                    onChange={(color) => set({ [key]: color })}
                  />,
                ),
              )}
              {(['interfaceFont', 'codeFont'] as const).map((key) =>
                row(
                  key === 'codeFont' ? 'Code font' : 'Interface font',
                  [key],
                  <FontField
                    key={place}
                    kind={key}
                    label={key === 'codeFont' ? 'Code font' : 'Interface font'}
                    value={look[key]}
                    onChange={(font) => set({ [key]: font })}
                  />,
                ),
              )}
            </>
          )}
          {page !== 'states' && page !== 'terminal-colors' && (
            <div className={styles.text}>
              <b>Text</b>
              <p>
                sessionhub picks the text colors, so that text stays readable on every background
                here.
                {shifts.length > 0 &&
                  ' As text, it shows these colors in a shade that reads better:'}
              </p>
              {shifts.length > 0 && (
                <ul>
                  {shifts.map((shift) => (
                    <li key={shift.name}>
                      <i style={{ background: shift.from }} /> →{' '}
                      <i style={{ background: shift.to }} />{' '}
                      {capital(shift.name.replace('Code, ', ''))}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </fieldset>
  );
}
