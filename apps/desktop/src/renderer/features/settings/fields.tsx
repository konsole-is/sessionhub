import { useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../components/Button.tsx';
import styles from './Settings.module.css';

/**
 * What a save did: `saved`, `cancelled` when the owner said no in the confirmation, or `refused`
 * when the value was refused or the write failed. The page shows the reason of a refusal.
 */
export type SaveOutcome = 'saved' | 'cancelled' | 'refused';

/** The ids that link a control to its hint and to its error. */
function useDescription(hint: ReactNode | undefined, error: string | undefined) {
  const hintId = useId();
  const errorId = useId();
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ');
  const text = (
    <>
      {hint && (
        <span id={hintId} className={styles.hint}>
          {hint}
        </span>
      )}
      {error && (
        <span id={errorId} className={styles.error} role="alert">
          {error}
        </span>
      )}
    </>
  );
  return { describedBy: describedBy || undefined, text };
}

/**
 * A text field that saves on Enter and when it loses the focus. Escape takes back an edit that
 * is not saved yet, and then stops there. A save that the owner cancels puts the saved value
 * back. A refused value stays in the field, next to the reason.
 */
export function TextSetting({
  label,
  value,
  onSave,
  hint,
  error,
  type = 'text',
  placeholder,
  readOnly,
}: {
  label: string;
  value: string;
  onSave: (text: string) => Promise<SaveOutcome>;
  hint?: ReactNode;
  error?: string;
  type?: 'text' | 'number';
  placeholder?: string;
  readOnly?: boolean;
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
  const description = useDescription(hint, error);
  const commit = () => {
    if (readOnly || draft === value || draft === saving.current) return;
    saving.current = draft;
    void onSave(draft).then((outcome) => {
      saving.current = null;
      if (outcome === 'cancelled') setDraft(value);
    });
  };
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <input
        readOnly={readOnly}
        id={id}
        className={styles.input}
        type={type}
        value={draft}
        placeholder={placeholder}
        spellCheck={false}
        aria-describedby={description.describedBy}
        aria-invalid={error ? true : undefined}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
          else if (event.key === 'Escape' && draft !== value) {
            event.preventDefault();
            setDraft(value);
          }
        }}
      />
      {description.text}
    </div>
  );
}

/**
 * A text box of several lines that saves when it loses the focus. Escape takes back an edit that
 * is not saved yet. A save that the owner cancels puts the saved value back. With `defaultValue`,
 * a value other than the default shows a button that saves the default. The button's accessible
 * name holds the label, so that two such buttons in one section differ.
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
}: {
  label: string;
  value: string;
  onSave: (text: string) => Promise<SaveOutcome>;
  hint?: ReactNode;
  error?: string;
  defaultValue?: string;
  rows?: number;
  readOnly?: boolean;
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
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <textarea
        readOnly={readOnly}
        id={id}
        className={`${styles.input} ${styles.instructions}`}
        rows={rows}
        value={draft}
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
      {description.text}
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
    </div>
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
}: {
  label: string;
  checked: boolean;
  onSave: (checked: boolean) => Promise<SaveOutcome>;
  hint?: ReactNode;
  error?: string;
}) {
  const description = useDescription(hint, error);
  return (
    <div className={styles.field}>
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={checked}
          aria-describedby={description.describedBy}
          onChange={(event) => void onSave(event.target.checked)}
        />
        {label}
      </label>
      {description.text}
    </div>
  );
}

/** A choice from a short list, which saves at once. */
export function SelectSetting<T extends string | number>({
  label,
  value,
  options,
  onSave,
  hint,
  error,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onSave: (value: T) => Promise<SaveOutcome>;
  hint?: ReactNode;
  error?: string;
}) {
  const id = useId();
  const description = useDescription(hint, error);
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <select
        id={id}
        className={styles.input}
        value={String(value)}
        aria-describedby={description.describedBy}
        onChange={(event) => {
          const option = options.find((item) => String(item.value) === event.target.value);
          if (option) void onSave(option.value);
        }}
      >
        {options.map((option) => (
          <option key={String(option.value)} value={String(option.value)}>
            {option.label}
          </option>
        ))}
      </select>
      {description.text}
    </div>
  );
}

/** A group of radio buttons, which saves at once. */
export function RadioSetting<T extends string>({
  label,
  value,
  options,
  onSave,
  hint,
  error,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onSave: (value: T) => Promise<SaveOutcome>;
  hint?: ReactNode;
  error?: string;
}) {
  const name = useId();
  const description = useDescription(hint, error);
  return (
    <fieldset className={styles.fieldset} aria-describedby={description.describedBy}>
      <legend className={styles.label}>{label}</legend>
      <div className={styles.radios}>
        {options.map((option) => (
          <label key={option.value} className={styles.check}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={option.value === value}
              onChange={() => void onSave(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
      {description.text}
    </fieldset>
  );
}
