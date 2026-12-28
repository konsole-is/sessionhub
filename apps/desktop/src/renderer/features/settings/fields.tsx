import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from '../../components/Button.tsx';
import { useHiddenBySearch } from './search.ts';
import pickerStyles from '../../components/Picker.module.css';
import styles from './Settings.module.css';

/**
 * What a save did: `saved`, `cancelled` when the owner said no in the confirmation or the change
 * no longer applied, or `refused` when the value was refused or the write failed. The page shows
 * the reason of a refusal.
 */
export type SaveOutcome = 'saved' | 'cancelled' | 'refused';

/** The ids that link a control to its hint, its warning and its error. */
export function useDescription(
  hint: ReactNode | undefined,
  error: string | undefined,
  warning?: string,
) {
  const hintId = useId();
  const warningId = useId();
  const errorId = useId();
  const describedBy = [hint ? hintId : null, warning ? warningId : null, error ? errorId : null]
    .filter(Boolean)
    .join(' ');
  return { hintId, warningId, errorId, describedBy: describedBy || undefined };
}

/**
 * One setting: its label, hint, warning and error on the left and its control on the right, or under
 * them when `wide`. The label names the control with `labelFor`, or through `labelId` for a
 * control that `aria-labelledby` names. With `group`, the row is a fieldset that the label
 * names. `faded` only dims the row: its control still works.
 */
export function SettingRow({
  label,
  labelFor,
  labelId,
  searchTerms = [],
  hint,
  warning,
  error,
  hintId,
  warningId,
  errorId,
  group = false,
  wide = false,
  faded = false,
  children,
}: {
  label: string;
  labelFor?: string;
  labelId?: string;
  searchTerms?: string[];
  hint?: ReactNode;
  warning?: string;
  error?: string;
  hintId: string;
  warningId?: string;
  errorId: string;
  group?: boolean;
  wide?: boolean;
  faded?: boolean;
  children: ReactNode;
}) {
  const hidden = useHiddenBySearch(label, hint, ...searchTerms);
  const className = [styles.row, wide && styles.wide, faded && styles.faded]
    .filter(Boolean)
    .join(' ');
  const text = (
    <div className={styles.rowText}>
      {labelFor ? (
        <label htmlFor={labelFor} id={labelId} className={styles.label}>
          {label}
        </label>
      ) : (
        <span id={labelId} className={styles.label}>
          {label}
        </span>
      )}
      {hint && (
        <span id={hintId} className={styles.hint}>
          {hint}
        </span>
      )}
      {warning && (
        <span id={warningId} className={styles.warning}>
          {warning}
        </span>
      )}
      {error && (
        <span id={errorId} className={styles.error} role="alert">
          {error}
        </span>
      )}
    </div>
  );
  const control = <div className={styles.rowControl}>{children}</div>;
  return group ? (
    <fieldset className={className} aria-labelledby={labelId} hidden={hidden} data-setting>
      {text}
      {control}
    </fieldset>
  ) : (
    <div className={className} hidden={hidden} data-setting>
      {text}
      {control}
    </div>
  );
}

/**
 * A text field saves on Enter and either on blur or with a Save button. Escape undoes an edit that
 * is not saved yet, and then stops there. A save that the owner cancels puts the saved value
 * back. A refused value stays in the field, next to the reason. `warn` gets the text as it is now,
 * also before a save, and its warning does not stop a save. `wide` puts the field under its label
 * at the width of the row, for a row narrower than the field.
 */
export function TextSetting({
  label,
  value,
  onSave,
  hint,
  warn,
  error,
  type = 'text',
  placeholder,
  readOnly,
  explicitSave = false,
  faded,
  wide,
}: {
  label: string;
  value: string;
  onSave: (text: string) => Promise<SaveOutcome>;
  hint?: ReactNode;
  warn?: (text: string) => string | undefined;
  error?: string;
  type?: 'text' | 'number';
  placeholder?: string;
  readOnly?: boolean;
  explicitSave?: boolean;
  faded?: boolean;
  wide?: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const [shown, setShown] = useState(value);
  // A new saved value replaces the draft, such as after a save or a change in another window.
  if (value !== shown) {
    setShown(value);
    setDraft(value);
  }
  // The draft that a save is under way for, so Enter and the blur after it save once.
  const saving = useRef<string | null>(null);
  const warning = warn?.(draft);
  const description = useDescription(hint, error, warning);
  const commit = () => {
    if (readOnly || draft === value || draft === saving.current) return;
    saving.current = draft;
    void onSave(draft).then((outcome) => {
      saving.current = null;
      if (outcome === 'cancelled') setDraft(value);
    });
  };
  return (
    <SettingRow
      label={label}
      labelFor={id}
      hint={hint}
      warning={warning}
      error={error}
      faded={faded}
      wide={wide}
      {...description}
    >
      <div className={explicitSave ? styles.textField : undefined}>
        <input
          readOnly={readOnly}
          id={id}
          className={type === 'number' ? `${styles.input} ${styles.number}` : styles.input}
          type={type}
          value={draft}
          placeholder={placeholder}
          spellCheck={false}
          aria-describedby={description.describedBy}
          aria-invalid={error ? true : undefined}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={explicitSave ? undefined : commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit();
            else if (event.key === 'Escape' && draft !== value) {
              event.preventDefault();
              setDraft(value);
            }
          }}
        />
        {explicitSave && (
          <Button
            variant="primary"
            aria-label={`Save ${label}`}
            disabled={draft === value}
            onClick={commit}
          >
            Save
          </Button>
        )}
      </div>
    </SettingRow>
  );
}

/**
 * A text box of several lines that saves when it loses the focus. Escape takes back an edit that
 * is not saved yet. A save that the owner cancels puts the saved value back. With `defaultValue`,
 * a value other than the default shows a button that saves the default. The button's accessible
 * name holds the label, so that two such buttons in one section differ. `children` show under
 * the text box. As a function, they get the text as it is now, also before a save, such as for a
 * preview.
 */
export function TextAreaSetting({
  label,
  value,
  onSave,
  hint,
  error,
  defaultValue,
  rows = 5,
  readOnly,
  faded,
  children,
}: {
  label: string;
  value: string;
  onSave: (text: string) => Promise<SaveOutcome>;
  hint?: ReactNode;
  error?: string;
  defaultValue?: string;
  rows?: number;
  readOnly?: boolean;
  faded?: boolean;
  children?: ReactNode | ((text: string) => ReactNode);
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    setShown(value);
    setDraft(value);
  }
  const description = useDescription(hint, error);
  const save = (text: string) => {
    if (readOnly || text === value) return;
    void onSave(text).then((outcome) => {
      if (outcome === 'cancelled') setDraft(value);
    });
  };
  return (
    <SettingRow
      label={label}
      labelFor={id}
      hint={hint}
      error={error}
      faded={faded}
      wide
      {...description}
    >
      <textarea
        readOnly={readOnly}
        id={id}
        className={styles.textarea}
        rows={rows}
        value={draft}
        spellCheck={false}
        aria-describedby={description.describedBy}
        aria-invalid={error ? true : undefined}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => save(draft)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && draft !== value) {
            event.preventDefault();
            setDraft(value);
          }
        }}
      />
      {typeof children === 'function' ? children(draft) : children}
      {defaultValue !== undefined && value !== defaultValue && (
        <div>
          <Button
            size="sm"
            aria-label={`Reset ${label.toLowerCase()} to the default`}
            onClick={() => save(defaultValue)}
          >
            Reset to the default
          </Button>
        </div>
      )}
    </SettingRow>
  );
}

/** A number field that saves like TextSetting. Text that is not a number saves as NaN, which the schema refuses. */
export function NumberSetting({
  value,
  onSave,
  ...rest
}: {
  label: string;
  value: number;
  onSave: (value: number) => Promise<SaveOutcome>;
  hint?: ReactNode;
  error?: string;
  faded?: boolean;
}) {
  return (
    <TextSetting
      {...rest}
      type="number"
      value={String(value)}
      onSave={(text) => onSave(text.trim() === '' ? Number.NaN : Number(text))}
    />
  );
}

/** A switch that saves at once. */
export function CheckSetting({
  label,
  checked,
  onSave,
  hint,
  error,
  faded,
}: {
  label: string;
  checked: boolean;
  onSave: (checked: boolean) => Promise<SaveOutcome>;
  hint?: ReactNode;
  error?: string;
  faded?: boolean;
}) {
  const labelId = useId();
  const description = useDescription(hint, error);
  return (
    <SettingRow
      label={label}
      labelId={labelId}
      hint={hint}
      error={error}
      faded={faded}
      {...description}
    >
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={description.describedBy}
        className={styles.switch}
        onClick={() => void onSave(!checked)}
      >
        <span className={styles.knob} aria-hidden="true" />
      </button>
    </SettingRow>
  );
}

/** A choice from a list, which saves at once. */
export function SelectSetting<T extends string | number>({
  label,
  value,
  options,
  onSave,
  hint,
  error,
  faded,
  children,
}: {
  label: string;
  value: T;
  /** An icon of an option shows beside its label, in the list and in the closed field. */
  options: Array<{ value: T; label: string; icon?: ReactNode }>;
  onSave: (value: T) => Promise<SaveOutcome>;
  hint?: ReactNode;
  error?: string;
  faded?: boolean;
  /** Shown beside the list, such as a button that plays the sound. */
  children?: ReactNode;
}) {
  const id = useId();
  const withIcons = options.some((option) => option.icon);
  const chosen = options.find((option) => option.value === value);
  const description = useDescription(hint, error);
  return (
    <SettingRow
      label={label}
      labelFor={id}
      hint={hint}
      error={error}
      faded={faded}
      {...description}
    >
      <div className={styles.controlRow}>
        <select
          id={id}
          className={withIcons ? `${styles.select} ${pickerStyles.picker}` : styles.select}
          value={String(value)}
          aria-describedby={description.describedBy}
          onChange={(event) => {
            const option = options.find((item) => String(item.value) === event.target.value);
            if (option) void onSave(option.value);
          }}
          onKeyDown={(event) => {
            // A list with icons sends its keys to the page, from the option that has the focus.
            // Escape must close only the list, and the browser does that unless it is prevented.
            if (event.key === 'Escape' && event.target instanceof HTMLOptionElement)
              event.stopPropagation();
          }}
        >
          {withIcons && (
            <button type="button" aria-hidden="true">
              {chosen?.icon}
              {chosen?.label}
            </button>
          )}
          {options.map((option) => (
            <option key={String(option.value)} value={String(option.value)}>
              {option.icon}
              {option.label}
            </option>
          ))}
        </select>
        {children}
      </div>
    </SettingRow>
  );
}

const arrowSteps: Record<string, number> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

/**
 * A choice of two to four short options as segmented buttons, or of longer options as `cards`
 * under the label, which saves at once. The arrow keys move to the next or the previous option
 * and save it, as in a group of radio buttons.
 */
export function RadioSetting<T extends string | number>({
  label,
  value,
  options,
  onSave,
  hint,
  error,
  faded,
  cards = false,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string; description?: string }>;
  onSave: (value: T) => Promise<SaveOutcome>;
  hint?: ReactNode;
  error?: string;
  faded?: boolean;
  cards?: boolean;
}) {
  const labelId = useId();
  const description = useDescription(hint, error);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const showCards = cards || options.some((option) => option.description);
  const selected = options.findIndex((option) => option.value === value);
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = arrowSteps[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (index + step + options.length) % options.length;
    buttons.current[next]?.focus();
    void onSave(options[next]!.value);
  };
  return (
    <SettingRow
      label={label}
      labelId={labelId}
      hint={hint}
      error={error}
      faded={faded}
      wide={showCards}
      searchTerms={options.flatMap(({ label, description }) => [label, description ?? ''])}
      {...description}
    >
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={description.describedBy}
        className={showCards ? styles.choiceCards : styles.segmented}
      >
        {options.map((option, index) => (
          <button
            key={String(option.value)}
            ref={(button) => {
              buttons.current[index] = button;
            }}
            type="button"
            role="radio"
            aria-label={option.description ? option.label : undefined}
            aria-describedby={option.description ? `${labelId}-option-${index}` : undefined}
            aria-checked={index === selected}
            tabIndex={index === (selected < 0 ? 0 : selected) ? 0 : -1}
            className={showCards ? styles.choiceCard : styles.segment}
            onClick={() => {
              if (index !== selected) void onSave(option.value);
            }}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {showCards && <span className={styles.ring} aria-hidden="true" />}
            {option.label}
            {option.description && (
              <span className={styles.choiceDescription} id={`${labelId}-option-${index}`}>
                {option.description}
              </span>
            )}
          </button>
        ))}
      </div>
    </SettingRow>
  );
}
