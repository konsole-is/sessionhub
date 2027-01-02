import { useId, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  autopilotRepository,
  isFreeStep,
  decisionModes,
  type DecisionMode,
  type ProjectAutopilot,
  type ProjectView,
} from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { keys, useConfig, useFeature } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import styles from './Autopilot.module.css';

const modeLabels = {
  manual: 'Manual',
  delegated: 'Delegated',
  autonomous: 'Fully autonomous',
};
const modeHints = {
  manual: 'You accept or reject each proposal.',
  delegated:
    'A separate agent reviews each proposal when a session slot is free. You decide if the review fails.',
  autonomous: 'The proposing agent decides immediately, without a second review.',
};

interface AutopilotProps {
  view: ProjectView;
  settings: ProjectAutopilot;
  open: boolean;
  onToggle: () => void;
  showStep: (id: string) => void;
}

/** Pausing always uses the saved settings, even while the owner edits a prompt or limit. */
export function Autopilot({ view, settings, open, onToggle, showStep }: AutopilotProps) {
  const { project, steps, repositories } = view;
  const { enabled } = settings;
  const client = useQueryClient();
  const config = useConfig();
  const action = useAction();
  const canDelegate = useFeature('autopilot-decisions') ?? settings.decisionMode !== undefined;
  const modeHint = useId();
  const savedMode = settings.decisionMode ?? 'manual';
  const limitHint = useId();
  const promptHint = useId();
  const [draft, setDraft] = useState<{
    decisionMode: DecisionMode;
    limit: string;
    inherited: boolean;
    override: string;
  } | null>(null);
  const form = draft ?? {
    decisionMode: savedMode,
    limit: String(settings.limit),
    inherited: settings.prompt === null,
    override: settings.prompt ?? '',
  };
  const { decisionMode, limit, inherited, override } = form;
  const prompt = inherited ? null : override;
  const valid = Number.isSafeInteger(Number(limit)) && Number(limit) > 0;
  const changed =
    decisionMode !== savedMode || Number(limit) !== settings.limit || prompt !== settings.prompt;

  const save = (next: boolean, applyDraft = false) => {
    void action.run(async () => {
      const mode = applyDraft ? decisionMode : savedMode;
      const updated = await request('projects.setAutopilot', {
        ...(canDelegate && (mode !== 'manual' || settings.decisionMode) && { decisionMode: mode }),
        projectId: project.id,
        enabled: next,
        limit: applyDraft ? Number(limit) : settings.limit,
        prompt: applyDraft ? prompt : settings.prompt,
      });
      client.setQueryData(keys.project(project.id), updated);
      if (applyDraft) setDraft(null);
    });
  };

  const free = steps.filter(isFreeStep);
  const incomplete = free.filter(
    (step) => !step.dependenciesDeclared || !autopilotRepository(step, repositories),
  );
  const first = incomplete[0];
  const titles = new Map(free.map((step) => [step.id, step.title]));
  const failures = settings.failures
    .map(({ stepIds, message }) => ({ stepIds: stepIds.filter((id) => titles.has(id)), message }))
    .filter(({ stepIds }) => stepIds.length > 0);
  return (
    <section className={styles.bar} aria-label="Autopilot">
      <div className={styles.row}>
        <button type="button" className={styles.toggle} aria-expanded={open} onClick={onToggle}>
          <Icon name="chevron" size={12} />
          Autopilot settings
        </button>
        <span>
          <b className={enabled ? styles.on : undefined}>{enabled ? 'On' : 'Off'}</b>
          {' · '}Limit {settings.limit} ·{' '}
          {settings.prompt === null ? 'Default prompt' : 'Project prompt'}
          {settings.prompt === '' && ' (empty)'}
          {canDelegate && ' · Decisions: ' + modeLabels[savedMode]}
          {!open && changed && ' · Unsaved changes'}
        </span>
        <Button
          size="sm"
          className={styles.end}
          disabled={action.busy || (!enabled && changed)}
          onClick={() => save(!enabled)}
        >
          {enabled ? 'Pause autopilot' : 'Start autopilot'}
        </Button>
      </div>
      {open && (
        <div className={styles.edit}>
          <p>
            Autopilot starts ready steps and resumes sessions that waited for them. Pausing lets
            active sessions continue.
          </p>
          <div className={styles.row}>
            <label>
              Active session limit
              <input
                type="number"
                min={1}
                step={1}
                value={limit}
                disabled={action.busy}
                aria-invalid={!valid}
                aria-describedby={limitHint}
                onChange={(event) => setDraft({ ...form, limit: event.target.value })}
              />
            </label>
            <span id={limitHint} className={valid ? undefined : styles.attention}>
              {valid
                ? 'Includes sessions you start manually.'
                : 'Enter a whole number of 1 or more.'}
            </span>
          </div>
          {canDelegate && (
            <div className={styles.row}>
              <label>
                Project decisions
                <select
                  aria-describedby={modeHint}
                  disabled={action.busy}
                  value={decisionMode}
                  onChange={(event) =>
                    setDraft({ ...form, decisionMode: event.target.value as DecisionMode })
                  }
                >
                  {decisionModes.map((mode) => (
                    <option key={mode} value={mode}>
                      {modeLabels[mode]}
                    </option>
                  ))}
                </select>
              </label>
              <span id={modeHint}>
                {modeHints[decisionMode]} Applies to new proposals and revisions while autopilot is
                on.
              </span>
            </div>
          )}
          <div className={styles.row}>
            <span>{inherited ? 'Default prompt' : 'Project prompt'}</span>
            <label>
              <input
                type="checkbox"
                checked={inherited}
                disabled={action.busy}
                onChange={(event) => setDraft({ ...form, inherited: event.target.checked })}
              />
              Use default
            </label>
          </div>
          <textarea
            rows={3}
            aria-label={inherited ? 'Default prompt' : 'Project prompt'}
            aria-describedby={promptHint}
            readOnly={inherited}
            disabled={action.busy}
            value={prompt ?? config.data?.autopilotPrompt ?? ''}
            placeholder={inherited && !config.data ? 'Reading Settings…' : 'No extra instructions'}
            onChange={(event) => setDraft({ ...form, override: event.target.value })}
          />
          {inherited && config.error && <ErrorText error={config.error.message} />}
          <div className={styles.row}>
            <span id={promptHint}>
              {inherited
                ? 'New sessions follow Settings → Agents.'
                : 'Leave blank for no extra instructions in new sessions.'}
            </span>
            <div className={styles.end}>
              {changed && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={action.busy}
                  onClick={() => setDraft(null)}
                >
                  Discard changes
                </Button>
              )}
              <Button
                size="sm"
                disabled={action.busy || !changed || !valid}
                onClick={() => save(enabled, true)}
              >
                {enabled ? 'Save and retry failed starts' : 'Save changes'}
              </Button>
            </div>
          </div>
        </div>
      )}
      <ErrorText error={action.error} />
      {failures.length > 0 && (
        <div className={styles.row}>
          <div className={styles.failures} role="alert">
            {failures.map(({ stepIds, message }) => (
              <p key={stepIds.join(',')}>
                {stepIds.map((id) => titles.get(id)).join(', ')} did not start. {message}
              </p>
            ))}
          </div>
          {enabled ? (
            <Button size="sm" disabled={action.busy || changed} onClick={() => save(true)}>
              Retry failed starts
            </Button>
          ) : (
            <span>Starting autopilot retries these steps.</span>
          )}
        </div>
      )}
      {(open || enabled) &&
        (!repositories.length ? (
          <p>Add a session with a repository to this project before autopilot can start steps.</p>
        ) : (
          first && (
            <div className={styles.row}>
              <span>
                {incomplete.length === 1 ? '1 step needs' : `${incomplete.length} steps need`}{' '}
                confirmed dependencies or a repository.
              </span>
              <button type="button" className={styles.toggle} onClick={() => showStep(first.id)}>
                Review dependencies for "{first.title}"
              </button>
            </div>
          )
        ))}
    </section>
  );
}
