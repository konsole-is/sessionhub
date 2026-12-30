import { type ReactNode, useState } from 'react';
import type { HostItem, Phase, Session } from '@sessionhub/protocol';
import { phaseLinks } from '@sessionhub/protocol';
import { Button } from '../../components/Button.tsx';
import { MergePrerequisite, type MergeRequirement } from './MergePrerequisite.tsx';
import { GitBrowser } from '../git/GitView.tsx';
import type { GitPhase } from '../git/git.ts';
import type { GitTarget } from '../git/target.ts';
import { useDetailKeys } from './ProjectFilePage.tsx';
import styles from './ProjectGitPage.module.css';

const hostLinks = (links: ReturnType<typeof phaseLinks>) =>
  links.flatMap((link) => (link.kind === 'pr' || link.kind === 'issue' ? [link.url] : []));

/**
 * The phases of a plan as the Git list groups by them: each with its steps, the items that
 * they link to, and the sessions that hold them.
 */
export function gitPhases(
  phases: Phase[],
  holder: (stepId: string) => string | undefined = () => undefined,
): GitPhase[] {
  let position = 0;
  return phases.map((phase, index) => ({
    id: String(index),
    title: phase.title,
    urls: hostLinks(phaseLinks(phase)),
    sessionIds: [phase, ...(phase.items ?? [])].flatMap(({ stepId }) => {
      const id = stepId && holder(stepId);
      return id ? [id] : [];
    }),
    steps: (phase.items ?? []).map((step) => ({
      id: String(++position),
      title: step.title,
      position,
      urls: hostLinks(phaseLinks(step)),
    })),
  }));
}

export function ProjectGitPage({
  name,
  initial,
  items,
  sessions,
  phases,
  onClose,
  onSession,
  requirement,
  draftReasons,
}: {
  name: string;
  initial: HostItem;
  requirement?: MergeRequirement;
  draftReasons?: ReadonlyMap<string, ReactNode>;
  items: HostItem[];
  sessions: Array<Pick<Session, 'id' | 'title'> & Partial<Pick<Session, 'state'>>>;
  /** The plan of the project, as `gitPhases` gives it. Without it, no grouping by phase. */
  phases?: GitPhase[];
  onClose: () => void;
  onSession?: (id: string) => void;
}) {
  const [target, open] = useState<GitTarget>({ key: initial.key, nonce: 1 });
  const scroll = useDetailKeys(onClose);
  return (
    <main className={styles.page} aria-label="Git">
      <header>
        <span>{name} / Git</span>
        <Button
          size="sm"
          shortcut="Esc"
          onClick={onClose}
          aria-keyshortcuts="Escape Shift+Backspace"
        >
          Back
        </Button>
      </header>
      <div className={styles.browser} ref={scroll} tabIndex={-1}>
        <GitBrowser
          sessionId=""
          view={{ items, hosts: [], threads: [] }}
          error={null}
          isFetching={false}
          sessions={sessions}
          target={target}
          {...(phases ? { phases } : {})}
          {...(onSession ? { onShowSession: onSession } : {})}
          stateDetails={(item) =>
            requirement && item.key === requirement.pullRequest.key ? (
              <MergePrerequisite
                requirement={requirement}
                showUpstream={(key) => open({ key, nonce: target.nonce + 1 })}
              />
            ) : (
              draftReasons?.get(item.url)
            )
          }
        />
      </div>
    </main>
  );
}
