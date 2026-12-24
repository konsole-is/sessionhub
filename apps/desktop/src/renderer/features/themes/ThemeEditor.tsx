import { useId, useMemo, useState, type ReactNode } from 'react';
import { Button } from '../../components/Button.tsx';
import settings from '../settings/Settings.module.css';
import { midnight, neon } from './builtin.ts';
import { lookOf, resolveTheme, type Place } from './resolve.ts';
import {
  codeIds,
  sectionIds,
  sectionLabels,
  stateIds,
  type Fill,
  type Look,
  type Theme,
} from './theme.ts';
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

function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <span className={styles.color}>
      <input
        type="color"
        aria-label={label}
        className={styles.swatch}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <input
        aria-label={`${label}, as text`}
        className={styles.hex}
        spellCheck={false}
        value={typed ?? value}
        onChange={(event) => {
          const text = event.target.value;
          setTyped(text);
          if (/^#[0-9a-f]{6}$/i.test(text)) onChange(text.toLowerCase());
        }}
        onBlur={() => setTyped(null)}
      />
    </span>
  );
}

function Choice<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<[T, string]>;
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <span role="radiogroup" aria-label={label} className={settings.segmented}>
      {options.map(([option, text]) => (
        <label key={option} className={styles.choice}>
          <input
            type="radio"
            name={name}
            checked={option === value}
            onChange={() => onChange(option)}
          />
          {text}
        </label>
      ))}
    </span>
  );
}

function Slider({
  label,
  value,
  max = 1,
  onChange,
}: {
  label: string;
  value: number;
  max?: number;
  onChange: (value: number) => void;
}) {
  return (
    <input
      type="range"
      aria-label={label}
      className={styles.slider}
      min={0}
      max={max}
      step={max / 20}
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
    />
  );
}

function FillField({
  label,
  value,
  solidOnly,
  onChange,
}: {
  label: string;
  value: Fill;
  solidOnly: boolean;
  onChange: (value: Fill) => void;
}) {
  const gradient = typeof value === 'string' ? null : value;
  const stops = gradient?.stops ?? [value as string];
  return (
    <div className={styles.fill}>
      {!solidOnly && (
        <Choice
          label={`${label}, kind`}
          value={gradient ? 'gradient' : 'solid'}
          options={[
            ['solid', 'Solid'],
            ['gradient', 'Gradient'],
          ]}
          onChange={(kind) =>
            onChange(kind === 'solid' ? stops[0]! : { angle: 160, stops: [stops[0]!, stops[0]!] })
          }
        />
      )}
      {stops.map((stop, index) => (
        <ColorField
          key={index}
          label={gradient ? `${label}, color ${index + 1}` : label}
          value={stop}
          onChange={(color) =>
            onChange(gradient ? { ...gradient, stops: stops.with(index, color) } : color)
          }
        />
      ))}
      {gradient && (
        <span className={styles.gradientTools}>
          <Slider
            label={`${label}, angle`}
            max={360}
            value={gradient.angle}
            onChange={(angle) => onChange({ ...gradient, angle: Math.round(angle) })}
          />
          <Button
            size="sm"
            disabled={stops.length >= 4}
            onClick={() => onChange({ ...gradient, stops: [...stops, stops.at(-1)!] })}
          >
            Add color
          </Button>
          <Button
            size="sm"
            disabled={stops.length <= 2}
            onClick={() => onChange({ ...gradient, stops: stops.slice(0, -1) })}
          >
            Remove
          </Button>
        </span>
      )}
    </div>
  );
}

const fonts = {
  interfaceFont: [
    [midnight.base.interfaceFont, 'Geist'],
    ['system-ui, sans-serif', 'System'],
    ["Georgia, 'Times New Roman', serif", 'Serif'],
    [midnight.base.codeFont, 'Geist Mono'],
  ],
  codeFont: [
    [midnight.base.codeFont, 'Geist Mono'],
    ["'JetBrains Mono', monospace", 'JetBrains Mono'],
    ['ui-monospace, monospace', 'System mono'],
  ],
} satisfies Record<string, Array<[string, string]>>;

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
 * `onSaveAsNew` is set for the theme in use: the app follows that theme, so it has no save that
 * leaves the app as it is.
 */
export function ThemeEditor({
  theme,
  onChange,
  onCancel,
  onSave,
  onSaveAsNew,
}: {
  theme: Theme;
  onChange: (theme: Theme) => void;
  onCancel: () => void;
  onSave: (apply: boolean) => void;
  onSaveAsNew: (() => void) | null;
}) {
  const [page, setPage] = useState<Page>('base');
  const resolved = useMemo(() => resolveTheme(theme), [theme]);
  const place: Place =
    page === 'states' || page === 'code' || page === 'terminal-colors' ? 'base' : page;
  const clash = resolved.clashes[0];
  const blocked = Boolean(clash) || theme.name.trim() === '';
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
                onClick={() =>
                  onChange({
                    ...theme,
                    sections: {
                      ...theme.sections,
                      [place]: Object.fromEntries(
                        Object.entries(own ?? {}).filter(
                          ([key]) => !keys.includes(key as keyof Look),
                        ),
                      ),
                    },
                  })
                }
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

  return (
    <div className={styles.editor}>
      <div className={styles.editorHead}>
        <label className={styles.nameField}>
          Name
          <input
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
      <ThemeSample theme={theme} picked={place} onPick={setPage} />
      {clash && (
        <p role="alert" className={styles.clash}>
          {pageLabels[clash.place]}: no text color is readable on both{' '}
          <i style={{ background: clash.colors[0] }} /> {clash.colors[0]} and{' '}
          <i style={{ background: clash.colors[1] }} /> {clash.colors[1]}. Bring the two closer
          together to save this theme.
        </p>
      )}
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
                  <i title="This section has values of its own" className={styles.changed} />
                )}
              </button>
            </li>
          ))}
        </ul>
        <div className={styles.values}>
          <h3 className={styles.name}>{pageLabels[page]}</h3>
          {page === 'states' ? (
            stateIds.map((id) =>
              colorRow(stateNames[id], theme.states[id], (color) =>
                onChange({ ...theme, states: { ...theme.states, [id]: color } }),
              ),
            )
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
                          palette: neon.terminal.palette,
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
                  max={2.5}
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
                  <select
                    aria-label={key === 'codeFont' ? 'Code font' : 'Interface font'}
                    className={settings.select}
                    value={look[key]}
                    onChange={(event) => set({ [key]: event.target.value })}
                  >
                    {fonts[key].map(([value, label]) => (
                      <option key={label} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>,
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
    </div>
  );
}
