import { useId, useState } from 'react';
import type { Config } from '@sessionhub/protocol';
import { autoFixMessages, DEFAULT_REVIEW_INSTRUCTIONS } from '@sessionhub/protocol/auto-fix';
import { Button } from '../../components/Button.tsx';
import { CheckSetting, RadioSetting, type SaveOutcome } from './fields.tsx';
import styles from './Settings.module.css';

type Reviews = Config['reviews'];

/** An entry as auto-fix sends it, for the preview. */
const example =
  '[sessionhub comment 12 · https://github.com/acme/widgets/pull/5 comment]\n' +
  'GitHub comment by octocat:\n' +
  '> Please rename this to fetchWidgets.';

/**
 * The Review alerts section of Settings: what waits for the owner in the Git tab, and auto-fix,
 * which sends new review feedback to the session of its pull request or issue. `onSave` saves
 * the field `field` with the change `change`.
 */
export function ReviewAlertsSection({
  reviews,
  onSave,
  errors,
}: {
  reviews: Reviews;
  onSave: (field: string, change: (reviews: Reviews) => Reviews) => Promise<SaveOutcome>;
  errors: Record<string, string>;
}) {
  const setWait = (kind: keyof Reviews['waits'], value: boolean) =>
    onSave(`reviews.waits.${kind}`, (current) => ({
      ...current,
      waits: { ...current.waits, [kind]: value },
    }));
  const set = <K extends 'autoFix' | 'sendWhen' | 'instructions'>(field: K, value: Reviews[K]) =>
    onSave(`reviews.${field}`, (current) => ({ ...current, [field]: value }));
  return (
    <>
      <fieldset className={styles.fieldset}>
        <legend className={styles.label}>What waits for you</legend>
        <p className={styles.hint}>
          The Git tab counts it in red, and auto-fix sends only these kinds.
        </p>
        <CheckSetting
          label="Review threads on changed lines"
          checked={reviews.waits.threads}
          error={errors['reviews.waits.threads']}
          onSave={(value) => setWait('threads', value)}
        />
        <CheckSetting
          label="Comments and review texts"
          checked={reviews.waits.comments}
          error={errors['reviews.waits.comments']}
          onSave={(value) => setWait('comments', value)}
        />
        <CheckSetting
          label="Merge conflicts"
          checked={reviews.waits.conflicts}
          error={errors['reviews.waits.conflicts']}
          onSave={(value) => setWait('conflicts', value)}
        />
      </fieldset>
      <CheckSetting
        label="Send new review feedback to the session to fix"
        hint="As Send to fix does, with your instructions. What waits when you turn it on is not sent. The session posts its answer, or hands an entry back to you with a question."
        checked={reviews.autoFix}
        error={errors['reviews.autoFix']}
        onSave={(value) => set('autoFix', value)}
      />
      <RadioSetting
        label="Send it"
        value={reviews.sendWhen}
        options={[
          { value: 'idle', label: 'When the agent waits for input' },
          { value: 'now', label: 'At once' },
        ]}
        error={errors['reviews.sendWhen']}
        onSave={(value) => set('sendWhen', value)}
      />
      <Instructions
        value={reviews.instructions}
        error={errors['reviews.instructions']}
        onSave={(value) => set('instructions', value)}
      />
    </>
  );
}

/**
 * The instructions that end each message of auto-fix, with a preview of a message. The field
 * saves when it loses the focus, and Escape takes back an edit that is not saved yet.
 */
function Instructions({
  value,
  error,
  onSave,
}: {
  value: string;
  error?: string;
  onSave: (value: string) => Promise<SaveOutcome>;
}) {
  const id = useId();
  const previewId = useId();
  const [draft, setDraft] = useState(value);
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    setShown(value);
    setDraft(value);
  }
  const save = (text: string) => {
    if (text === value) return;
    void onSave(text).then((outcome) => {
      if (outcome === 'cancelled') setDraft(value);
    });
  };
  const [preview] = autoFixMessages([{ label: 'acme/widgets #5', blocks: [example] }], draft);
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        Your instructions
      </label>
      <textarea
        id={id}
        className={`${styles.input} ${styles.instructions}`}
        rows={5}
        value={draft}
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
      {error && (
        <span className={styles.error} role="alert">
          {error}
        </span>
      )}
      {value !== DEFAULT_REVIEW_INSTRUCTIONS && (
        <div>
          <Button size="sm" onClick={() => save(DEFAULT_REVIEW_INSTRUCTIONS)}>
            Reset to the default
          </Button>
        </div>
      )}
      <span id={previewId} className={styles.label}>
        A message of auto-fix
      </span>
      <pre aria-labelledby={previewId} className={styles.preview}>
        {preview}
      </pre>
    </div>
  );
}
