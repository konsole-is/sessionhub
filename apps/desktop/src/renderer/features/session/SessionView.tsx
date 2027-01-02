import { useCallback, useContext, useId, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import type { Session } from '@sessionhub/protocol';
import { IconButton } from '../../components/Button.tsx';
import { Icon } from '../../components/Icon.tsx';
import { AskedDot } from '../../components/AskedDot.tsx';
import { SharedFileContext } from '../overview/FilePage.tsx';
import { Activity } from '../overview/Activity.tsx';
import { usePanelHistory } from '../../navigation.ts';
import { PhaseChoices, phaseLinkContext, usePhaseKeys } from '../overview/Phases.tsx';
import { SessionPhases } from '../projects/SessionPhases.tsx';
import type { NavigationSide } from '../terminal/SideColumn.tsx';
import { NavigationContext, SessionPanelBody } from './NavigationLayout.tsx';
import { PanelWidths, usePanelWidths } from './panelWidth.ts';
import { requestsFor } from '../overview/AgentRequest.tsx';
import { keys, useGit, useOverview, useReview, useSessions } from '../../api/queries.ts';
import { ChangesView } from '../changes/ChangesView.tsx';
import { GitView } from '../git/GitView.tsx';
import type { GitTarget, OpenGit } from '../git/target.ts';
import { agentLabel } from '../../components/format.ts';
import { signalingItems, waitingCount } from '../git/git.ts';
import type { ThreadFocus } from '../changes/focus.ts';
import { reviewFile, waitingIn } from '../reviews/review.ts';
import { Count, ReviewsView, type ReviewsPage } from '../reviews/ReviewsView.tsx';
import { setWriting } from '../reviews/writing.ts';
import { ReviewView } from '../reviews/ReviewView.tsx';
import type { Placement } from '../terminal/placement.ts';
import type { SideChoice } from '../terminal/side.ts';
import { TerminalView, type SideActions } from '../terminal/TerminalView.tsx';
import { SessionHeader, type SessionActions, type ShellControl } from './SessionHeader.tsx';
import { focusFirstInOrder, focusMainScroller, useFocusZone } from '../../keys/FocusZones.tsx';
import { focusHeader } from '../../keys/useParts.ts';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import type { ShortcutId } from '../../keys/shortcuts-map.ts';
import styles from './Session.module.css';

export type Tab = 'terminal' | 'overview' | 'changes' | 'git' | 'review' | 'reviews';

/** An entry of the Reviews tab to open. `onOpened` runs once it shows. */
export interface ReviewTarget {
  entry: ReviewsPage;
  onOpened: () => void;
}

export const tabs: Array<{ id: Tab; label: string; shortcut: ShortcutId }> = [
  { id: 'terminal', label: 'Terminal', shortcut: 'tab1' },
  { id: 'overview', label: 'Overview', shortcut: 'tab2' },
  { id: 'changes', label: 'Changes', shortcut: 'tab3' },
  { id: 'git', label: 'Git', shortcut: 'tab4' },
];

/** The tabs of a review session: the files of its pull request in Changes, and Reviews for Git. */
export const reviewTabs: Array<{ id: Tab; label: string; shortcut: ShortcutId }> = [
  { id: 'terminal', label: 'Terminal', shortcut: 'tab1' },
  { id: 'overview', label: 'Overview', shortcut: 'tab2' },
  { id: 'review', label: 'Changes', shortcut: 'tab3' },
  { id: 'reviews', label: 'Reviews', shortcut: 'tab4' },
];

/**
 * The tab that a session shows for `tab`. The shortcuts and the links of the app ask for
 * Changes or Git, which a review session shows as `review` and `reviews`, and the reverse for
 * another session.
 */
export const shownTabOf = (tab: Tab, review: boolean): Tab => {
  if (review) return tab === 'changes' ? 'review' : tab === 'git' ? 'reviews' : tab;
  return tab === 'review' ? 'changes' : tab === 'reviews' ? 'git' : tab;
};

interface SessionViewProps {
  session: Session;
  /** False while another page covers the session. */
  visible?: boolean;
  autoFocusAgent?: boolean;
  childCount: number;
  /** The number of live sessions below this one, at every level. */
  runningBelow: number;
  tab: Tab;
  onTab: (tab: Tab) => void;
  focus: ThreadFocus | null;
  onFocusHandled: () => void;
  /** An entry for the Git tab to open. */
  gitTarget?: GitTarget | null;
  /** An entry for the Reviews tab to open. */
  reviewTarget?: ReviewTarget | null;
  reviewPanel?: 'files' | 'review' | undefined;
  onOverviewResult?: ((loaded: boolean) => void) | undefined;
  questionGroupId?: string | undefined;
  onShowSession: (sessionId: string) => void;
  onOpenProject?: (projectId: string) => void;
  /** Opens the Changes tab at the review threads of `prUrl`, or at one of them. */
  onOpenThreads: (prUrl: string, hostThreadId?: string) => void;
  /** Opens Git, optionally at an item or a specific entry. */
  onOpenGit?: OpenGit;
  /** Opens a file in the Changes tab, at a line when it has one. */
  onOpenFile?: (path: string, line?: number) => void;
  connectionEpoch: number;
  shell: ShellControl;
  actions?: Ref<SessionActions>;
  onOpenSettings: () => void;
  /** Where the shells of the session show, kept while the view closes. */
  shellPlacement: Placement;
  onShellPlacement: (placement: Placement) => void;
  /** The side of the column right of the agent terminal that the owner chose, kept while the view closes. */
  side: SideChoice | null;
  onSide: (choice: SideChoice) => void;
  sideActions?: Ref<SideActions>;
  minimized?: boolean;
  onMinimized?: (minimized: boolean) => void;
  /** Whether the prompt bar of the session is open, and how to open or close it. */
  promptsOpen?: boolean;
  onPrompts?: (open: boolean, refocus: boolean) => void;
  /** Opens the Prompts section of Settings. */
  onOpenPromptSettings?: () => void;
}

function createPortalHost() {
  const host = document.createElement('div');
  host.className = styles.portalHost!;
  return host;
}

/** One session: its header, and its terminal, overview and changes as tabs. */
export function SessionView({
  session,
  visible = true,
  autoFocusAgent = true,
  childCount,
  runningBelow,
  tab: asked,
  onTab,
  focus,
  onFocusHandled,
  gitTarget = null,
  reviewTarget = null,
  reviewPanel,
  onOverviewResult,
  questionGroupId,
  onShowSession,
  onOpenProject,
  onOpenThreads,
  onOpenGit,
  onOpenFile,
  connectionEpoch,
  shell,
  actions,
  onOpenSettings,
  shellPlacement,
  onShellPlacement,
  side,
  onSide,
  sideActions,
  minimized = false,
  onMinimized,
  promptsOpen,
  onPrompts,
  onOpenPromptSettings,
}: SessionViewProps) {
  const isReview = Boolean(session.review);
  const tab = shownTabOf(asked, isReview);
  const workspace = tab === 'terminal' || tab === 'overview';
  const widths = usePanelWidths();
  const [navigation, setNavigation] = useState<{
    tab: Tab;
    side: NavigationSide | null;
    minimized: boolean;
    reviewPanel: typeof reviewPanel;
  }>({ tab, side: reviewPanel ?? null, minimized: false, reviewPanel });
  if (navigation.tab !== tab || navigation.reviewPanel !== reviewPanel) {
    setNavigation({ tab, side: reviewPanel ?? null, minimized: false, reviewPanel });
  }
  const collapsed = workspace ? minimized : navigation.minimized;
  const prefix = useId();
  const shortcuts = useShortcuts();
  const tabId = (id: Tab) => `${prefix}-tab-${id}`;
  const panelId = (id: Tab) => `${prefix}-panel-${id === 'overview' ? 'terminal' : id}`;
  // Changes loads on its first visit, then stays mounted like the terminal.
  const [changesOpened, setChangesOpened] = useState(tab === 'changes');
  if (tab === 'changes' && !changesOpened) setChangesOpened(true);
  const [reviewOpened, setReviewOpened] = useState(tab === 'review');
  if (tab === 'review' && !reviewOpened) setReviewOpened(true);
  const [reviewsOpened, setReviewsOpened] = useState(tab === 'reviews');
  const [askedReview, setAskedReview] = useState<ReviewsPage | null>(null);
  const [takenTarget, setTakenTarget] = useState<ReviewTarget | null>(null);
  if (reviewTarget && reviewTarget !== takenTarget) {
    setTakenTarget(reviewTarget);
    setAskedReview(reviewTarget.entry);
  }
  if (tab === 'reviews' && !reviewsOpened) setReviewsOpened(true);

  // The tab that Tab reaches in the tab row: the one that has the focus, else the open tab.
  const [rovingTab, setRovingTab] = useState(tab);
  const [shownTab, setShownTab] = useState(tab);
  if (shownTab !== tab) {
    setShownTab(tab);
    setRovingTab(tab);
  }
  const items = useGit(session.id).data?.items ?? [];
  const { data: sessions = [] } = useSessions();
  const waiting = waitingCount(signalingItems(items, session.id, sessions));
  const client = useQueryClient();
  const { data: review, refetch: loadReview } = useReview(session.id, isReview);
  const inReviews = review ? waitingIn(review) : { count: 0, label: '' };
  const { data: overview, isPending: overviewPending } = useOverview(session.id);
  const hiddenRequest =
    minimized &&
    tab === 'terminal' &&
    overview &&
    (overview.artifactRequest ||
      !!overview.session.pendingQuestions?.length ||
      requestsFor(overview.session, items).length > 0);
  const tabRow = useRef<HTMLDivElement>(null);
  // Move one tab row between the active views to keep its state and keyboard focus.
  const [barHost] = useState(createPortalHost);
  const [panelHost] = useState(createPortalHost);
  const panelSlot = useCallback(
    (slot: HTMLElement | null) => {
      if (slot) slot.append(panelHost);
      else panelHost.remove();
    },
    [panelHost],
  );
  const focusedTab = useRef<HTMLElement | null>(null);
  const tabBarSlot = useCallback(
    (slot: HTMLElement | null) => {
      if (!slot) {
        // Git unmounts on leaving, so remember focus before its column disappears.
        const focused = document.activeElement;
        focusedTab.current =
          focused instanceof HTMLElement && barHost.contains(focused) ? focused : null;
        return;
      }
      slot.append(barHost);
      focusedTab.current?.focus();
      focusedTab.current = null;
    },
    [barHost],
  );
  const openPanel = useRef<HTMLDivElement>(null);
  useFocusZone({ kind: 'tabs' }, tabRow);
  useFocusZone({ kind: 'panel' }, openPanel, () => {
    const main = workspace
      ? openPanel.current
      : (openPanel.current?.querySelector<HTMLElement>('[data-session-main]') ?? null);
    return focusHeader(main) || focusFirstInOrder(main, barHost) || focusMainScroller(main);
  });

  const reader = useContext(SharedFileContext);
  const openReviewFile = async (path: string) => {
    const source = document.activeElement;
    const cached = client.getQueryState<typeof review>(keys.review(session.id));
    const latest =
      cached?.fetchStatus === 'idle' && cached.data
        ? cached.data
        : (await loadReview({ cancelRefetch: false })).data;
    if (!source?.isConnected || source !== document.activeElement) return;
    if (latest && reviewFile(latest, path)) onOpenFile?.(path);
    else reader?.open({ path, line: null });
  };
  const phases = overview?.status?.phases;
  const choices = useState<Map<string, boolean>>(new Map());
  const phaseKeys = usePhaseKeys(phases ?? []);
  usePanelHistory(
    workspace
      ? null
      : { side: navigation.side, minimized: navigation.minimized, phases: choices[0] },
    (saved) => {
      setNavigation({ ...navigation, side: saved.side, minimized: saved.minimized });
      choices[1](saved.phases);
    },
  );
  const hasPhases = !!phases?.length || (!!session.projectId && !overviewPending);
  const controls = {
    tabBarSlot,
    side: navigation.side,
    minimized: navigation.minimized,
    onSide: (side: NavigationSide) => {
      if (navigation.side !== side || navigation.minimized)
        setNavigation({ ...navigation, side, minimized: false });
    },
    actions: sideActions,
    panelSlot,
    hasPhases,
  };
  const activeSide = visible && !collapsed && !workspace ? navigation.side : null;
  const panels = (
    <>
      <SessionPanelBody active={activeSide === 'activity'}>
        <Activity
          sessionId={session.id}
          activity={overview?.activity ?? []}
          paged={!!overview?.activitySummary}
          visible={activeSide === 'activity'}
        />
      </SessionPanelBody>
      {hasPhases && (
        <SessionPanelBody active={activeSide === 'phases'} listScroller>
          <PhaseChoices value={[...choices, phaseKeys]}>
            <SessionPhases
              session={session}
              onOpenProject={onOpenProject}
              phases={phases ?? []}
              links={phaseLinkContext(overview?.artifacts ?? [], items, {
                sessionId: session.id,
                cwd: session.cwd,
                asked: overview?.artifactRequest,
                onOpenFile: isReview && reader ? (path) => void openReviewFile(path) : onOpenFile,
                onOpenGitItem: !isReview && onOpenGit ? (url) => onOpenGit({ url }) : undefined,
              })}
            />
          </PhaseChoices>
        </SessionPanelBody>
      )}
    </>
  );
  const panel = (id: Tab) => ({
    id: panelId(id),
    role: 'tabpanel',
    'aria-labelledby': tabId(id),
    'data-section': id === 'terminal' ? 'terminals' : id === 'review' ? 'changes' : id,
    className: styles.panel,
    hidden: tab !== id,
  });

  return (
    <main data-section="session" className={styles.view}>
      <SessionHeader
        session={session}
        childCount={childCount}
        runningBelow={runningBelow}
        shell={shell}
        actions={actions}
        onOpenSettings={onOpenSettings}
      />
      {createPortal(
        <div className={styles.tabBar}>
          <div
            ref={tabRow}
            className={styles.tabs}
            aria-label="Session views"
            role="tablist"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setRovingTab(tab);
            }}
          >
            {(isReview ? reviewTabs : tabs).map((item) => (
              <button
                key={item.id}
                id={tabId(item.id)}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                aria-controls={panelId(item.id)}
                tabIndex={rovingTab === item.id ? 0 : -1}
                title={shortcuts.label(item.shortcut) || undefined}
                onClick={() => onTab(item.id)}
                onFocus={() => setRovingTab(item.id)}
              >
                {item.label}
                {item.id === 'reviews' && <Count {...inReviews} />}
                {item.id === 'git' && waiting > 0 && (
                  <span
                    className={styles.waitDot}
                    role="img"
                    aria-label={`${waiting} ${waiting === 1 ? 'thing waits' : 'things wait'} for you`}
                  />
                )}
              </button>
            ))}
          </div>
          <IconButton
            label={collapsed ? 'Show session panel' : 'Minimize session panel'}
            aria-expanded={!collapsed}
            onClick={() =>
              workspace
                ? onMinimized?.(!minimized)
                : setNavigation({ ...navigation, minimized: !collapsed })
            }
          >
            <Icon name={collapsed ? 'panel' : 'panelOpen'} />
            {hiddenRequest && <AskedDot />}
          </IconButton>
        </div>,
        barHost,
      )}
      <PanelWidths value={widths}>
        <div className={styles.content}>
          {/* The terminal stays mounted, so switching tabs keeps its screen and scroll position. */}
          <div
            {...panel(tab === 'overview' ? 'overview' : 'terminal')}
            data-section="terminals"
            ref={tab === 'overview' ? openPanel : undefined}
          >
            <TerminalView
              onShowSession={onShowSession}
              {...(onOpenProject ? { onOpenProject } : {})}
              session={session}
              autoFocusAgent={autoFocusAgent}
              connectionEpoch={connectionEpoch}
              placement={shellPlacement}
              onPlacement={onShellPlacement}
              side={side}
              onSide={onSide}
              {...(workspace && sideActions ? { sideActions } : {})}
              visible={workspace}
              {...(workspace ? { tabBarSlot } : {})}
              minimized={minimized}
              onMinimized={onMinimized}
              {...(tab === 'overview'
                ? {
                    overviewPanel: {
                      onShowSession,
                      onShowTerminal: () => onTab('terminal'),
                      onResult: onOverviewResult,
                      questionGroupId,
                    },
                  }
                : {})}
              onOpenThreads={onOpenThreads}
              {...(promptsOpen !== undefined ? { promptsOpen } : {})}
              {...(onPrompts ? { onPrompts } : {})}
              {...(onOpenPromptSettings ? { onOpenPromptSettings } : {})}
              {...(onOpenGit ? { onOpenGit } : {})}
              {...(onOpenFile ? { onOpenFile } : {})}
            />
          </div>
          {isReview ? (
            // The review stays mounted, as Changes does, so drafts in progress survive.
            <>
              <div {...panel('review')} ref={tab === 'review' ? openPanel : undefined}>
                <NavigationContext value={tab === 'review' ? controls : null}>
                  {reviewOpened && (
                    <ReviewView
                      sessionId={session.id}
                      agent={agentLabel(session.agent)}
                      onOpenReviews={(entry) => {
                        setAskedReview(entry);
                        onTab('reviews');
                      }}
                      visible={tab === 'review'}
                      focus={focus}
                      onFocusHandled={onFocusHandled}
                    />
                  )}
                </NavigationContext>
              </div>
              <div {...panel('reviews')} ref={tab === 'reviews' ? openPanel : undefined}>
                <NavigationContext value={tab === 'reviews' ? controls : null}>
                  {reviewsOpened && (
                    <ReviewsView
                      sessionId={session.id}
                      agent={agentLabel(session.agent)}
                      visible={visible && tab === 'reviews'}
                      asked={askedReview}
                      onAskedShown={reviewTarget?.onOpened}
                      onOpenFile={(path, line) => onOpenFile?.(path, line)}
                      onWrite={() => {
                        setWriting(session.id, true);
                        setNavigation({
                          tab: 'review',
                          side: 'review',
                          minimized: false,
                          reviewPanel,
                        });
                        onTab('review');
                      }}
                    />
                  )}
                </NavigationContext>
              </div>
            </>
          ) : (
            <>
              {/* Changes stays mounted too, so comment drafts, the selected file and the scroll position survive. */}
              <div {...panel('changes')} ref={tab === 'changes' ? openPanel : undefined}>
                <NavigationContext value={tab === 'changes' ? controls : null}>
                  {changesOpened && (
                    <ChangesView
                      sessionId={session.id}
                      focus={focus}
                      onFocusHandled={onFocusHandled}
                      visible={tab === 'changes'}
                    />
                  )}
                </NavigationContext>
              </div>
              <div {...panel('git')} ref={tab === 'git' ? openPanel : undefined}>
                <NavigationContext value={tab === 'git' ? controls : null}>
                  {tab === 'git' && (
                    <GitView
                      sessionId={session.id}
                      onOpenInChanges={onOpenThreads}
                      onShowSession={onShowSession}
                      target={gitTarget}
                    />
                  )}
                </NavigationContext>
              </div>
            </>
          )}
        </div>
      </PanelWidths>
      {createPortal(panels, panelHost)}
    </main>
  );
}
