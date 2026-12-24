import { useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { bridge } from '../../api/bridge.ts';
import { keys, useSetupGithub } from '../../api/queries.ts';
import { Badge } from '../../components/Badge.tsx';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { CheckSetting } from '../settings/fields.tsx';
import type { SectionProps } from '../settings/SettingsView.tsx';
import settings from '../settings/Settings.module.css';
import { LookAgain } from './LookAgain.tsx';
import styles from './SetupPage.module.css';

const SIGN_IN = 'gh auth login';

function Section({
  id,
  title,
  mark,
  children,
}: {
  id: string;
  title: string;
  mark?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className={styles.section}>
      <h2 id={id} className={styles.sectionTitle}>
        {title}
        {mark}
      </h2>
      <div className={settings.card}>{children}</div>
    </section>
  );
}

export function RecommendedStep({ config, save, errors }: SectionProps) {
  const { reviews, worktrees } = config;
  return (
    <>
      <Section id="setup-auto-fix" title="Auto-fix" mark={<Badge tone="accent">Recommended</Badge>}>
        <CheckSetting
          label="Send new review feedback to the agent"
          hint="When someone comments on a pull request, the agent that made it gets the comment. The agent then changes the code, and posts its answers to GitHub from your account."
          checked={reviews.autoFix}
          error={errors['reviews.autoFix']}
          onSave={(autoFix) =>
            save('reviews.autoFix', (current) => ({
              ...current,
              reviews: { ...current.reviews, autoFix },
            }))
          }
        />
      </Section>
      <Section id="setup-worktrees" title="Worktrees">
        <CheckSetting
          label="Give each new session its own branch and folder"
          hint="Your agents then do not change each other’s files. The new folder is next to the repository, with a name such as storefront-3f9a2c1d."
          checked={worktrees.startSessionsInWorktree}
          error={errors['worktrees.startSessionsInWorktree']}
          onSave={(startSessionsInWorktree) =>
            save('worktrees.startSessionsInWorktree', (current) => ({
              ...current,
              worktrees: { ...current.worktrees, startSessionsInWorktree },
            }))
          }
        />
      </Section>
      <Section id="setup-github" title="GitHub">
        <Github />
      </Section>
    </>
  );
}

/** Whether the GitHub CLI works, and what the user must do when it does not. */
function Github() {
  const client = useQueryClient();
  const { data, error, isFetching } = useSetupGithub();
  const state = data?.state;
  const readAgain = () => void client.invalidateQueries({ queryKey: keys.setupGithub });
  return (
    <div className={settings.row}>
      <div className={settings.rowText}>
        <span className={settings.integrationName}>
          <Icon name="github" size={14} />
          GitHub CLI (gh)
          {state === 'ready' && <Badge tone="done">Ready</Badge>}
          {state === 'missing' && <Badge tone="attention">Not found</Badge>}
          {state === 'signed_out' && <Badge tone="attention">Not signed in</Badge>}
          {state === 'unreachable' && <Badge tone="attention">No answer</Badge>}
        </span>
        <span className={settings.hint}>
          {state === 'ready'
            ? `Signed in as ${data!.detail}. Pull requests, reviews and auto-fix work.`
            : state === 'missing'
              ? 'Pull requests, reviews and auto-fix need it. Install it, then look again.'
              : state === 'signed_out'
                ? 'Pull requests, reviews and auto-fix need it. Run this command in a terminal, then look again.'
                : state === 'unreachable'
                  ? 'Pull requests, reviews and auto-fix need it.'
                  : error
                    ? ''
                    : 'Asking GitHub…'}
        </span>
        {state === 'signed_out' && (
          <span className={styles.command}>
            <code>{SIGN_IN}</code>
            <Button size="sm" onClick={() => void bridge().clipboard.writeText(SIGN_IN)}>
              Copy
            </Button>
          </span>
        )}
        <ErrorText error={state === 'unreachable' ? data!.detail : (error?.message ?? null)} />
        {state === 'missing' && <LookAgain queryKey={keys.setupGithub} missing="gh" />}
      </div>
      {state === 'missing' && (
        <Button
          aria-label="How to install the GitHub CLI"
          onClick={() => void bridge().openUrl('https://cli.github.com')}
        >
          How to install
          <Icon name="external" size={12} />
        </Button>
      )}
      {(state === 'signed_out' || state === 'unreachable' || error) && (
        <Button disabled={isFetching} onClick={readAgain}>
          {isFetching ? 'Looking…' : 'Look again'}
        </Button>
      )}
    </div>
  );
}
