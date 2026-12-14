import { useState } from 'react';
import type { Activity, Artifact, Phase, Session } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useOverview } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { stateLabel } from '../../components/sessionState.ts';
import { StateDot } from '../../components/StateDot.tsx';
import { ago, clock } from '../../components/format.ts';
import { useNow } from '../../components/useNow.ts';
import { Artifacts } from './Artifacts.tsx';
import { Diagram } from './Diagram.tsx';
import { Markdown } from './Markdown.tsx';
import styles from './Overview.module.css';

interface OverviewProps {
  sessionId: string;
  onShowSession: (sessionId: string) => void;
  onOpenThreads: (prUrl: string) => void;
}

const phaseLabel: Record<Phase['state'], string> = {
  done: 'Done',
  doing: 'Doing',
  waiting: 'Waits for you',
  next: 'Next',
};

function reportedAt(at: number, now: number): string {
  const age = ago(at, now);
  return age === 'now' ? 'reported just now' : `reported ${age} ago`;
}

function Attention({ session }: { session: Session }) {
  const action = useAction();
  if (session.state !== 'needs_you' || !session.attention) return null;
  // An older daemon sends no attentionKind, and its permission prompts start with "Wants to ".
  const isPermission =
    session.attentionKind === undefined
      ? /^Wants to /.test(session.attention)
      : session.attentionKind === 'permission';
  const answer = (allow: boolean) =>
    void action.run(async () => {
      if (!(await request('sessions.answer', { sessionId: session.id, allow })))
        throw new Error('The prompt is gone, or the agent is not running. Answer in the terminal.');
    });
  return (
    <section className={styles.attention} aria-label="Needs you">
      <p>{session.attention}</p>
      {isPermission && !session.outside && (
        <div className={styles.actions}>
          <Button variant="primary" aria-disabled={action.busy} onClick={() => answer(true)}>
            Allow once
          </Button>
          <Button aria-disabled={action.busy} onClick={() => answer(false)}>
            Deny
          </Button>
        </div>
      )}
      <ErrorText error={action.error} />
    </section>
  );
}

function Phases({ phases }: { phases: Phase[] }) {
  return (
    <ol className={styles.phases}>
      {phases.map((phase, index) => (
        <li key={`${index}-${phase.title}`} className={styles.phase} data-state={phase.state}>
          <span className={styles.phaseMark} aria-hidden="true" />
          <div>
            <div className={styles.phaseTitle}>
              {phase.title} <span className={styles.muted}>· {phaseLabel[phase.state]}</span>
            </div>
            {phase.note && <div className={styles.muted}>{phase.note}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

function ActivityList({ activity }: { activity: Activity[] }) {
  return (
    <ol className={styles.activity}>
      {activity.map((entry) => (
        <li key={entry.id} data-tone={entry.tone}>
          <span className={styles.time}>{clock(entry.at)}</span>
          <span>{entry.text}</span>
        </li>
      ))}
    </ol>
  );
}

type SideTab = 'artifacts' | 'activity';

/** Remembers the tab of the side panel, for every session and the next start. */
const SIDE_TAB = 'sessionhub.overviewSideTab';

function readSideTab(): SideTab {
  return localStorage.getItem(SIDE_TAB) === 'activity' ? 'activity' : 'artifacts';
}

/**
 * The full-height panel beside the summary: the artifacts or the activity of the
 * session, one at a time, in a list that scrolls on its own.
 */
function SidePanel({
  artifacts,
  activity,
  onOpenThreads,
}: {
  artifacts: Artifact[];
  activity: Activity[];
  onOpenThreads: (prUrl: string) => void;
}) {
  const [tab, setTab] = useState<SideTab>(readSideTab);
  const choose = (next: SideTab) => {
    setTab(next);
    localStorage.setItem(SIDE_TAB, next);
  };
  const tabs: Array<{ id: SideTab; label: string; count: number }> = [
    { id: 'artifacts', label: 'Artifacts', count: artifacts.length },
    { id: 'activity', label: 'Activity', count: activity.length },
  ];
  return (
    <aside className={styles.side}>
      <div className={styles.sideTabs} role="tablist" aria-label="Artifacts and activity">
        {tabs.map((item) => (
          <button
            key={item.id}
            id={`overview-${item.id}-tab`}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            aria-controls="overview-side-panel"
            onClick={() => choose(item.id)}
          >
            {item.label}
            {item.count > 0 && (
              <>
                {' '}
                <span className={styles.count}>{item.count}</span>
              </>
            )}
          </button>
        ))}
      </div>
      <div
        id="overview-side-panel"
        className={styles.sideBody}
        role="tabpanel"
        aria-labelledby={`overview-${tab}-tab`}
      >
        {tab === 'artifacts' ? (
          <Artifacts artifacts={artifacts} onOpenThreads={onOpenThreads} />
        ) : activity.length === 0 ? (
          <p className={styles.empty}>What the session does appears here.</p>
        ) : (
          <ActivityList activity={activity} />
        )}
      </div>
    </aside>
  );
}

/** What the session did, what comes next, and what it produced. */
export function Overview({ sessionId, onShowSession, onOpenThreads }: OverviewProps) {
  const { data: overview, error } = useOverview(sessionId);
  const now = useNow();
  if (error) return <p className={styles.empty}>{error.message}</p>;
  if (!overview) return null;
  const { session, status, lastMessage, children, artifacts, activity } = overview;

  return (
    <div className={styles.grid}>
      <div className={styles.main}>
        {/* A new prompt gets a fresh Attention, without the error of the last answer. */}
        <Attention
          key={session.state === 'needs_you' ? (session.attention ?? '') : ''}
          session={session}
        />
        <section className={styles.card} aria-label="Summary">
          <h2 className={styles.heading}>
            Summary {status && <span className={styles.muted}>· {reportedAt(status.at, now)}</span>}
          </h2>
          {status ? (
            <Markdown className={styles.summary} text={status.summary} />
          ) : lastMessage ? (
            <>
              <Markdown className={styles.summary} text={lastMessage} />
              <p className={styles.muted}>
                The last message of the session. It has not reported a summary yet.
              </p>
            </>
          ) : (
            <p className={styles.empty}>The session reports a summary here when a turn ends.</p>
          )}
        </section>
        {status && status.phases.length > 0 && (
          <section className={styles.card} aria-label="Phases">
            <h2 className={styles.heading}>Phases</h2>
            <Phases phases={status.phases} />
          </section>
        )}
        {children.length > 0 && (
          <section className={styles.card} aria-label="Sessions">
            <h2 className={styles.heading}>Sessions it started</h2>
            <ul className={styles.children}>
              {children.map((child) => (
                <li key={child.id}>
                  <button type="button" onClick={() => onShowSession(child.id)}>
                    <StateDot state={child.state} />
                    <span>{child.title}</span>
                    <span className={styles.muted}>{stateLabel[child.state]}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {status?.diagram && (
          <section className={styles.card} aria-label="Diagram">
            <h2 className={styles.heading}>Diagram</h2>
            <Diagram source={status.diagram} />
          </section>
        )}
      </div>
      <SidePanel artifacts={artifacts} activity={activity} onOpenThreads={onOpenThreads} />
    </div>
  );
}
