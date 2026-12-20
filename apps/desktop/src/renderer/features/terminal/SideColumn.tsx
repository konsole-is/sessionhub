import { useRef, type CSSProperties, type ReactNode } from 'react';
import type { Artifact, HostItem, Overview, Session } from '@sessionhub/protocol';
import { AskedDot } from '../../components/AskedDot.tsx';
import { focusFirstInOrder, useFocusZone } from '../../keys/FocusZones.tsx';
import { Activity, type MessageJump } from '../overview/Activity.tsx';
import { useWorktrees } from '../../api/queries.ts';
import { Worktrees } from '../overview/Worktrees.tsx';
import { useArtifactOpener, Artifacts, type ArtifactFocus } from '../overview/Artifacts.tsx';
import type { PhaseLinkContext } from '../overview/Phases.tsx';
import { SessionPhases } from '../projects/ProjectPhases.tsx';
import type { Side } from './side.ts';
import { repositoryRequestCount } from './repositoryItems.ts';
import { Repositories } from './Repositories.tsx';
import styles from './Terminal.module.css';

const labels: Record<Side, string> = {
  phases: 'Phases',
  repositories: 'Repositories',
  artifacts: 'Artifacts',
  activity: 'Activity',
  worktrees: 'Worktrees',
  shells: 'Shells',
};

/**
 * The column to the right of the agent terminal, with a tab for each side that it offers. The
 * children are the shells. They stay mounted while another side shows, and hide themselves.
 */
export function SideColumn({
  session,
  overview,
  gitItems = [],
  gitArtifacts = [],
  onShowSession,
  links,
  sides,
  side,
  shellCount,
  onSide,
  onOpenThreads,
  visible,
  minimized = false,
  artifactFocus,
  onArtifactFocused,
  jump,
  style,
  children,
}: {
  session: Session;
  gitItems?: HostItem[];
  gitArtifacts?: Artifact[];
  onShowSession?: ((id: string) => void) | undefined;
  /** Undefined while it loads. */
  overview: Pick<Overview, 'status' | 'artifacts' | 'artifactRequest' | 'activity'> | undefined;
  links: PhaseLinkContext;
  sides: readonly Side[];
  side: Side;
  shellCount: number;
  onSide: (side: Side, revealRequest?: boolean) => void;
  /** Opens the Changes tab at the review threads of a pull request. */
  onOpenThreads: (prUrl: string) => void;
  /** False while another tab of the session hides the column. */
  visible: boolean;
  minimized?: boolean;
  artifactFocus?: ArtifactFocus | null;
  onArtifactFocused?: () => void;
  /** Without it, the messages of the owner are plain text. */
  jump?: MessageJump;
  style?: CSSProperties;
  children?: ReactNode;
}) {
  const { data: worktrees, error } = useWorktrees(session.id, visible);
  const bar = useRef<HTMLElement>(null);
  useFocusZone(minimized ? null : { kind: 'sideTabs' }, bar);
  const body = useRef<HTMLElement>(null);
  // A side can have no control, such as phases without steps or links. Then the side itself
  // takes the focus.
  useFocusZone(
    minimized || side === 'shells' ? null : { kind: 'sideBody' },
    body,
    () => focusFirstInOrder(body.current) || body.current?.focus(),
  );
  const openArtifact = useArtifactOpener(
    visible && side === 'repositories',
    session,
    links.onOpenFile,
  );
  const artifacts = overview?.artifacts ?? [];
  const asked = overview?.artifactRequest ?? null;
  function requested(rows: Artifact[]) {
    if (!asked) return null;
    const ids = new Set(rows.map((a) => a.id));
    const artifactIds = asked.artifactIds.filter((id) => ids.has(id));
    return artifactIds.length ? { ...asked, artifactIds } : null;
  }
  function switchRequestTab(next: Side) {
    onSide(next, true);
    bar.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[sides.indexOf(next)]?.focus();
  }
  const gitRequest = requested(gitArtifacts);
  const artifactRequest = requested(artifacts);
  const counts: Partial<Record<Side, number>> = {
    artifacts: artifacts.length,
    shells: shellCount,
    ...(worktrees?.length ? { worktrees: worktrees.length } : {}),
  };

  return (
    <div
      data-session-side
      data-part-column
      hidden={minimized}
      className={styles.side}
      style={style}
    >
      <header ref={bar} className={styles.bar}>
        <div
          className={`${styles.shellTabs} ${styles.sideTabs}`}
          data-part
          role="tablist"
          aria-label="Side column"
        >
          {sides.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={side === item}
              tabIndex={side === item ? 0 : -1}
              onKeyDown={(event) => {
                if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
                const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
                const next = step && sides[sides.indexOf(item) + step];
                if (!next) return;
                event.preventDefault();
                onSide(next);
                const sibling =
                  step === 1
                    ? event.currentTarget.nextElementSibling
                    : event.currentTarget.previousElementSibling;
                if (sibling instanceof HTMLElement) sibling.focus();
              }}
              onClick={() => onSide(item)}
            >
              {labels[item]}
              {counts[item] !== undefined && (
                <>
                  {' '}
                  <span className={styles.count}>{counts[item]}</span>
                </>
              )}
              {side !== item &&
                ((item === 'artifacts' && artifactRequest) ||
                  (item === 'repositories' && gitRequest)) && <AskedDot />}
            </button>
          ))}
        </div>
      </header>
      {side !== 'shells' && (
        <section
          data-part
          key={side}
          ref={body}
          className={styles.sideBody}
          aria-label={labels[side]}
          tabIndex={-1}
          // The side that the owner works in stays, also when a side that goes first by
          // default appears.
          onFocus={() => onSide(side)}
        >
          {side === 'phases' ? (
            <SessionPhases
              session={session}
              phases={overview?.status?.phases ?? []}
              links={links}
            />
          ) : side === 'repositories' ? (
            <Repositories
              items={gitItems}
              openArtifact={openArtifact}
              artifacts={gitArtifacts}
              asked={gitRequest}
              focus={artifactFocus ?? null}
              onFocused={onArtifactFocused}
              visible={visible}
              onOpenThreads={onOpenThreads}
              other={
                gitRequest && artifactRequest
                  ? {
                      label: 'Artifacts',
                      count: artifactRequest.artifactIds.length,
                      open: () => switchRequestTab('artifacts'),
                    }
                  : undefined
              }
              sessionId={session.id}
              open={links.onOpenGitItem}
              showSession={onShowSession}
            />
          ) : side === 'artifacts' ? (
            <Artifacts
              focus={artifactFocus ?? null}
              {...(onArtifactFocused ? { onFocused: onArtifactFocused } : {})}
              session={session}
              onOpenFile={links.onOpenFile}
              artifacts={artifacts}
              onOpenThreads={onOpenThreads}
              asked={artifactRequest}
              other={
                gitRequest && artifactRequest
                  ? {
                      label: 'Repositories',
                      count: repositoryRequestCount(gitArtifacts, gitRequest.artifactIds),
                      open: () => switchRequestTab('repositories'),
                    }
                  : undefined
              }
              visible={visible}
            />
          ) : side === 'worktrees' ? (
            error ? (
              <p>{error.message}</p>
            ) : (
              <Worktrees sessionId={session.id} worktrees={worktrees ?? []} />
            )
          ) : (
            <Activity sessionId={session.id} activity={overview?.activity ?? []} jump={jump} />
          )}
        </section>
      )}
      {children}
    </div>
  );
}
