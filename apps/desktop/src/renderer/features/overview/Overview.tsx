import { useEffect, useRef } from 'react';
import { request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { Button } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import type { Session, Overview as OverviewData } from '@sessionhub/protocol';
import { AgentRequest, useAgentRequests } from './AgentRequest.tsx';
import type { OpenGit } from '../git/target.ts';
import { useGit, useOverview } from '../../api/queries.ts';
import { isDone, stateLabel } from '../../components/sessionState.ts';
import { LoadingDots } from '../../components/LoadingDots.tsx';
import { StateDot } from '../../components/StateDot.tsx';
import { ago } from '../../components/format.ts';
import { useNow } from '../../components/useNow.ts';
import { Briefing } from './Briefing.tsx';
import { Diagram } from './Diagram.tsx';
import { ClampedMarkdown } from './ClampedMarkdown.tsx';
import { SessionPendingChanges } from '../projects/PendingChanges.tsx';
import { DoneCard, type OpenProject } from './DoneCard.tsx';
import { phaseLinkContext, Phases } from './Phases.tsx';
import styles from './Overview.module.css';

interface OverviewProps {
  sessionId: string;
  requests?: ReturnType<typeof useAgentRequests>;
  onResult?: ((loaded: boolean) => void) | undefined;
  questionGroupId?: string | undefined;
  onShowSession: (sessionId: string) => void;
  onAnswerInTerminal?: () => void;
  onShowArtifact?: (id: number) => void;
  canShowArtifact?: (id: number) => boolean;
  onOpenGit?: OpenGit;
  /** Opens a file in the Changes tab at a line. */
  onOpenFile?: (path: string, line?: number) => void;
  onOpenProject?: OpenProject | undefined;
}

function reportedAt(at: number, now: number): string {
  const age = ago(at, now);
  return age === 'now' ? 'reported just now' : `reported ${age} ago`;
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

function Delivery({
  sessionId,
  message,
}: {
  sessionId: string;
  message: NonNullable<OverviewData['pendingDelivery']>;
}) {
  const retry = useAction();
  const status = {
    sending: 'Sending to Gemini',
    waiting: 'Waiting for the original Gemini conversation',
    checking: 'Waiting for an updated delivery check',
    uncertain: 'Gemini delivery unconfirmed',
  };
  return (
    <section className={styles.waiting} aria-label="Gemini messages">
      <p>
        {status[message.state]} · {message.purpose}{' '}
        {message.count > 1 && `(${message.count} pending)`}
      </p>
      {message.state === 'uncertain' && (
        <>
          <p>Sessionhub will check the transcript before sending again.</p>
          <Button
            disabled={retry.busy}
            onClick={() =>
              void retry.run(() => request('sessions.retryDelivery', { sessionId, id: message.id }))
            }
          >
            Recheck and retry
          </Button>
          <ErrorText error={retry.error} />
        </>
      )}
    </section>
  );
}

/** What the session did, what comes next, and what it produced. */
export function Overview({
  sessionId,
  requests,
  onResult,
  questionGroupId,
  onShowSession,
  onAnswerInTerminal,
  onShowArtifact,
  canShowArtifact,
  onOpenGit,
  onOpenFile,
  onOpenProject,
}: OverviewProps) {
  const { data: overview, error, isFetching, isPending, isSuccess } = useOverview(sessionId);
  const prompt = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!onResult || isFetching || isPending) return;
    if (isSuccess && prompt.current) {
      const card = questionGroupId
        ? Array.from(prompt.current.querySelectorAll<HTMLElement>('[data-question-group]')).find(
            (element) => element.dataset.questionGroup === questionGroupId,
          )
        : undefined;
      if (card) card.scrollIntoView?.({ block: 'start' });
      else prompt.current.scrollIntoView?.({ block: 'nearest' });
    }
    onResult(isSuccess);
  }, [onResult, questionGroupId, isFetching, isPending, isSuccess]);
  const { data: git } = useGit(sessionId);
  const ownRequests = useAgentRequests(requests ? undefined : overview, git?.items);
  const now = useNow();
  const phasesRef = useRef<HTMLElement>(null);
  if (error) return <p className={styles.empty}>{error.message}</p>;
  if (!overview) return null;
  const { session, status, lastMessage, children, artifacts } = overview;
  // The start prompt of a review session asks for the overview, so a busy one is writing it.
  const loading =
    !status && session.review && (session.state === 'starting' || session.state === 'working');
  const links = phaseLinkContext(artifacts, git?.items ?? [], {
    sessionId: session.id,
    cwd: session.cwd,
    asked: overview.artifactRequest,
    onOpenGitItem: onOpenGit && ((url) => onOpenGit({ url })),
    onOpenFile,
    onShowArtifact,
    canShowArtifact,
  });

  return (
    <div
      className={styles.sessionMain}
      data-tour="session-overview"
      tabIndex={-1}
      data-main-scroller
      data-part-column
      data-part
      data-part-self
    >
      {session.projectId && (
        <SessionPendingChanges projectId={session.projectId} sessionId={session.id} />
      )}
      <AgentRequest
        ref={prompt}
        overview={overview}
        requests={requests ?? ownRequests}
        gitItems={git?.items}
        onOpenGit={onOpenGit}
        onOpenFile={onOpenFile}
        onAnswerInTerminal={onAnswerInTerminal}
      />
      {overview.pendingDelivery && (
        <Delivery
          key={overview.pendingDelivery.id}
          sessionId={sessionId}
          message={overview.pendingDelivery}
        />
      )}
      <Waiting session={session} now={now} />
      <DoneCard session={session} links={links} onOpenProject={onOpenProject} />
      <section aria-label="Summary">
        <h2 className={styles.heading}>
          Summary {status && <span className={styles.muted}>· {reportedAt(status.at, now)}</span>}
        </h2>
        {status ? (
          <ClampedMarkdown
            key={status.summary}
            className={styles.summary}
            text={status.summary}
            reserve={phasesRef}
          />
        ) : loading ? (
          <div role="status">
            <p className={styles.summary}>
              The agent is reading the pull request
              <LoadingDots />
            </p>
            <p className={styles.muted}>
              The overview appears here when it is ready. You can read the changes in the meantime.
            </p>
          </div>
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
      {status?.briefing && (
        <Briefing
          briefing={status.briefing}
          onOpenLines={
            onOpenFile && ((lines) => onOpenFile(lines.path, lines.fromLine ?? lines.line))
          }
        />
      )}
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
  );
}
