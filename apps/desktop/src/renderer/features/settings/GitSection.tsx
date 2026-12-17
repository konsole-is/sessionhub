import type { Config } from '@sessionhub/protocol';
import { Button } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { CheckSetting, NumberSetting, TextAreaSetting } from './fields.tsx';
import { SettingsGroup } from './SettingsGroup.tsx';
import type { SectionProps } from './SettingsView.tsx';
import styles from './Settings.module.css';

type Reviews = Config['reviews'];
type GithubPoll = Config['hosts']['github'];

/** Auto-fix counts as on while it sends review feedback or CI results. */
export function autoFixOn(reviews: Reviews): boolean {
  return reviews.autoFix || reviews.ciResults;
}

/**
 * The Git tab of Settings: how sessionhub checks pull requests, what of them waits for the
 * owner, and a card that shows auto-fix and opens its tab with `onOpenAutoFix`.
 */
export function GitSection({
  config,
  save,
  errors,
  onOpenAutoFix,
}: SectionProps & { onOpenAutoFix: () => void }) {
  const github = config.hosts.github;
  const setGithub = <K extends keyof GithubPoll>(field: K, value: GithubPoll[K]) =>
    save(`hosts.github.${field}`, (current) => ({
      ...current,
      hosts: { ...current.hosts, github: { ...current.hosts.github, [field]: value } },
    }));
  const setWait = (kind: keyof Reviews['waits'], value: boolean) =>
    save(`reviews.waits.${kind}`, (current) => ({
      ...current,
      reviews: { ...current.reviews, waits: { ...current.reviews.waits, [kind]: value } },
    }));
  const reviews = config.reviews;
  return (
    <>
      <SettingsGroup id="pull-requests">
        <CheckSetting
          label="Check GitHub for the status of pull requests"
          checked={github.enabled}
          error={errors['hosts.github.enabled']}
          onSave={(value) => setGithub('enabled', value)}
        />
        <NumberSetting
          label="Minutes between checks of a running session"
          value={github.liveIntervalMinutes}
          error={errors['hosts.github.liveIntervalMinutes']}
          faded={!github.enabled}
          onSave={(value) => setGithub('liveIntervalMinutes', value)}
        />
        <NumberSetting
          label="Minutes between checks of other pull requests"
          value={github.idleIntervalMinutes}
          error={errors['hosts.github.idleIntervalMinutes']}
          faded={!github.enabled}
          onSave={(value) => setGithub('idleIntervalMinutes', value)}
        />
      </SettingsGroup>
      <SettingsGroup id="waits">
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
            save('reviews.waitingBots', (current) => ({
              ...current,
              reviews: {
                ...current.reviews,
                waitingBots: text
                  .split('\n')
                  .map((login) => login.trim())
                  .filter(Boolean),
              },
            }))
          }
        />
      </SettingsGroup>
      <SettingsGroup id="autofix-card" card={false}>
        <AutoFixCard reviews={reviews} onOpen={onOpenAutoFix} />
      </SettingsGroup>
    </>
  );
}

/** What auto-fix does now, in one line. */
function autoFixLine(reviews: Reviews): string {
  const feedback = reviews.autoFix
    ? `New review feedback goes to the session ${reviews.sendWhen === 'now' ? 'at once' : 'when its agent waits for input'}.`
    : 'Review feedback waits for you.';
  const ci = reviews.ciResults ? 'CI results go to the session too.' : 'CI results do not.';
  return `${feedback} ${ci}`;
}

function AutoFixCard({ reviews, onOpen }: { reviews: Reviews; onOpen: () => void }) {
  const on = autoFixOn(reviews);
  return (
    <div className={styles.autoFixCard}>
      <div className={styles.autoFixText}>
        <span className={styles.autoFixTitle}>
          Auto-fix <OnMark on={on} />
        </span>
        <span className={styles.hint}>{autoFixLine(reviews)}</span>
      </div>
      <Button size="sm" onClick={onOpen}>
        Auto-fix settings
        <Icon name="chevron" size={12} />
      </Button>
    </div>
  );
}

/** A small On or Off mark. */
export function OnMark({ on }: { on: boolean }) {
  return <span className={on ? styles.markOn : styles.markOff}>{on ? 'On' : 'Off'}</span>;
}
