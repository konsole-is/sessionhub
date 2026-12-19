import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type {
  Activity as ActivityEntry,
  Artifact,
  ArtifactRequest,
  Session,
} from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useGit, useOverview, useWorktrees } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { AskedDot } from '../../components/AskedDot.tsx';
import { Button } from '../../components/Button.tsx';
import { dialogOpen } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { isDone, stateLabel } from '../../components/sessionState.ts';
import { StateDot } from '../../components/StateDot.tsx';
import { ago } from '../../components/format.ts';
import { useNow } from '../../components/useNow.ts';
import { useParts } from '../../keys/useParts.ts';
import { Activity } from './Activity.tsx';
import { Artifacts, type ArtifactFocus } from './Artifacts.tsx';
import { Diagram } from './Diagram.tsx';
import { ClampedMarkdown } from './ClampedMarkdown.tsx';
import { SessionPendingChanges } from '../projects/PendingChanges.tsx';
import { DoneCard } from './DoneCard.tsx';
import { phaseLinkContext, Phases } from './Phases.tsx';
import { Worktrees } from './Worktrees.tsx';
import styles from './Overview.module.css';

interface OverviewProps {
  sessionId: string;
  onShowSession: (sessionId: string) => void;
  onOpenThreads: (prUrl: string) => void;
  /** Opens a pull request or an issue that the Git tab lists, by its URL. */
  onOpenGitItem?: (url: string) => void;
  /** Opens a file in the Changes tab. */
  onOpenFile?: (path: string) => void;
  /** The id of the request of the agent that the side panel opened last, kept while the view closes. */
  openedRequest?: number | null;
  onOpenedRequest?: (requestId: number) => void;
}

function reportedAt(at: number, now: number): string {
  const age = ago(at, now);
  return age === 'now' ? 'reported just now' : `reported ${age} ago`;
}

function Attention({ session, canAnswer }: { session: Session; canAnswer: boolean }) {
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
  const options = session.attentionKind === 'question' ? (session.attentionOptions ?? []) : [];
  const choose = (option: number) =>
    void action.run(async () => {
      if (!(await request('sessions.choose', { sessionId: session.id, option })))
        throw new Error(
          'The question is gone, or the agent is not running. Answer in the terminal.',
        );
    });
  return (
    <section className={styles.attention} aria-label="Needs you">
      <p>{session.attention}</p>
      {options.length > 0 && !session.outside && (
        <div className={styles.actions}>
          {options.map((option, index) => (
            <Button
              key={option}
              variant={index === 0 ? 'primary' : 'default'}
              aria-disabled={action.busy}
              onClick={() => choose(index)}
            >
              {option}
            </Button>
          ))}
        </div>
      )}
      {isPermission && canAnswer && !session.outside && (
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

/** What a waiting session waits on outside, and for how long. */
function Waiting({ session, now }: { session: Session; now: number }) {
  if (session.state !== 'waiting') return null;
  const since = session.waitingSince ?? null;
  const age = since === null ? null : ago(since, now);
  const how = age === null ? '' : age === 'now' ? ' since just now' : ` for ${age}`;
  return (
    <section className={styles.waiting} aria-label="Waiting">
      <p>
        Waiting on {session.attention ?? 'outside work'}
        {how}. The agent wakes up when it finishes.
      </p>
    </section>
  );
}

type SideTab = 'artifacts' | 'activity' | 'worktrees';

const SIDE_TABS: SideTab[] = ['artifacts', 'activity', 'worktrees'];

/** Remembers the tab of the side panel, for every session and the next start. */
const SIDE_TAB = 'sessionhub.overviewSideTab';

function readSideTab(): SideTab {
  const stored = localStorage.getItem(SIDE_TAB);
  return SIDE_TABS.find((tab) => tab === stored) ?? 'artifacts';
}

/**
 * The full-height panel beside the summary: the artifacts, the activity or the
 * worktrees of the session, one at a time, in a list that scrolls on its own.
 */
function SidePanel({
  session,
  onOpenFile,
  artifacts,
  activity,
  onOpenThreads,
  artifactFocus,
  onArtifactFocused,
  asked,
  openedRequest,
  onOpenedRequest,
}: {
  session: Session;
  onOpenFile: OverviewProps['onOpenFile'];
  artifacts: Artifact[];
  activity: ActivityEntry[];
  onOpenThreads: (prUrl: string) => void;
  artifactFocus: ArtifactFocus | null;
  onArtifactFocused: () => void;
  asked: ArtifactRequest | null;
  openedRequest: number | null;
  onOpenedRequest: ((requestId: number) => void) | undefined;
}) {
  const sessionId = session.id;
  const { data: worktrees, error: worktreesError } = useWorktrees(sessionId);
  const [tab, setTab] = useState<SideTab>(readSideTab);
  // An artifact that a phase links to shows its tab, without a change of the stored choice.
  const [handled, setHandled] = useState<number | null>(null);
  if (artifactFocus && artifactFocus.nonce !== handled) {
    setHandled(artifactFocus.nonce);
    setTab('artifacts');
  }
  // So does a request of the agent, once. To hide a panel that the owner works in would take
  // the focus from it.
  const panel = useRef<HTMLElement>(null);
  const askedId = asked?.id;
  useLayoutEffect(() => {
    if (askedId === undefined || askedId === openedRequest) return;
    if (!panel.current?.contains(document.activeElement) && !dialogOpen()) setTab('artifacts');
    onOpenedRequest?.(askedId);
  }, [askedId, openedRequest, onOpenedRequest]);
  const choose = (next: SideTab) => {
    setTab(next);
    localStorage.setItem(SIDE_TAB, next);
  };
  const tabs: Array<{ id: SideTab; label: string; count: number }> = [
    { id: 'artifacts', label: 'Artifacts', count: artifacts.length },
    { id: 'activity', label: 'Activity', count: activity.length },
    { id: 'worktrees', label: 'Worktrees', count: worktrees?.length ?? 0 },
  ];
  return (
    <aside ref={panel} className={styles.side} data-part-column>
      <div
        className={styles.sideTabs}
        role="tablist"
        data-part
        aria-label="Artifacts, activity and worktrees"
      >
        {tabs.map((item) => (
          <button
            key={item.id}
            id={`overview-${item.id}-tab`}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            aria-controls="overview-side-panel"
            tabIndex={tab === item.id ? 0 : -1}
            onClick={() => choose(item.id)}
            onKeyDown={(event) => {
              if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
              const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
              const next = step && tabs[tabs.indexOf(item) + step];
              if (!next) return;
              event.preventDefault();
              choose(next.id);
              document.getElementById(`overview-${next.id}-tab`)?.focus();
            }}
          >
            {item.label}
            {item.count > 0 && (
              <>
                {' '}
                <span className={styles.count}>{item.count}</span>
              </>
            )}
            {item.id === 'artifacts' && asked && tab !== 'artifacts' && <AskedDot />}
          </button>
        ))}
      </div>
      <div
        id="overview-side-panel"
        className={styles.sideBody}
        tabIndex={-1}
        role="tabpanel"
        data-part
        aria-labelledby={`overview-${tab}-tab`}
      >
        {tab === 'artifacts' ? (
          <Artifacts
            session={session}
            onOpenFile={onOpenFile}
            artifacts={artifacts}
            onOpenThreads={onOpenThreads}
            focus={artifactFocus}
            onFocused={onArtifactFocused}
            asked={asked}
          />
        ) : tab === 'worktrees' ? (
          worktreesError ? (
            <p className={styles.empty}>{worktreesError.message}</p>
          ) : (
            <Worktrees sessionId={sessionId} worktrees={worktrees ?? []} />
          )
        ) : (
          <Activity sessionId={sessionId} activity={activity} />
        )}
      </div>
    </aside>
  );
}

/**
 * The summary column and the side panel. Shift and an arrow move between them: right from the
 * summary to the open tab of the side panel, down from the tabs into the list, and back.
 */
function Columns({ main, side }: { main: ReactNode; side: ReactNode }) {
  const grid = useRef<HTMLDivElement>(null);
  useParts(grid);
  return (
    <div ref={grid} className={styles.grid}>
      {main}
      {side}
    </div>
  );
}

/** What the session did, what comes next, and what it produced. */
export function Overview({
  sessionId,
  onShowSession,
  onOpenThreads,
  onOpenGitItem,
  onOpenFile,
  openedRequest = null,
  onOpenedRequest,
}: OverviewProps) {
  const { data: overview, error } = useOverview(sessionId);
  const { data: git } = useGit(sessionId);
  const now = useNow();
  const [artifactFocus, setArtifactFocus] = useState<ArtifactFocus | null>(null);
  const showArtifact = useCallback((id: number) => setArtifactFocus({ id, nonce: Date.now() }), []);
  const artifactFocused = useCallback(() => setArtifactFocus(null), []);
  const phasesRef = useRef<HTMLElement>(null);
  if (error) return <p className={styles.empty}>{error.message}</p>;
  if (!overview) return null;
  const { session, status, lastMessage, children, artifacts, activity } = overview;
  const links = phaseLinkContext(artifacts, git?.items ?? [], {
    onOpenGitItem,
    onOpenFile,
    onShowArtifact: showArtifact,
  });

  return (
    <Columns
      main={
        /* A click in a column focuses it, so the keys that scroll start there. */
        <div
          className={styles.sessionMain}
          tabIndex={-1}
          data-main-scroller
          data-part-column
          data-part
          data-part-self
        >
          {session.projectId && (
            <SessionPendingChanges projectId={session.projectId} sessionId={session.id} />
          )}
          {/* A new prompt gets a fresh Attention, without the error of the last answer. */}
          <Attention
            canAnswer={overview.canAnswerPermission ?? session.agent !== 'codex'}
            key={session.state === 'needs_you' ? (session.attention ?? '') : ''}
            session={session}
          />
          <Waiting session={session} now={now} />
          <DoneCard session={session} links={links} />
          <section aria-label="Summary">
            <h2 className={styles.heading}>
              Summary{' '}
              {status && <span className={styles.muted}>· {reportedAt(status.at, now)}</span>}
            </h2>
            {status ? (
              <ClampedMarkdown
                key={status.summary}
                className={styles.summary}
                text={status.summary}
                reserve={phasesRef}
              />
            ) : lastMessage ? (
              <>
                <ClampedMarkdown
                  key={lastMessage}
                  className={styles.summary}
                  text={lastMessage}
                  reserve={phasesRef}
                />
                <p className={styles.muted}>
                  The last message of the session. It has not reported a summary yet.
                </p>
              </>
            ) : (
              <p className={styles.empty}>The session reports a summary here when a turn ends.</p>
            )}
          </section>
          {status && status.phases.length > 0 && (
            <section ref={phasesRef} aria-label="Phases">
              <h2 className={styles.heading}>Phases</h2>
              <Phases phases={status.phases} links={links} />
            </section>
          )}
          {children.length > 0 && (
            <section aria-label="Sessions">
              <h2 className={styles.heading}>Sessions it started</h2>
              <ul className={styles.children}>
                {children.map((child) => (
                  <li key={child.id}>
                    <button type="button" onClick={() => onShowSession(child.id)}>
                      <StateDot state={child.state} done={isDone(child)} />
                      <span>{child.title}</span>
                      <span className={styles.muted}>
                        {isDone(child) ? 'Done' : stateLabel[child.state]}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {status?.diagram && (
            <section aria-label="Diagram">
              <h2 className={styles.heading}>Diagram</h2>
              <Diagram source={status.diagram} />
            </section>
          )}
        </div>
      }
      side={
        <SidePanel
          session={session}
          onOpenFile={onOpenFile}
          artifacts={artifacts}
          activity={activity}
          onOpenThreads={onOpenThreads}
          artifactFocus={artifactFocus}
          onArtifactFocused={artifactFocused}
          asked={overview.artifactRequest ?? null}
          openedRequest={openedRequest}
          onOpenedRequest={onOpenedRequest}
        />
      }
    />
  );
}
