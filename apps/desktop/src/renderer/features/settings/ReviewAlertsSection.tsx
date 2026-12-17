import { useId, useState } from 'react';
import type { Config } from '@sessionhub/protocol';
import {
  ALERT_SOUNDS,
  autoFixMessages,
  DEFAULT_REVIEW_INSTRUCTIONS,
} from '@sessionhub/protocol/auto-fix';
import {
  DEFAULT_AUTO_FIX_RULE,
  DEFAULT_CI_INSTRUCTIONS,
} from '@sessionhub/protocol/agent-instructions';
import { playAlertSound, soundNames } from '../alerts/sounds.ts';
import { Button } from '../../components/Button.tsx';
import {
  CheckSetting,
  RadioSetting,
  SelectSetting,
  TextAreaSetting,
  type SaveOutcome,
} from './fields.tsx';
import styles from './Settings.module.css';

type Reviews = Config['reviews'];

/** An entry as auto-fix sends it, for the preview. */
const example =
  '[sessionhub comment 12 · https://github.com/acme/widgets/pull/5 comment]\n' +
  'GitHub comment by octocat:\n' +
  '> Please rename this to fetchWidgets.';

/**
 * The Review alerts section of Settings: what waits for the owner in the Git tab, auto-fix,
 * which sends new review feedback to the session of its pull request or issue, and CI results.
 * `onSave` saves the field `field` with the change `change`.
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
  const set = <
    K extends
      'autoFix' | 'sendWhen' | 'instructions' | 'autoFixRule' | 'ciResults' | 'ciInstructions',
  >(
    field: K,
    value: Reviews[K],
  ) => onSave(`reviews.${field}`, (current) => ({ ...current, [field]: value }));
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
        <TextAreaSetting
          rows={3}
          label="Bots whose comments wait"
          hint="A review by a bot always waits. A plain comment by a bot waits only when its author is here. Write one login on each line."
          value={reviews.waitingBots.join('\n')}
          error={errors['reviews.waitingBots']}
          onSave={(text) =>
            onSave('reviews.waitingBots', (current) => ({
              ...current,
              waitingBots: text
                .split('\n')
                .map((login) => login.trim())
                .filter(Boolean),
            }))
          }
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
      <TextAreaSetting
        label="Rule for sessions while auto-fix is on"
        hint="Added to the instructions of each session that starts or reopens while auto-fix is on, so that its own workflows leave review feedback to auto-fix."
        value={reviews.autoFixRule}
        defaultValue={DEFAULT_AUTO_FIX_RULE}
        error={errors['reviews.autoFixRule']}
        onSave={(value) => set('autoFixRule', value)}
      />
      <CheckSetting
        label="Tell the session about CI results"
        hint="When all checks on the latest commit of a pull request finish, the session that owns it gets the result: a failure with the log files of the failed checks, and a pass when the session waits for it. Sessions then do not watch CI themselves."
        checked={reviews.ciResults}
        error={errors['reviews.ciResults']}
        onSave={(value) => set('ciResults', value)}
      />
      <TextAreaSetting
        label="Your instructions for CI results"
        hint="They end each message with CI results."
        value={reviews.ciInstructions}
        defaultValue={DEFAULT_CI_INSTRUCTIONS}
        error={errors['reviews.ciInstructions']}
        onSave={(value) => set('ciInstructions', value)}
      />
      <Notifications reviews={reviews} onSave={onSave} errors={errors} />
    </>
  );
}

type NotificationSettings = Reviews['notifications'];

/** The desktop notifications of review feedback, with a preview of one. */
function Notifications({
  reviews,
  onSave,
  errors,
}: {
  reviews: Reviews;
  onSave: (field: string, change: (reviews: Reviews) => Reviews) => Promise<SaveOutcome>;
  errors: Record<string, string>;
}) {
  const settings = reviews.notifications;
  const set = <K extends keyof NotificationSettings>(field: K, value: NotificationSettings[K]) =>
    onSave(`reviews.notifications.${field}`, (current) => ({
      ...current,
      notifications: { ...current.notifications, [field]: value },
    }));
  const previewId = useId();
  return (
    <fieldset className={styles.fieldset}>
      <legend className={styles.label}>Desktop notifications</legend>
      <p className={styles.hint}>
        {reviews.autoFix
          ? 'With auto-fix on, only a question of a session notifies.'
          : 'Each new entry that waits for you notifies once.'}{' '}
        No notification shows while sessionhub is closed; the entries still wait.
      </p>
      <CheckSetting
        label="Show desktop notifications"
        checked={settings.enabled}
        error={errors['reviews.notifications.enabled']}
        onSave={(value) => set('enabled', value)}
      />
      <CheckSetting
        label="Play a sound"
        checked={settings.sound}
        error={errors['reviews.notifications.sound']}
        onSave={(value) => set('sound', value)}
      />
      <div className={styles.soundRow}>
        <SelectSetting
          label="Sound"
          value={settings.soundName}
          options={ALERT_SOUNDS.map((sound) => ({ value: sound, label: soundNames[sound] }))}
          error={errors['reviews.notifications.soundName']}
          onSave={(value) => set('soundName', value)}
        />
        <Button size="sm" onClick={() => playAlertSound(settings.soundName)}>
          Play
        </Button>
      </div>
      <CheckSetting
        label="Not while I look at this session"
        hint="No notification about the session that the focused window shows."
        checked={settings.notWhileLooking}
        error={errors['reviews.notifications.notWhileLooking']}
        onSave={(value) => set('notWhileLooking', value)}
      />
      <span id={previewId} className={styles.label}>
        A notification
      </span>
      <div aria-labelledby={previewId} role="group" className={styles.preview}>
        <strong>acme/widgets #5: octocat commented</strong>
        <br />
        Please rename this to fetchWidgets.
      </div>
    </fieldset>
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
