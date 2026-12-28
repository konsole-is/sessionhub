import { useId, useState } from 'react';
import type { Config } from '@sessionhub/protocol';
import { autoFixMessages, DEFAULT_REVIEW_INSTRUCTIONS } from '@sessionhub/protocol/auto-fix';
import {
  DEFAULT_AUTO_FIX_RULE,
  DEFAULT_CI_INSTRUCTIONS,
} from '@sessionhub/protocol/agent-instructions';
import { Button } from '../../components/Button.tsx';
import {
  CheckSetting,
  RadioSetting,
  SettingRow,
  TextAreaSetting,
  useDescription,
  type SaveOutcome,
} from './fields.tsx';
import { SettingsGroup } from './SettingsGroup.tsx';
import type { SectionProps } from './SettingsView.tsx';
import styles from './Settings.module.css';

type Reviews = Config['reviews'];

/** An entry as auto-fix sends it, for the preview. */
const example =
  '[sessionhub comment 12 · https://github.com/acme/widgets/pull/5 comment]\n' +
  'GitHub comment by octocat:\n' +
  '> Please rename this to fetchWidgets.';

/**
 * The Auto-fix tab of Settings: auto-fix, which sends new review feedback to the session of its
 * pull request or issue, and CI results.
 */
export function AutoFixSection({ config, save, errors }: SectionProps) {
  const reviews = config.reviews;
  const set = <
    K extends
      'autoFix' | 'sendWhen' | 'instructions' | 'autoFixRule' | 'ciResults' | 'ciInstructions',
  >(
    field: K,
    value: Reviews[K],
  ) =>
    save(`reviews.${field}`, (current) => ({
      ...current,
      reviews: { ...current.reviews, [field]: value },
    }));
  return (
    <>
      <SettingsGroup id="review-feedback">
        <CheckSetting
          label="Send new review feedback to the session to fix"
          hint="The agent posts replies under your account or asks you a question. Replies about merge conflicts stay in sessionhub. Only new feedback goes to the agent."
          checked={reviews.autoFix}
          error={errors['reviews.autoFix']}
          onSave={(value) => set('autoFix', value)}
        />
        <RadioSetting
          label="When to send"
          value={reviews.sendWhen}
          options={[
            {
              value: 'idle',
              label: 'When the agent waits for input',
              description:
                'Send pending feedback together when the agent’s turn ends, even if the agent is waiting for CI.',
            },
            {
              value: 'now',
              label: 'At once',
              description:
                'Send feedback as it arrives. Codex queues it for the next turn. Claude Code can read it mid-turn.',
            },
          ]}
          error={errors['reviews.sendWhen']}
          faded={!reviews.autoFix}
          onSave={(value) => set('sendWhen', value)}
        />
        <Instructions
          value={reviews.instructions}
          error={errors['reviews.instructions']}
          faded={!reviews.autoFix}
          onSave={(value) => set('instructions', value)}
        />
        <TextAreaSetting
          label="Rule for sessions while auto-fix is on"
          hint="Added to the instructions of each session that starts or reopens while auto-fix is on, so that its own workflows leave review feedback to auto-fix."
          value={reviews.autoFixRule}
          defaultValue={DEFAULT_AUTO_FIX_RULE}
          error={errors['reviews.autoFixRule']}
          faded={!reviews.autoFix}
          onSave={(value) => set('autoFixRule', value)}
        />
      </SettingsGroup>
      <SettingsGroup id="ci-results">
        <CheckSetting
          label="Tell the session about CI results"
          hint="The agent gets the result when all checks on the latest commit finish, even if it’s idle. Failed checks include paths to their logs when available. The agent also hears when the pull request merges or closes. An agent that waits always hears about an approval, a merge or a close, even while this is off."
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
          faded={!reviews.ciResults}
          onSave={(value) => set('ciInstructions', value)}
        />
      </SettingsGroup>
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
  faded,
  onSave,
}: {
  value: string;
  error?: string;
  faded: boolean;
  onSave: (value: string) => Promise<SaveOutcome>;
}) {
  const id = useId();
  const previewId = useId();
  const description = useDescription(undefined, error);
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
    <SettingRow
      label="Your instructions"
      labelFor={id}
      error={error}
      faded={faded}
      wide
      {...description}
    >
      <textarea
        id={id}
        className={styles.textarea}
        rows={5}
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
      {value !== DEFAULT_REVIEW_INSTRUCTIONS && (
        <div>
          <Button size="sm" onClick={() => save(DEFAULT_REVIEW_INSTRUCTIONS)}>
            Reset to the default
          </Button>
        </div>
      )}
      <span id={previewId} className={styles.label}>
        Message preview
      </span>
      <pre aria-labelledby={previewId} className={styles.preview}>
        {preview}
      </pre>
    </SettingRow>
  );
}
