import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Project, ProjectAlertItem, Session } from '@sessionhub/protocol';
import type { NoticeSource } from '../shared/bridge.ts';
import { bridge, request } from './api/bridge.ts';
import { useConfig, useProjectsQuery, useSessions } from './api/queries.ts';
import { useKeyedAction } from './api/useAction.ts';
import { useConnection } from './api/useConnection.ts';
import { Kbd } from './components/Kbd.tsx';
import { isLive, liveBelow } from './components/sessionState.ts';
import type { ThreadFocus } from './features/changes/focus.ts';
import { TitleBar } from './features/frame/TitleBar.tsx';
import { Launcher } from './features/launcher/Launcher.tsx';
import { StartReview } from './features/reviews/StartReview.tsx';
import {
  isStartKey,
  sameReview,
  useStarts,
  type StartRequest,
} from './features/launcher/starts.ts';
import { DeleteProjectDialog, RenameProjectDialog } from './features/projects/ProjectDialogs.tsx';
import { showsItem, type ProjectPlace, type ProjectTarget } from './features/projects/place.ts';
import { ProjectView } from './features/projects/ProjectView.tsx';
import { RestartDialog } from './features/restart/RestartDialog.tsx';
import { SettingsView, type SectionId } from './features/settings/SettingsView.tsx';
import type { SessionActions } from './features/session/SessionHeader.tsx';
import { FileMenuProvider } from './features/files/FileMenu.tsx';
import { FilePage, SharedFileContext } from './features/overview/FilePage.tsx';
import { NavigationContext, useNavigation } from './navigation.ts';
import {
  shownTabOf,
  SessionView,
  type Tab,
  type ReviewTarget,
} from './features/session/SessionView.tsx';
import { StartingView } from './features/session/StartingView.tsx';
import { isTalkKey, releasesTalk } from './features/speech/push-to-talk.ts';
import { SpeechContext, useSpeechController } from './features/speech/useSpeech.tsx';
import type { Placement } from './features/terminal/placement.ts';
import type { SideChoice } from './features/terminal/side.ts';
import type { SideActions } from './features/terminal/TerminalView.tsx';
import { useProjectFolds } from './features/sidebar/folds.ts';
import { groupSessions, navigationOrder, needsYouOrder } from './features/sidebar/grouping.ts';
import { Sidebar } from './features/sidebar/Sidebar.tsx';
import { SidebarResizer, useSidebarWidth } from './features/sidebar/SidebarResizer.tsx';
import { useSessionSwitcher } from './features/switcher/useSessionSwitcher.ts';
import { CloseNotices } from './features/tray/CloseNotice.tsx';
import { itemStep, nextZone, pageZone, shellZone, type Move, type Zone } from './keys/focus-map.ts';
import {
  FocusZonesProvider,
  claimMove,
  focusMainScrollerWhenReady,
  ignoreFocusKey,
  useFocusZone,
  useZoneRegistry,
  type ZoneRegistry,
} from './keys/FocusZones.tsx';
import {
  isFirstLaunch,
  LAST_SESSION,
  readStoredLaunch,
  storeSetup,
} from './features/setup/first-launch.ts';
import { SetupPage, type SetupScreen } from './features/setup/SetupPage.tsx';
import { loadPage } from './load-page.ts';
import { keyParts } from './keys/shortcuts-map.ts';
import { useShortcuts } from './keys/useShortcuts.ts';
import { platform } from './platform.ts';
import { appShortcut, focusKey, isTerminal, isTextField, stepSession } from './shortcuts.ts';
import styles from './App.module.css';
import { playAlertSound } from './features/alerts/sounds.ts';
import { useNotices } from './features/alerts/useNotices.ts';
import type { GitTarget } from './features/git/target.ts';
import { afterDialogs, dialogOrInboxOpen } from './components/Dialog.tsx';
import type { TourPlace } from './features/tour/tour.ts';

const noSessions: Session[] = [];
const noProjects: Project[] = [];
const noPlacement: Placement = [];
const agentZone: Zone = { kind: 'agent' };
const panelZone: Zone = { kind: 'panel' };

// A selection where the key goes, such as one made with the mouse in a tab, keeps Shift and the
// arrows to extend it. A selection left elsewhere does not.
function selectionAt(target: Element): boolean {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.anchorNode) return false;
  return target === document.body || target.contains(selection.anchorNode);
}

function focusPaneHandle(zone: Zone | null) {
  const panes: Zone['kind'][] = [
    'panel',
    'agent',
    'agentBar',
    'shell',
    'shellBar',
    'sideBody',
    'sideTabs',
  ];
  if (!zone || !panes.includes(zone.kind)) return;
  const handle = 'row' in zone && zone.row > 0 ? `row-${zone.row}` : 'side';
  document.querySelector<HTMLElement>(`[data-pane-handle="${handle}"]:not([hidden] *)`)?.focus();
}

/**
 * Closes the open shell of the row that holds the focus, else of the row that last held it, else
 * of the top row. Nothing while another side of the column shows in place of the shells.
 */
function closeShell(zones: ZoneRegistry) {
  const focused = zones.zoneOf(document.activeElement);
  const zone: Zone | null =
    focused?.kind === 'shell' || focused?.kind === 'shellBar'
      ? { kind: 'shell', row: focused.row }
      : shellZone(zones.shellRowCount(), zones.lastShellRow());
  // Through the Close button, so a failure shows in the row.
  if (zone) zones.elementOf(zone)?.querySelector<HTMLButtonElement>('[data-close-shell]')?.click();
}

/**
 * The main window. While `tourPlace` is set, the app shows that place and runs no shortcut: a tour
 * lies over it and owns the keys. `openAt` is what shows first, in place of the session that was
 * open last.
 */
export function App({
  tourPlace,
  openAt = {},
}: {
  tourPlace?: TourPlace;
  openAt?: { session?: string; settings?: SectionId };
}) {
  const connection = useConnection();
  const sessionsRead = useSessions();
  const { data: sessions = noSessions, isFetching: loadingSessions } = sessionsRead;
  const projectsRead = useProjectsQuery();
  const projects = projectsRead.data ?? noProjects;
  const config = useConfig();
  const starts = useStarts();
  // A start leaves when the sessions list holds its session, so the session never shows twice.
  const shownStarts = useMemo(
    () =>
      starts.list.filter(
        (start) => !start.sessionId || !sessions.some((session) => session.id === start.sessionId),
      ),
    [starts.list, sessions],
  );
  const grouped = useMemo(() => {
    const pending = shownStarts.filter((start) => start.error === null && start.review);
    // The daemon can list a session before it answers the request. Its start row stands for it, also
    // when the request failed and the list is from before that.
    return groupSessions(
      sessions.filter(
        ({ startId, review, repository }) =>
          (!startId || !shownStarts.some(({ key }) => key === startId)) &&
          !pending.some((start) => sameReview(start, review, repository?.path)),
      ),
      projects,
    );
  }, [sessions, projects, shownStarts]);
  // A daemon without projects leaves projectId out of each session.
  const projectsSupported =
    projects.length > 0 ||
    sessions.length === 0 ||
    sessions.some((session) => session.projectId !== undefined);
  const { projectFolded } = useProjectFolds();
  // Every row, folded or not, so a fold changes Ctrl+Tab but not the session that shows.
  const rows = useMemo(() => navigationOrder(grouped), [grouped]);
  const order = useMemo(() => navigationOrder(grouped, projectFolded), [grouped, projectFolded]);
  const needsYou = useMemo(() => needsYouOrder(grouped), [grouped]);
  const [selectedId, setSelectedId] = useState<string | null>(
    () => openAt.session ?? localStorage.getItem(LAST_SESSION),
  );
  const [requestedTab, setTab] = useState<Tab | null>(null);
  const [view, setView] = useState<'session' | 'settings' | 'project' | 'setup'>(
    openAt.settings ? 'settings' : 'session',
  );
  // Read before this launch stores a session of its own.
  const [stored] = useState(readStoredLaunch);
  // The screen at which setup goes on, until the user finishes or skips it.
  const [setupAt, setSetupAt] = useState<SetupScreen | null>(null);
  const [launchDecided, setLaunchDecided] = useState(tourPlace !== undefined);
  if (!launchDecided && sessionsRead.isSuccess && projectsRead.isSuccess) {
    setLaunchDecided(true);
    if (isFirstLaunch({ sessions, projects, stored })) {
      setSetupAt('welcome');
      if (view === 'session' && selectedId === null) setView('setup');
    }
  }
  const decidingLaunch =
    !launchDecided &&
    stored.setup === null &&
    selectedId === null &&
    (sessionsRead.isFetching || projectsRead.isFetching);
  // The project that the project view shows.
  const [projectId, setProjectId] = useState<string | null>(null);
  const sessionActions = useRef<SessionActions>(null);
  const [renaming, setRenaming] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState<Project | null>(null);
  const [launcher, setLauncher] = useState<'session' | 'review' | null>(null);
  const [restartOpen, setRestartOpen] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useSidebarWidth();
  // Kept with its session, so a request that a session did not use does not reach another one.
  const [focus, setFocus] = useState<{ sessionId: string; focus: ThreadFocus } | null>(null);
  const clearFocus = useCallback(() => setFocus(null), []);
  // The entry that the Git tab of a session opens, such as that of a clicked notification.
  const [gitTarget, setGitTarget] = useState<({ sessionId: string } & GitTarget) | null>(null);
  const [reviewTarget, setReviewTarget] = useState<(ReviewTarget & { sessionId: string }) | null>(
    null,
  );
  // What the project page opens for a clicked notification or a link in a Done report.
  const [projectTarget, setProjectTarget] = useState<
    (ProjectTarget & { projectId: string; noticeId?: string }) | null
  >(null);
  const notices = useNotices();
  const alertedProjects = useMemo(
    () =>
      new Set(
        notices.flatMap(({ read, source }) =>
          !read && source.kind === 'project' ? [source.projectId] : [],
        ),
      ),
    [notices],
  );
  // The shell placement of each session, so a session that opens again keeps its tabs.
  const [placements, setPlacements] = useState<Record<string, Placement>>({});
  const placeShellsOf = useCallback(
    (sessionId: string) => (placement: Placement) =>
      setPlacements((all) => ({ ...all, [sessionId]: placement })),
    [],
  );
  // What the owner chose to see right of the agent terminal, for each session.
  const [sides, setSides] = useState<Record<string, SideChoice>>({});
  const sideActions = useRef<SideActions>(null);
  const sideOf = useCallback(
    (sessionId: string) => (choice: SideChoice) =>
      setSides((all) => {
        const before = all[sessionId];
        const same =
          before?.side === choice.side &&
          before.request === choice.request &&
          before.prompts === choice.prompts;
        return same ? all : { ...all, [sessionId]: choice };
      }),
    [],
  );
  const [minimized, setMinimized] = useState<Record<string, boolean>>({});
  // The section that Settings opens at.
  const [settingsSection, setSettingsSection] = useState<SectionId>(openAt.settings ?? 'general');
  const shortcuts = useShortcuts();
  const shortcutMap = shortcuts.map;
  const speech = useSpeechController();
  const talk = speech.talk;
  const shell = useKeyedAction();
  const runShell = shell.run;
  const openShell = useCallback(
    (sessionId: string) =>
      void runShell(sessionId, () => {
        setTab((current) => (current === null || current === 'overview' ? current : 'terminal'));
        setMinimized((all) => (all[sessionId] ? { ...all, [sessionId]: false } : all));
        return request('terminals.openShell', { sessionId });
      }),
    [runShell],
  );

  // The session whose prompt bar is open. Another session shows its bar closed.
  const [promptsFor, setPromptsFor] = useState<string | null>(null);
  // Only the visible start waits for the sunglasses. The sidebar can show the real session now.
  const selectedStart = starts.list.find((start) => start.key === selectedId);
  const ready = selectedStart?.sessionId
    ? sessions.find((session) => session.id === selectedStart.sessionId)
    : null;
  const readyId = ready?.id ?? null;
  const selection = readyId ?? selectedId;
  const selected = selectedStart
    ? (ready ?? null)
    : (sessions.find((session) => session.id === selectedId) ??
      sessions.find((session) => session.id === rows[0]) ??
      null);
  // A bar that a switch to another session unmounted stays closed when the session shows again.
  const [shownSession, setShownSession] = useState(selected?.id ?? null);
  // A review can fail or return the current session. Keep unsent comments until the handoff.
  const pageSession = !selectedStart
    ? selected
    : selectedStart.review
      ? sessions.find((session) => session.id === shownSession)
      : null;
  // A failed review start returns to the previous tab. Only a ready review resets it.
  if (ready && selectedStart?.review && requestedTab !== null) setTab(null);
  const defaultTab = (selected ?? pageSession)?.review ? 'overview' : 'terminal';
  const tab = requestedTab ?? defaultTab;
  const finishing =
    ready && isLive(ready) && view === 'session' && (tab === 'terminal' || selectedStart?.review);
  const handedOver = starts.list.find(
    (start) => !shownStarts.includes(start) && (start !== selectedStart || !finishing),
  );
  if (handedOver) {
    starts.remove(handedOver.key);
    if (selectedStart === handedOver) setSelectedId(handedOver.sessionId);
  }
  if ((pageSession?.id ?? null) !== shownSession) {
    setShownSession(pageSession?.id ?? null);
    setPromptsFor(null);
  }
  const childCount = selected
    ? sessions.filter((session) => session.parentId === selected.id && session.state !== 'archived')
        .length
    : 0;
  const runningBelow = selected ? liveBelow(sessions, selected.id) : 0;
  const currentId = selected?.id ?? null;

  const {
    reader,
    closeFile,
    dismissFile,
    navigation,
    remember,
    captureOrigin,
    back,
    leaveSettings,
  } = useNavigation({
    view,
    // Around setup the app can pick a session that the user did not open. A return must not open it.
    sessionId: decidingLaunch || (setupAt !== null && view !== 'session') ? selectedId : currentId,
    projectId: view === 'project' ? projectId : null,
    tab,
    visibleTab: shownTabOf(tab, Boolean(selected?.review)),
  });
  const select = useCallback(
    (sessionId: string) => {
      remember(sessionId);
      if (sessionId !== currentId && !isStartKey(sessionId) && requestedTab === 'terminal')
        setTab(null);
      setView('session');
      setSelectedId(sessionId);
    },
    [remember, currentId, requestedTab],
  );
  const startSession = (start: StartRequest) => {
    setLauncher(null);
    if (!start.review) setTab(null);
    select(starts.begin(start));
  };
  const openProject = (id: string, item?: ProjectAlertItem) => {
    if (view !== 'project' || projectId !== id) remember();
    setProjectId(id);
    setView('project');
    if (item) setProjectTarget({ projectId: id, item });
  };
  useEffect(() => {
    if (selection && !isStartKey(selection)) localStorage.setItem(LAST_SESSION, selection);
  }, [selection]);

  // The main process shows no notification about this session while the window has the focus.
  const shownId = view === 'session' && !selectedStart ? currentId : null;
  useEffect(() => bridge().alerts.setShownSession(shownId), [shownId]);
  const shownProjectId = view === 'project' ? projectId : null;
  useEffect(() => bridge().alerts.setShownProject(shownProjectId), [shownProjectId]);
  // A clicked notification opens its entry once: the owner who leaves the Git tab or the
  // session and comes back sees the tab as they left it.
  if (gitTarget && (tab !== 'git' || shownId !== gitTarget.sessionId)) setGitTarget(null);
  if (projectTarget && shownProjectId !== projectTarget.projectId) setProjectTarget(null);
  const touring = tourPlace !== undefined;
  const [shownPlace, setShownPlace] = useState<TourPlace>();
  // Until the sessions load, no session shows, and that drops a target in the Git tab.
  if (tourPlace && tourPlace !== shownPlace && sessions !== noSessions) {
    setShownPlace(tourPlace);
    setLauncher(tourPlace.kind === 'launcher' ? tourPlace.starts : null);
    if (tourPlace.kind === 'session') {
      const { sessionId, tab, side, git, review } = tourPlace;
      setView('session');
      setSelectedId(sessionId);
      setTab(tab);
      setSides((all) => ({ ...all, [sessionId]: { request: null, ...all[sessionId], side } }));
      setGitTarget((last) => (git ? { sessionId, ...git, nonce: (last?.nonce ?? 0) + 1 } : null));
      setReviewTarget(
        review ? { sessionId, entry: review, onOpened: () => setReviewTarget(null) } : null,
      );
    }
  }
  const switchTarget = useSessionSwitcher({
    active: order,
    needsYou,
    // The project view and setup show no session, so Ctrl+Tab can open the one behind them.
    current: view === 'project' || view === 'setup' ? null : currentId,
    showing: view === 'session',
    shortcuts: shortcutMap,
    enabled: () => !touring && !dialogOrInboxOpen(),
    onStart: () => sideActions.current?.endSwitch(false),
    onOpen: select,
  });

  useEffect(() => bridge().onShowSession(select), [select]);
  useEffect(() => bridge().alerts.onPlaySound(playAlertSound), []);
  const [missing, setMissing] = useState<'session' | 'project' | null>(null);
  const [pendingNotice, setPendingNotice] = useState<{
    // Back returns to the page behind the dialog, so capture its position once the dialog closes.
    recordOrigin: (() => void) | null;
    source: NoticeSource;
    noticeId: string;
    fromSession: string | null;
    fromView: typeof view;
    fromTab: Tab;
    nonce: number;
  } | null>(null);
  if (reviewTarget && (shownTabOf(tab, true) !== 'reviews' || shownId !== reviewTarget.sessionId))
    setReviewTarget(null);
  const [openedNotice, setOpenedNotice] = useState<typeof pendingNotice>(null);
  const openNotice = useCallback(
    (source: NoticeSource, noticeId: string) => {
      setGitTarget(null);
      setReviewTarget(null);
      setProjectTarget(null);
      setOpenedNotice(null);
      setPendingNotice({
        recordOrigin: dialogOrInboxOpen() ? null : captureOrigin(),
        source,
        noticeId,
        nonce: Date.now(),
        fromSession: selection,
        fromView: view,
        fromTab: tab,
      });
    },
    [selection, view, tab, captureOrigin],
  );
  useEffect(() => bridge().alerts.onOpen(openNotice), [openNotice]);
  useEffect(() => {
    if (!pendingNotice || pendingNotice.recordOrigin) return;
    return afterDialogs(() => {
      const recordOrigin = captureOrigin();
      setPendingNotice((current) => current && { ...current, recordOrigin });
    });
  }, [pendingNotice, captureOrigin]);
  if (
    pendingNotice &&
    selectedStart &&
    readyId &&
    pendingNotice.fromSession === selectedStart.key
  ) {
    // The session ID changes during startup. Only a review also switches tabs automatically.
    setPendingNotice({
      ...pendingNotice,
      fromSession: readyId,
      fromTab: selectedStart.review ? defaultTab : pendingNotice.fromTab,
    });
  } else if (
    pendingNotice &&
    ((pendingNotice.fromSession !== selectedId && pendingNotice.fromSession !== selection) ||
      pendingNotice.fromView !== view ||
      pendingNotice.fromTab !== tab)
  ) {
    setPendingNotice(null);
  } else if (
    pendingNotice?.recordOrigin &&
    pendingNotice.source.kind === 'project' &&
    !projectsRead.isFetching
  ) {
    const { source, noticeId } = pendingNotice;
    setPendingNotice(null);
    const available = projects.some((project) => project.id === source.projectId);
    setMissing(available ? null : 'project');
    if (available) {
      setProjectId(source.projectId);
      setView('project');
      setOpenedNotice(pendingNotice);
      setProjectTarget({ projectId: source.projectId, item: source.item, noticeId });
    }
  } else if (
    pendingNotice?.recordOrigin &&
    pendingNotice.source.kind !== 'project' &&
    !loadingSessions
  ) {
    const { source, noticeId } = pendingNotice;
    setPendingNotice(null);
    const available = sessions.some((s) => s.id === source.sessionId && s.state !== 'archived');
    setMissing(available ? null : 'session');
    if (!available) setGitTarget(null);
    else {
      if (reader.file) dismissFile();
      setView('session');
      setSelectedId(source.sessionId);
      setOpenedNotice(pendingNotice);
      if (source.kind === 'session') setTab(source.tab ?? 'overview');
      else if (source.kind === 'review') {
        setTab('reviews');
        setReviewTarget({
          sessionId: source.sessionId,
          entry: source.concerns
            ? { kind: 'concerns', ids: source.concerns }
            : { ...source.comments[0]!.entry, comment: source.comments[0]!.id },
          onOpened: () => {
            setReviewTarget(null);
            // The daemon says when the owner saw the last comment, but not again for a notice
            // that the owner marked as unread after that.
            request('reviews.newComments', { sessionIds: [source.sessionId] })
              .then(([review]) => {
                if (review && !source.comments.some(({ id }) => review.ids.includes(id)))
                  bridge().alerts.mark([noticeId], true);
              })
              .catch(() => {});
          },
        });
      } else {
        setTab('git');
        setGitTarget({
          sessionId: source.sessionId,
          key: source.key,
          entry: source.entry,
          onOpened: () => {
            bridge().alerts.mark([noticeId], true);
            setGitTarget(null);
          },
          nonce: pendingNotice.nonce,
        });
      }
    }
  }

  const readShownNotices = (place: ProjectPlace) => {
    const clicked = projectTarget?.noticeId;
    if (clicked) bridge().alerts.mark([clicked], true);
    setProjectTarget(null);
    let waiting = notices.flatMap(({ id, read, source }) =>
      !read &&
      id !== clicked &&
      source.kind === 'project' &&
      source.projectId === projectId &&
      showsItem(place, source.item)
        ? [{ id, item: source.item }]
        : [],
    );
    return (holds: (item: ProjectAlertItem) => boolean) => {
      const ids = waiting.filter(({ item }) => holds(item)).map(({ id }) => id);
      waiting = waiting.filter(({ id }) => !ids.includes(id));
      if (ids.length) bridge().alerts.mark(ids, true);
    };
  };
  useLayoutEffect(() => {
    openedNotice?.recordOrigin?.();
  }, [openedNotice]);
  // The overview marks its own notices as read once it loaded.
  useEffect(() => {
    if (openedNotice?.source.kind === 'session' && openedNotice.source.tab)
      bridge().alerts.mark([openedNotice.noticeId], true);
  }, [openedNotice]);
  if (
    openedNotice?.source.kind === 'session' &&
    (tab !== (openedNotice.source.tab ?? 'overview') ||
      shownId !== openedNotice.source.sessionId ||
      reader.file)
  )
    setOpenedNotice(null);

  const zones = useZoneRegistry();
  // Finishing a launch must not interrupt someone already navigating the sidebar.
  const [keepSidebarFor, setKeepSidebarFor] = useState<string | null>(null);
  if (keepSidebarFor && (shownId !== keepSidebarFor || tab !== 'terminal')) setKeepSidebarFor(null);
  const pendingZone = useRef<Zone | null>(null);
  const finishStart = useCallback(
    (sessionId: string) => {
      if (zones.zoneOf(document.activeElement)?.kind === 'sessions') setKeepSidebarFor(sessionId);
      else if (tab === 'overview') pendingZone.current = panelZone;
      else if (pageSession?.id === sessionId && tab === 'terminal') pendingZone.current = agentZone;
      setSelectedId(sessionId);
    },
    [zones, pageSession?.id, tab],
  );
  // A terminal zone in a hidden tab gets the focus once its tab shows.
  useEffect(() => {
    const zone = pendingZone.current;
    if (!zone) return;
    pendingZone.current = null;
    const focusZone = () => {
      if (zone.kind === 'panel') focusMainScrollerWhenReady(zones.elementOf(zone));
      else zones.focusZone(zone);
    };
    if (dialogOrInboxOpen()) {
      return afterDialogs(() => {
        if (document.activeElement === document.body) focusZone();
      });
    }
    focusZone();
  }, [tab, zones, shownId]);
  // Whether the focus went to the zone, or will once the Terminal tab shows.
  const goToZone = useCallback(
    (zone: Zone): boolean => {
      if (
        (zone.kind === 'agent' || (zone.kind === 'shell' && tab !== 'overview')) &&
        tab !== 'terminal'
      ) {
        if (!zones.has(zone)) return false;
        pendingZone.current = zone;
        setTab('terminal');
        return true;
      }
      return zones.focusZone(zone);
    },
    [tab, zones],
  );
  // Whether a move went somewhere. In the sessions list, the header buttons, the tab row and
  // the terminal headers, a move along the zone steps through its items first. A zone with
  // nothing to focus, such as a header without buttons, is passed over in the same direction.
  const moveFocus = useCallback(
    (from: Element, move: Move, plain: boolean): boolean => {
      let zone = zones.zoneOf(from);
      const verticalShellMove =
        (zone?.kind === 'shell' || zone?.kind === 'shellBar') && (move === 'up' || move === 'down');
      const navigationTabs = zone?.kind === 'sideTabs' && tab !== 'overview' && tab !== 'terminal';
      if (!plain && !verticalShellMove && !navigationTabs && claimMove(from, move)) return true;
      // With the focus on no control, a move starts from the page or the open tab.
      if (!zone) {
        if (from !== document.body || plain) return false;
        if (zones.has(pageZone)) return zones.focusZone(pageZone);
        if (tab === 'terminal') return goToZone(agentZone);
        zone = panelZone;
      }
      if (plain && zone.kind === 'sideTabs') return false;
      const step = itemStep(zone, move);
      if (plain && step === null) return false;
      if (step !== null && zones.stepItem(zone, step)) return true;
      // The arrows stay in the tab row, as in any tab list. Shift and an arrow leave it.
      if (plain && zone.kind === 'tabs') return true;
      const layout = {
        shellRows: zones.shellRowCount(),
        sideBody: zones.has({ kind: 'sideBody' }),
        page: zones.has(pageZone),
        sideTabs: zones.has({ kind: 'sideTabs' }),
        tab,
        lastShellRow: zones.lastShellRow(),
      };
      for (let target = nextZone(zone, move, layout), hops = 0; target && hops < 4; hops++) {
        if (goToZone(target)) return true;
        target = nextZone(target, move, layout);
      }
      return plain;
    },
    [goToZone, tab, zones],
  );

  useEffect(() => {
    if (touring) return;
    const openReadyTerminal = (id: string) => {
      pendingZone.current = agentZone;
      setTab('terminal');
      setSelectedId(id);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // A dialog takes the keyboard while it is open, and so does a shortcut being recorded.
      if (dialogOrInboxOpen()) return;
      if (event.target instanceof Element && event.target.closest('[data-key-recorder]')) return;
      const input = {
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        isComposing: event.isComposing,
        inTextField: isTextField(event.target),
        inTerminal: isTerminal(event.target),
      };
      if (reader.file) {
        if (
          !event.isComposing &&
          !event.defaultPrevented &&
          (event.key === 'Escape' || appShortcut(input, shortcutMap) === 'back')
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) closeFile();
        }
        return;
      }
      const panel = sideActions.current;
      if (panel?.switching && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        panel.endSwitch(false);
        return;
      }
      const binding = shortcutMap.get('switchPanel')?.key;
      const backwards =
        panel?.switching &&
        binding &&
        input.shiftKey !== binding.shift &&
        appShortcut({ ...input, shiftKey: binding.shift }, shortcutMap) === 'switchPanel';
      // The key never reaches the terminal, its repeats while it is held included.
      if (!backwards && isTalkKey(input, shortcutMap)) {
        ignoreFocusKey(event);
        event.preventDefault();
        event.stopPropagation();
        if (view !== 'session' || !selected) return;
        // The overlay shows on the agent terminal.
        if (talk({ kind: 'keydown', repeat: event.repeat }, selected.id)) {
          if (readyId) setSelectedId(readyId);
          setTab('terminal');
        }
        return;
      }
      const action = backwards ? 'switchPanel' : appShortcut(input, shortcutMap);
      if (action === 'switchPanel') {
        if (!panel || switchTarget) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) panel.preview(!!backwards);
        return;
      }
      if (panel?.switching && (action || event.code === 'Tab')) panel.endSwitch(false);
      if (action === 'back') {
        if (
          event.defaultPrevented ||
          (event.target instanceof Element && event.target.closest('[role="menu"]'))
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        const previous = back((route) => {
          if (route.view === 'project')
            return projects.some((project) => project.id === route.projectId);
          if (route.view === 'setup') return setupAt !== null;
          return (
            route.view === 'settings' ||
            sessions.some(
              (session) => session.id === route.sessionId && session.state !== 'archived',
            )
          );
        });
        if (!previous) {
          // Settings can open before the app decides that setup waits behind it.
          if (view === 'settings' && setupAt !== null && selectedId === null) setView('setup');
          return;
        }
        setPendingNotice(null);
        pendingZone.current = null;
        setFocus(null);
        setGitTarget(null);
        setView(previous.view);
        setSelectedId(previous.sessionId);
        setProjectId(previous.projectId);
        setTab(previous.tab);
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      const key = action ? null : focusKey(input, shortcutMap);
      const letter = key && 'letter' in key ? key.letter : null;
      if (readyId && (action === 'tab1' || letter === 'letterTerminal')) {
        event.preventDefault();
        event.stopPropagation();
        openReadyTerminal(readyId);
        return;
      }
      const rowAction = letter && target?.getAttribute('aria-current') === 'true';
      // Session shortcuts need the header and its actions mounted before this event returns.
      if (readyId && (action || rowAction)) flushSync(() => setSelectedId(readyId));
      const header = sessionActions.current;
      if (!action) {
        // The open More menu takes its own keys, its letters included.
        if (!target || target.closest('[role="menu"]')) return;
        if (!key) return;
        if ('move' in key) {
          if (target.hasAttribute('data-pane-handle')) return;
          if (!key.plain && !input.inTerminal && selectionAt(target)) return;
          if (
            input.inTerminal &&
            selected?.pendingQuestions?.length &&
            zones.zoneOf(target)?.kind === 'agent' &&
            event.shiftKey &&
            !event.ctrlKey &&
            !event.altKey &&
            !event.metaKey &&
            (event.code === 'ArrowLeft' || event.code === 'ArrowRight')
          )
            return;
          if (!moveFocus(target, key.move, key.plain) && !input.inTerminal) return;
        } else if (view !== 'session' || !header) return;
        // A row of another session must not rename, archive or open the open session.
        else if (
          key.letter !== 'letterTerminal' &&
          zones.zoneOf(target)?.kind === 'sessions' &&
          target.getAttribute('aria-current') !== 'true'
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (!('letter' in key)) return;
        if (key.letter === 'letterTerminal') goToZone(agentZone);
        else if (key.letter === 'letterEditor') header?.openEditor();
        else if (key.letter === 'letterExternal') header?.openExternal();
        else if (key.letter === 'letterRename') header?.startRename();
        else if (key.letter === 'letterStop') header?.stopOrReopen();
        else if (key.letter === 'letterArchive') header?.askArchive();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      header?.closeMenu();
      if (action === 'launcher') setLauncher('session');
      else if (action === 'settings') {
        if (view !== 'settings') remember();
        setSettingsSection('general');
        setView('settings');
      } else if (action === 'prevSession' || action === 'nextSession') {
        const step = action === 'nextSession' ? 1 : -1;
        const next = stepSession(order, currentId, step);
        if (next) select(next);
      }
      // The other actions act on the session view, which Settings hides.
      if (view !== 'session') return;
      const hosted = selected && !selected.outside && isLive(selected);
      // A tab shortcut also moves the focus, so it does not stay in a hidden terminal.
      if (action === 'tab1') {
        if (tab !== 'terminal') remember();
        if (!goToZone(agentZone)) setTab('terminal');
      } else if (action === 'tab2' || action === 'tab3' || action === 'tab4') {
        const next = action === 'tab2' ? 'overview' : action === 'tab3' ? 'changes' : 'git';
        if (
          shownTabOf(next, Boolean(selected?.review)) === shownTabOf(tab, Boolean(selected?.review))
        )
          focusMainScrollerWhenReady(zones.elementOf(panelZone));
        else {
          pendingZone.current = panelZone;
          remember();
        }
        setTab(next);
      } else if (action === 'shell' && hosted) openShell(selected.id);
      else if (action === 'closeShell') {
        // A shell that does not show must not close, and a held key closes one shell only.
        if ((tab === 'terminal' || tab === 'overview') && !event.repeat) closeShell(zones);
      } else if (action === 'resizePane') focusPaneHandle(zones.zoneOf(document.activeElement));
      else if (action === 'prompts' && hosted) {
        const closing = promptsFor === selected.id;
        setTab('terminal');
        setPromptsFor(closing ? null : selected.id);
        if (closing) goToZone(agentZone);
      } else if (action === 'phases' && selected && !selected.outside) {
        const from = zones.zoneOf(document.activeElement)?.kind;
        if (from === 'shell' || from === 'shellBar' || from === 'sideBody')
          goToZone(tab === 'terminal' ? agentZone : panelZone);
        sideActions.current?.showNext();
      } else if (action === 'editor') header?.openEditor();
      else if (action === 'external') header?.openExternal();
      else if (action === 'rename') header?.startRename();
      else if (action === 'stop') header?.stopOrReopen();
      else if (action === 'archive') header?.askArchive();
    };
    // Escape goes back to the agent terminal, unless the terminal, a dialog or a menu needs
    // it. From a text field of the session view it first leaves the field and keeps its text,
    // so that the letters and the moves act again. It waits for the bubble phase, so a part
    // that used it can prevent it.
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (dialogOrInboxOpen() || isTerminal(event.target)) return;
      if (isTextField(event.target)) {
        if (view === 'session' && event.target === document.activeElement) {
          (event.target as HTMLElement).blur();
          event.preventDefault();
        }
        return;
      }
      if (readyId) {
        openReadyTerminal(readyId);
        event.preventDefault();
      } else if (view === 'session' && goToZone(agentZone)) event.preventDefault();
    };
    // The capture phase runs before the terminal sees the key.
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keydown', onEscape);
    };
  }, [
    back,
    setupAt,
    selectedId,
    reader,
    closeFile,
    remember,
    projects,
    sessions,
    select,
    order,
    currentId,
    readyId,
    selected,
    openShell,
    shortcutMap,
    switchTarget,
    view,
    goToZone,
    moveFocus,
    zones,
    tab,
    talk,
    promptsFor,
    touring,
  ]);

  useEffect(() => {
    if (touring) return;
    const onKeyUp = (event: KeyboardEvent) => {
      const binding = shortcutMap.get('switchPanel')?.key;
      if (
        sideActions.current?.switching &&
        binding &&
        ((event.key === 'Control' && binding.ctrl) ||
          (event.key === 'Alt' && binding.alt) ||
          (event.key === 'Meta' && binding.mod))
      ) {
        sideActions.current.endSwitch(!dialogOrInboxOpen() && !reader.file);
      }
      if (!releasesTalk(event, shortcutMap) || !talk({ kind: 'keyup' }, null)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    // While the window has no focus, the keyup of a held key never comes.
    const onBlur = () => {
      sideActions.current?.endSwitch(false);
      talk({ kind: 'blur' }, null);
    };
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [shortcutMap, talk, reader.file, touring]);

  const openSettings = useCallback(() => {
    if (view !== 'settings') remember();
    setSettingsSection('general');
    setView('settings');
  }, [remember, view]);
  const openPromptSettings = useCallback(() => {
    remember();
    setSettingsSection('prompts');
    setView('settings');
  }, [remember]);
  const onPrompts = useCallback(
    (sessionId: string) => (open: boolean, refocus: boolean) => {
      setPromptsFor(open ? sessionId : null);
      if (!open && refocus) goToZone(agentZone);
    },
    [goToZone],
  );
  // The session behind Settings is then one that the app picked, and it offers no way to setup.
  const settingsOverSetup = setupAt !== null && selectedId === null && selected !== null;
  const closeSettings = useCallback(() => {
    leaveSettings();
    setView(settingsOverSetup ? 'setup' : 'session');
  }, [leaveSettings, settingsOverSetup]);
  const openSetup = () => {
    remember();
    // Reads that finish later must not start setup again.
    setLaunchDecided(true);
    setSetupAt((at) => at ?? 'agents');
    setView('setup');
  };
  const launcherKeys = keyParts(shortcutMap.get('launcher')?.text ?? '', platform);

  const showInChanges = (sessionId: string, path: string, line?: number) => {
    remember();
    if (reader.file) dismissFile();
    setTab('changes');
    setFocus({
      sessionId,
      focus: { path, ...(line !== undefined ? { line } : {}), nonce: Date.now() },
    });
  };

  const content = (
    <FocusZonesProvider value={zones}>
      <SpeechContext value={speech}>
        <div
          className={styles.app}
          onFocusCapture={
            keepSidebarFor
              ? (event) => {
                  if (zones.zoneOf(event.target)?.kind !== 'sessions') setKeepSidebarFor(null);
                }
              : undefined
          }
        >
          <TitleBar />
          {missing && (
            <div role="status" className={styles.connection}>
              This {missing} is unavailable.{' '}
              <button className={styles.link} onClick={() => setMissing(null)}>
                Dismiss
              </button>
            </div>
          )}
          {connection.state !== 'connected' && (
            <div className={styles.connection} role="status">
              {connection.state === 'connecting'
                ? 'Starting the sessionhub daemon'
                : 'The daemon stopped. Reconnecting'}
            </div>
          )}
          <div
            hidden={!!reader.file}
            inert={!!reader.file}
            className={styles.body}
            onClickCapture={pendingNotice?.recordOrigin ? () => setPendingNotice(null) : undefined}
            onKeyDownCapture={
              pendingNotice?.recordOrigin ? () => setPendingNotice(null) : undefined
            }
          >
            <Sidebar
              grouped={grouped}
              starts={shownStarts}
              selectedId={
                view === 'project' || view === 'setup'
                  ? null
                  : (currentId ?? selectedStart?.key ?? null)
              }
              settingUp={view === 'setup'}
              offerReviewsTour={!touring && view !== 'setup' && sessionsRead.isSuccess}
              switchTargetId={switchTarget}
              onSelect={select}
              selectedProjectId={view === 'project' ? projectId : null}
              onOpenProject={openProject}
              onRenameProject={setRenaming}
              onDeleteProject={setDeleting}
              projectsSupported={projectsSupported}
              onOpenNotice={(notice) => openNotice(notice.source, notice.id)}
              alertedProjects={alertedProjects}
              onOpenLauncher={setLauncher}
              onOpenRestart={() => setRestartOpen(true)}
              onOpenSettings={openSettings}
              width={sidebarWidth}
            />
            <SidebarResizer width={sidebarWidth} onWidth={setSidebarWidth} />
            {view === 'settings' ? (
              <SettingsView
                onClose={closeSettings}
                initialSection={settingsSection}
                backLabel={
                  settingsOverSetup ? 'Back to setup' : selected ? 'Back to the session' : 'Back'
                }
                onRunSetup={openSetup}
              />
            ) : view === 'setup' ? (
              <SetupPage
                startAt={setupAt ?? 'done'}
                onScreen={(screen) => {
                  setSetupAt(screen === 'done' ? null : screen);
                  if (screen === 'done') storeSetup('done');
                }}
                onClose={() => {
                  storeSetup('skipped');
                  setSetupAt(null);
                  setView('session');
                }}
                onOpenLauncher={() => {
                  setView('session');
                  setLauncher('session');
                }}
                onStartTour={(tour, defaultAgent) => loadPage({ page: 'tour', tour, defaultAgent })}
              />
            ) : view === 'project' && projectId ? (
              <ProjectView
                key={projectId}
                projectId={projectId}
                sessions={sessions}
                starts={starts}
                onOpenSession={select}
                target={projectTarget}
                onDropTarget={() => setProjectTarget(null)}
                onShow={readShownNotices}
                onRenameProject={setRenaming}
                onDeleteProject={setDeleting}
                onOpenGitItem={(sessionId, url) => {
                  select(sessionId);
                  setTab('git');
                  setGitTarget({ sessionId, url, nonce: Date.now() });
                }}
              />
            ) : selectedStart ? (
              <StartingView
                key={selectedStart.key}
                start={selectedStart}
                animationsEnabled={config.data?.sessionLoadingAnimations === true}
                readyId={readyId}
                onOpen={finishStart}
                onRetry={() => starts.retry(selectedStart.key)}
                onDismiss={() => {
                  starts.remove(selectedStart.key);
                  if (pageSession) finishStart(pageSession.id);
                }}
              />
            ) : decidingLaunch ? (
              <div className={styles.empty} />
            ) : !selected ? (
              <EmptyView
                launcherKeys={launcherKeys}
                onOpenSettings={openSettings}
                onContinueSetup={setupAt && openSetup}
              />
            ) : null}
            {view === 'session' && pageSession && !decidingLaunch && (
              <FocusZonesProvider value={selectedStart ? null : zones}>
                <div
                  hidden={!!selectedStart}
                  inert={!!selectedStart}
                  style={{ display: selectedStart ? 'none' : 'contents' }}
                >
                  <SessionView
                    key={pageSession.id}
                    session={pageSession}
                    reviewPanel={tourPlace?.kind === 'session' ? tourPlace.reviewPanel : undefined}
                    visible={!selectedStart && !reader.file}
                    autoFocusAgent={
                      !selectedStart && tab === 'terminal' && keepSidebarFor !== pageSession.id
                    }
                    childCount={childCount}
                    runningBelow={runningBelow}
                    tab={tab}
                    onTab={(next) => {
                      if (next !== shownTabOf(tab, Boolean(pageSession.review))) remember();
                      setTab(next);
                    }}
                    focus={focus?.sessionId === pageSession.id ? focus.focus : null}
                    onFocusHandled={clearFocus}
                    gitTarget={gitTarget?.sessionId === pageSession.id ? gitTarget : null}
                    reviewTarget={reviewTarget?.sessionId === pageSession.id ? reviewTarget : null}
                    questionGroupId={
                      openedNotice?.source.kind === 'session'
                        ? openedNotice.source.questionGroupId
                        : undefined
                    }
                    onOverviewResult={
                      openedNotice?.source.kind === 'session' && !openedNotice.source.tab
                        ? (loaded) => {
                            if (loaded) bridge().alerts.mark([openedNotice.noticeId], true);
                            setOpenedNotice(null);
                          }
                        : undefined
                    }
                    onShowSession={select}
                    onOpenProject={openProject}
                    onOpenThreads={(prUrl, hostThreadId) => {
                      remember();
                      setTab('changes');
                      setFocus({
                        sessionId: pageSession.id,
                        focus: {
                          prUrl,
                          ...(hostThreadId ? { hostThreadId } : {}),
                          nonce: Date.now(),
                        },
                      });
                    }}
                    onOpenGit={(target) => {
                      remember();
                      setTab('git');
                      setGitTarget({ sessionId: pageSession.id, ...target, nonce: Date.now() });
                    }}
                    onOpenFile={(path, line) => showInChanges(pageSession.id, path, line)}
                    connectionEpoch={connection.epoch}
                    shell={{ ...shell.get(pageSession.id), open: () => openShell(pageSession.id) }}
                    actions={selectedStart ? null : sessionActions}
                    onOpenSettings={openSettings}
                    shellPlacement={placements[pageSession.id] ?? noPlacement}
                    onShellPlacement={placeShellsOf(pageSession.id)}
                    side={sides[pageSession.id] ?? null}
                    onSide={sideOf(pageSession.id)}
                    sideActions={selectedStart ? null : sideActions}
                    minimized={minimized[pageSession.id] ?? false}
                    onMinimized={(value) =>
                      setMinimized((all) =>
                        !!all[pageSession.id] === value ? all : { ...all, [pageSession.id]: value },
                      )
                    }
                    promptsOpen={promptsFor === pageSession.id}
                    onPrompts={onPrompts(pageSession.id)}
                    onOpenPromptSettings={openPromptSettings}
                  />
                </div>
              </FocusZonesProvider>
            )}
          </div>
          {reader.file && selected && (
            <FilePage
              sessionId={selected.id}
              file={reader.file}
              onShowChanges={(path, line) => showInChanges(selected.id, path, line)}
              onClose={closeFile}
            />
          )}
          {renaming && <RenameProjectDialog project={renaming} onClose={() => setRenaming(null)} />}
          {deleting && (
            <DeleteProjectDialog
              project={deleting}
              count={
                sessions.filter((s) => s.projectId === deleting.id && s.state !== 'archived').length
              }
              onClose={() => setDeleting(null)}
              onDeleted={() => {
                if (projectId === deleting.id) {
                  setProjectId(null);
                  if (view === 'project') setView('session');
                }
                setDeleting(null);
              }}
            />
          )}
          {launcher === 'review' && (
            <StartReview
              onClose={() => setLauncher(null)}
              onStart={startSession}
              modal={!touring}
            />
          )}
          {launcher === 'session' && (
            <Launcher
              initialProjectId={
                view === 'project'
                  ? projectId
                  : view === 'session'
                    ? (selected?.projectId ?? selectedStart?.projectId ?? null)
                    : null
              }
              onClose={() => setLauncher(null)}
              onStart={startSession}
              modal={!touring}
            />
          )}
          {restartOpen && <RestartDialog onClose={() => setRestartOpen(false)} />}
          <CloseNotices />
        </div>
      </SpeechContext>
    </FocusZonesProvider>
  );
  return (
    <NavigationContext value={view === 'session' && selectedStart ? null : navigation}>
      <SharedFileContext value={view === 'session' ? reader : null}>
        <FileMenuProvider
          sessionId={view === 'session' && !selectedStart ? (selected?.id ?? null) : null}
          onShowChanges={(path, line) => selected && showInChanges(selected.id, path, line)}
        >
          {content}
        </FileMenuProvider>
      </SharedFileContext>
    </NavigationContext>
  );
}

/** The main column with no session open: how to start one, and a link to Settings. */
function EmptyView({
  launcherKeys,
  onOpenSettings,
  onContinueSetup,
}: {
  launcherKeys: string[];
  onOpenSettings: () => void;
  /** Null when no setup waits. */
  onContinueSetup: (() => void) | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusZone(pageZone, ref);
  return (
    <div ref={ref} className={styles.empty}>
      <p>No session is open.</p>
      {onContinueSetup && (
        <p>
          <button type="button" className={styles.link} onClick={onContinueSetup}>
            Continue setup
          </button>{' '}
          to connect your agents and find your repositories.
        </p>
      )}
      {launcherKeys.length > 0 ? (
        <p>
          Press{' '}
          {launcherKeys.map((key) => (
            <Kbd key={key}>{key}</Kbd>
          ))}{' '}
          to open a repo and start an agent in it.
        </p>
      ) : (
        <p>Click Open a repo in the sidebar to start an agent in a repo.</p>
      )}
      <p>
        <button type="button" className={styles.link} onClick={onOpenSettings}>
          Open Settings
        </button>{' '}
        to change the configuration and the shortcuts.
      </p>
      <p>
        New here?{' '}
        <button
          type="button"
          className={styles.link}
          onClick={() => loadPage({ page: 'tour', tour: 'sessions' })}
        >
          Take the sessions tour
        </button>{' '}
        with demo data.
      </p>
    </div>
  );
}
