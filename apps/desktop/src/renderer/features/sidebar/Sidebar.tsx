import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Feature, Project, Session } from '@sessionhub/protocol';
import { bridge, request } from '../../api/bridge.ts';
import { useAction } from '../../api/useAction.ts';
import { useRestartStatus } from '../../api/queries.ts';
import { restartLabel } from '../restart/label.ts';
import { AlphaBadge } from '../../components/AlphaBadge.tsx';
import { AskedDot } from '../../components/AskedDot.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { StateDot } from '../../components/StateDot.tsx';
import { isLive } from '../../../shared/session-state.ts';
import { menuStep } from '../../components/menuKeys.ts';
import {
  dotState,
  hasPrompt,
  isDone,
  needsYou,
  statusText,
} from '../../components/sessionState.ts';
import { InstallNotice } from '../install/InstallNotice.tsx';
import { VersionNotice } from '../install/VersionNotice.tsx';
import type { Start } from '../launcher/starts.ts';
import { awaitsClear, type GroupedSessions, type ProjectGroup } from './grouping.ts';
import { useProjectFolds } from './folds.ts';
import { NewProjectDialog } from '../projects/ProjectDialogs.tsx';
import { focusFirstInOrder, useFocusZone } from '../../keys/FocusZones.tsx';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import { sessionPlace } from './place.ts';
import { ClearEndedDialog } from './ClearEndedDialog.tsx';
import { TourOffer } from '../tour/TourOffer.tsx';
import type { Notice } from '../../../shared/bridge.ts';
import { Notifications } from '../alerts/Notifications.tsx';
import logoUrl from '../../assets/logo.svg';
import styles from './Sidebar.module.css';

interface SidebarProps {
  grouped: GroupedSessions;
  /**
   * Pending and failed starts. One that joins a listed project comes after the active sessions
   * of that project, where its session appears. The others come first in their section.
   */
  starts?: Start[];
  /** The selected session, or the key of the selected start. */
  selectedId: string | null;
  /** The session that the session switcher marked. In a folded project, the project row shows it. */
  switchTargetId?: string | null;
  onSelect: (sessionId: string) => void;
  /** The open project, whose row shows as the current one. */
  selectedProjectId?: string | null;
  onRenameProject?: (project: Project) => void;
  onDeleteProject?: (project: Project) => void;
  onOpenProject: (projectId: string) => void;
  /** False for a daemon without projects, which hides the Projects section. */
  projectsSupported?: boolean;
  onOpenNotice?: (notice: Notice) => void;
  /** The ids of the projects that have an unread alert. */
  alertedProjects?: ReadonlySet<string>;
  onOpenLauncher: (kind: 'session' | 'review') => void;
  onOpenRestart: () => void;
  onOpenSettings: () => void;
  /** Whether setup shows. It connects the agents, so the sidebar then does not offer it too. */
  settingUp?: boolean;
  /** Whether the Reviews section offers its tour to a new user while it has no review. */
  offerReviewsTour?: boolean;
  width: number;
}

const noProjects: ReadonlySet<string> = new Set();

function title(session: Session): string {
  return session.review ? `#${session.review.number} ${session.review.title}` : session.title;
}

function meta(session: Session, inProject: boolean): string {
  if (session.review) return `${session.review.slug} · ${statusText(session)}`;
  // A project spans repositories, so the line of its session names the repository alone.
  const place = inProject && session.repository ? session.repository.name : sessionPlace(session);
  const parts = [statusText(session), place];
  if (session.outside) parts.push('outside');
  if (session.needsReopen) parts.push('reopen');
  return parts.join(' · ');
}

/** Scrolls the row that gets the returned ref into view when the session switcher marks it. */
function useSwitchTarget(marked: boolean) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (marked) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [marked]);
  return ref;
}

function SessionLink({
  session,
  selected,
  onSelect,
  child = false,
  inProject = false,
  tabStop,
  onFocus,
  switchTarget = false,
}: {
  session: Session;
  selected: boolean;
  /** Whether the session switcher marked this row. */
  switchTarget?: boolean;
  onSelect: () => void;
  child?: boolean;
  /** Whether the row is in a project group, which indents it and names only its repository. */
  inProject?: boolean;
  /** Whether Tab reaches this row. One row of the list is reachable at a time. */
  tabStop: boolean;
  /** Called with the row when it gets the focus. */
  onFocus: (row: HTMLElement) => void;
}) {
  const ref = useSwitchTarget(switchTarget);
  return (
    <button
      ref={ref}
      type="button"
      className={[styles.session, inProject && styles.inProject, child && styles.child]
        .filter(Boolean)
        .join(' ')}
      aria-current={selected ? 'true' : undefined}
      data-switch-target={switchTarget ? 'true' : undefined}
      data-session-id={session.id}
      tabIndex={tabStop ? 0 : -1}
      onClick={onSelect}
      onFocus={(event) => onFocus(event.currentTarget)}
    >
      <StateDot state={dotState(session)} done={isDone(session) && !hasPrompt(session)} />
      <span className={styles.text}>
        <span className={styles.title}>{title(session)}</span>
        <span className={styles.meta}>{meta(session, inProject)}</span>
      </span>
    </button>
  );
}

/**
 * The line under a project name: how many sessions it runs or starts, and how many need the
 * owner. A failed start does not count.
 */
function projectMeta(group: ProjectGroup, starts: Start[]): { text: string; waiting: boolean } {
  const live = [
    ...group.active.flatMap(({ session, children }) => [session, ...children]),
    ...group.done,
  ].filter(isLive);
  const count = live.length + starts.filter((start) => start.error === null).length;
  const waiting = live.filter(hasPrompt).length;
  const parts = [count === 0 ? 'No sessions' : count === 1 ? '1 session' : `${count} sessions`];
  if (waiting > 0) parts.push(waiting === 1 ? '1 needs you' : `${waiting} need you`);
  return { text: parts.join(' · '), waiting: waiting > 0 };
}

/** The row of a project: its name opens the project, and the chevron folds its sessions. */
function ProjectRow({
  group,
  starts,
  folded,
  selected,
  alerted,
  switchTarget,
  onOpen,
  onToggle,
  onRename,
  onDelete,
}: {
  onRename: ((project: Project) => void) | undefined;
  onDelete: ((project: Project) => void) | undefined;
  group: ProjectGroup;
  /** The starts that join this project. */
  starts: Start[];
  folded: boolean;
  selected: boolean;
  /** Whether an alert about the project is unread. */
  alerted: boolean;
  /** Whether the session switcher marked a session that the fold hides. */
  switchTarget: boolean;
  onOpen: (project: Project) => void;
  onToggle: () => void;
}) {
  const { project } = group;
  const meta = projectMeta(group, starts);
  const menu = useRef<HTMLDivElement>(null);
  const row = useSwitchTarget(switchTarget);
  const choose = (act: (project: Project) => void) => {
    menu.current?.hidePopover();
    act(project);
  };
  return (
    <div className={styles.projectRow}>
      <button
        ref={row}
        type="button"
        className={styles.project}
        aria-current={selected ? 'true' : undefined}
        data-switch-target={switchTarget ? 'true' : undefined}
        tabIndex={-1}
        onClick={() => onOpen(project)}
        onContextMenu={(event) => {
          if (!menu.current) return;
          event.preventDefault();
          const popup = menu.current;
          popup.showPopover();
          popup.style.left = `${Math.max(0, Math.min(event.clientX, window.innerWidth - popup.offsetWidth))}px`;
          popup.style.top = `${Math.max(0, Math.min(event.clientY, window.innerHeight - popup.offsetHeight))}px`;
          popup.querySelector('button')?.focus();
        }}
      >
        <span className={styles.projectMark}>
          <Icon name="project" size={12} />
        </span>
        <span className={styles.text}>
          <span className={styles.title}>{project.name}</span>
          <span className={styles.meta} data-waits={meta.waiting ? 'true' : undefined}>
            {meta.text}
          </span>
        </span>
        {alerted && <AskedDot label="Unread alert" />}
      </button>
      <button
        type="button"
        className={styles.fold}
        data-group="project"
        data-project-id={project.id}
        tabIndex={-1}
        aria-expanded={!folded}
        aria-label={`${folded ? 'Unfold' : 'Fold'} ${project.name}`}
        title={folded ? 'Show the sessions of this project' : 'Hide the sessions of this project'}
        onClick={onToggle}
      >
        <Icon name={folded ? 'chevron' : 'down'} size={12} />
      </button>
      {onRename && onDelete && (
        <div
          ref={menu}
          data-section="dialogs"
          className={styles.projectMenu}
          popover="auto"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget))
              event.currentTarget.hidePopover();
          }}
          onKeyDown={(event) => {
            const items = [...event.currentTarget.querySelectorAll('button')];
            const step = menuStep(event.key, items, event.target as HTMLButtonElement);
            if (!step) return;
            event.preventDefault();
            step.focus();
          }}
          role="menu"
          aria-label={project.name}
        >
          <button type="button" role="menuitem" onClick={() => choose(onRename)}>
            Rename project
          </button>
          <button type="button" role="menuitem" data-danger onClick={() => choose(onDelete)}>
            Delete project
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * A row with a button that shows on hover or focus: Stop on a done session, Reopen in the
 * Ended or Stopped group. Like the rows, the button is no tab stop: the arrow keys reach it,
 * and Alt+S stops or reopens the selected session.
 */
function ActionLink({
  action,
  onAct,
  ...props
}: Parameters<typeof SessionLink>[0] & {
  action: 'stop' | 'reopen';
  /** Called with the button when the owner clicks it. */
  onAct: (button: HTMLElement) => void;
}) {
  const act = useAction();
  const label = action === 'stop' ? 'Stop' : 'Reopen';
  const { review } = props.session;
  const kind = review ? 'review' : 'session';
  return (
    <div className={styles.withAction}>
      <SessionLink {...props} />
      <button
        type="button"
        className={styles.rowAction}
        tabIndex={-1}
        aria-label={`${label} ${title(props.session)}`}
        title={
          action === 'stop'
            ? `Stop this ${kind} and move it to ${review || props.inProject ? 'Stopped' : 'Ended'}`
            : `Reopen this ${kind}`
        }
        aria-disabled={act.busy}
        onClick={(event) => {
          if (act.busy) return;
          onAct(event.currentTarget);
          const sessionId = props.session.id;
          void act.run(() =>
            action === 'stop'
              ? request('sessions.stop', { sessionId })
              : request('sessions.reopen', { sessionId }),
          );
        }}
      >
        {label}
      </button>
      <ErrorText error={act.error} />
    </div>
  );
}

interface GroupHeadingProps {
  name: 'Done' | 'Stopped' | 'Ended';
  /** The `data-group` of the heading, which names it as a place for the focus. */
  group: string;
  /** The project that the group is in, which gives the heading a smaller look with a chevron. */
  project?: Project;
  count: number;
  folded: boolean;
  onToggle: () => void;
  /** Why a session of the group needs the owner, when one does. */
  alert?: string | false;
  /** Whether the session switcher marked a session that the fold hides. */
  switchTarget?: boolean;
  clearLabel: string;
  clearTitle: string;
  busy?: boolean;
  /** Called with the Clear button when the owner clicks it. */
  onClear: (button: HTMLElement) => void;
}

/** The heading that folds a group, with its Clear button. */
function GroupHeading({
  name,
  group,
  project,
  count,
  folded,
  onToggle,
  alert,
  switchTarget = false,
  clearLabel,
  clearTitle,
  busy = false,
  onClear,
}: GroupHeadingProps) {
  const heading = useSwitchTarget(switchTarget);
  return (
    <div className={styles.sectionRow}>
      <button
        ref={heading}
        type="button"
        className={project ? styles.projectGroup : styles.section}
        data-group={group}
        data-project-id={project?.id}
        data-switch-target={switchTarget ? 'true' : undefined}
        aria-expanded={!folded}
        onClick={onToggle}
      >
        {project && <Icon name={folded ? 'chevron' : 'down'} size={11} />}
        {name} <span className={styles.count}>{count}</span>
        {alert && <AskedDot label={alert} />}
      </button>
      <button
        type="button"
        className={styles.clear}
        aria-label={clearLabel}
        title={clearTitle}
        aria-disabled={busy}
        onClick={(event) => !busy && onClear(event.currentTarget)}
      >
        Clear
      </button>
    </div>
  );
}

/**
 * Stops or clears done sessions. With a daemon that is too old to clear every review whose pull
 * request ended, it leaves those reviews open and rejects after it cleared the others.
 */
async function clearDone(sessions: Session[]): Promise<void> {
  const feature: Feature = 'clear-ended-reviews';
  const isEndedReview = (session: Session) => !!session.review?.ended && isLive(session);
  const isTooOld =
    sessions.some(isEndedReview) && !(await bridge().daemonInfo()).features.includes(feature);
  const left = isTooOld ? sessions.filter(isEndedReview) : [];
  const sessionIds = sessions.filter((each) => !left.includes(each)).map(({ id }) => id);
  if (sessionIds.length > 0) await request('sessions.clearDone', { sessionIds });
  if (left.length > 0)
    throw new Error(
      'Restart the daemon to clear the reviews whose pull request ended, or stop each one from its row.',
    );
}

/** A Done group. Clear stops its sessions, which moves them to the group of the ended ones. */
function DoneGroup({
  sessions,
  onClear,
  children,
  ...heading
}: Omit<GroupHeadingProps, 'name' | 'count' | 'busy'> & {
  sessions: Session[];
  /** The rows of the group. */
  children: ReactNode;
}) {
  const clear = useAction();
  return (
    <>
      <GroupHeading
        {...heading}
        name="Done"
        count={sessions.length}
        busy={clear.busy}
        onClear={(button) => {
          onClear(button);
          void clear.run(() => clearDone(sessions));
        }}
      />
      <ErrorText error={clear.error} />
      {!heading.folded && children}
    </>
  );
}

/** A row for a session that starts, until the daemon stored it. */
function StartLink({
  start,
  inProject = false,
  selected,
  onSelect,
  tabStop,
  onFocus,
}: {
  start: Start;
  inProject?: boolean;
  selected: boolean;
  onSelect: () => void;
  tabStop: boolean;
  onFocus: (element: HTMLElement) => void;
}) {
  const failed = start.error !== null;
  return (
    <button
      type="button"
      className={[styles.session, inProject && styles.inProject].filter(Boolean).join(' ')}
      aria-current={selected ? 'true' : undefined}
      data-start-key={start.key}
      tabIndex={tabStop ? 0 : -1}
      onClick={onSelect}
      onFocus={(event) => onFocus(event.currentTarget)}
    >
      <StateDot state={failed ? 'ended' : 'starting'} />
      <span className={styles.text}>
        <span className={styles.title}>{start.name}</span>
        <span className={styles.meta}>
          {start.review && `${start.review.slug} · `}
          {failed ? 'Could not start' : 'Starting'}
        </span>
      </span>
    </button>
  );
}

/** Where the row of a done session shows: under an active session, in a project, or neither. */
interface DoneRowPlace {
  child?: boolean;
  project?: Project;
}

/** The selector of the fold button of a project, or of a group heading in it. */
const projectControl = (group: 'project' | 'done' | 'stopped', { id }: Project) =>
  `[data-group="${group}"][data-project-id="${CSS.escape(id)}"]`;

/** Where the focus goes from a Stop or Clear button that the list removes, the best first. */
const afterStop = (project?: Project) =>
  project
    ? [projectControl('stopped', project), projectControl('project', project)]
    : ['[data-group="ended"]'];
const afterReviewStop = ['[data-group="stopped-reviews"]'];

/** Every session, the launcher, the floating panel and whether a restart is safe. */
export function Sidebar({
  grouped,
  starts = [],
  selectedId,
  switchTargetId = null,
  onSelect,
  selectedProjectId = null,
  onOpenProject,
  onRenameProject,
  onDeleteProject,
  projectsSupported = true,
  onOpenNotice,
  alertedProjects = noProjects,
  onOpenLauncher,
  onOpenRestart,
  onOpenSettings,
  settingUp = false,
  offerReviewsTour = false,
  width,
}: SidebarProps) {
  const { reviews } = grouped;
  const folds = useProjectFolds();
  const [creatingProject, setCreatingProject] = useState(false);
  const [showEnded, setShowEnded] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [showDoneReviews, setShowDoneReviews] = useState(false);
  const [showStoppedReviews, setShowStoppedReviews] = useState(false);
  // The ended sessions that the dialog asked about, so a session that ends while it is open stays.
  const [clearing, setClearing] = useState<{
    sessionIds: string[];
    project?: Project;
    reviews?: boolean;
  } | null>(null);
  // The Clear button that opened the dialog, which gets the focus back when the dialog closes.
  const clearButton = useRef<HTMLElement | null>(null);
  const restart = useRestartStatus().data;
  const shortcuts = useShortcuts();
  // The zone is the whole sidebar: the arrow keys step from the buttons at the top, through
  // the rows, to the gear button at the bottom. It focuses the selected row, else the first
  // control of the list, else the first control of the sidebar.
  const nav = useRef<HTMLElement>(null);
  const zone = useRef<HTMLDivElement>(null);
  const startReview = useRef<HTMLButtonElement>(null);
  useFocusZone({ kind: 'sessions' }, nav, () => {
    const selected = zone.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (selected) return void selected.focus();
    return focusFirstInOrder(zone.current) || focusFirstInOrder(nav.current);
  });
  // A Clear or Reopen button that the list removes takes the focus with it. The focus then
  // goes to the first of these selectors that names a control, unless the owner moved it.
  const refocus = useRef<{ from: HTMLElement; selectors: string[] } | null>(null);
  useEffect(() => {
    const pending = refocus.current;
    if (!pending || (pending.from.isConnected && document.activeElement === pending.from)) return;
    refocus.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    for (const selector of pending.selectors) {
      const control = zone.current?.querySelector<HTMLElement>(selector);
      if (control) return control.focus();
    }
  });
  // The row that Tab reaches: the one that has the focus, else the selected one, else the first.
  const [focusedId, setFocusedId] = useState<string | null>(null);
  // The last row that had the focus. When the list draws its session or start again, in another
  // group or under another parent, the focus follows it, or goes to the heading or the fold
  // button of the folded group that holds the session, so the arrow keys still work.
  const lastFocused = useRef<{ id: string; row: HTMLElement } | null>(null);
  useEffect(() => {
    const last = lastFocused.current;
    if (!last || last.row.isConnected) return;
    lastFocused.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const moved = zone.current?.querySelector<HTMLElement>(
      `[data-session-id="${CSS.escape(last.id)}"], [data-start-key="${CSS.escape(last.id)}"]`,
    );
    if (moved) moved.focus();
    else if (grouped.done.some((session) => session.id === last.id))
      zone.current
        ?.querySelector<HTMLElement>('[data-group="done"]:not([data-project-id])')
        ?.focus();
    else if (reviews.done.some((session) => session.id === last.id))
      zone.current?.querySelector<HTMLElement>('[data-group="done-reviews"]')?.focus();
    else if (reviews.stopped.some((session) => session.id === last.id))
      zone.current?.querySelector<HTMLElement>('[data-group="stopped-reviews"]')?.focus();
    else {
      const isLast = (session: Session) => session.id === last.id;
      const group = grouped.projects.find(({ active, done, stopped }) =>
        [
          ...active.flatMap(({ session, children }) => [session, ...children]),
          ...done,
          ...stopped,
        ].some(isLast),
      );
      if (group) {
        const inGroup = group.done.some(isLast) ? 'done' : 'stopped';
        const heading = folds.projectFolded(group.project.id) ? 'project' : inGroup;
        zone.current?.querySelector<HTMLElement>(projectControl(heading, group.project))?.focus();
      }
    }
  });
  const startsOf = (projectId: string) =>
    starts.filter((start) => !start.review && start.projectId === projectId);
  const activeStarts = starts.filter(
    (start) =>
      !start.review && !grouped.projects.some(({ project }) => project.id === start.projectId),
  );
  const reviewStarts = starts.filter((start) => start.review);
  const isSwitchTarget = ({ id }: Session) => id === switchTargetId;
  const noReviews = Object.values(reviews).every((group) => group.length === 0);
  const shown = [
    ...grouped.projects.flatMap(({ project, active, done, stopped }) =>
      folds.projectFolded(project.id)
        ? []
        : [
            ...active
              .flatMap(({ session, children }) => [session, ...children])
              .map(({ id }) => id),
            ...startsOf(project.id).map((start) => start.key),
            ...(folds.doneFolded(project.id) ? [] : done).map(({ id }) => id),
            ...(folds.stoppedFolded(project.id) ? [] : stopped).map(({ id }) => id),
          ],
    ),
    ...activeStarts.map((start) => start.key),
    ...[
      ...grouped.active.flatMap(({ session, children }) => [session, ...children]),
      ...(showDone ? grouped.done : []),
      ...(showEnded ? grouped.ended : []),
    ].map((session) => session.id),
    ...reviewStarts.map((start) => start.key),
    ...[
      ...reviews.active,
      ...(showDoneReviews ? reviews.done : []),
      ...(showStoppedReviews ? reviews.stopped : []),
    ].map((session) => session.id),
  ];
  const tabStopId = [focusedId, selectedId].find((id) => id && shown.includes(id)) ?? shown[0];
  const startRow = (start: Start, inProject = false) => (
    <StartLink
      key={start.key}
      start={start}
      inProject={inProject}
      selected={start.key === selectedId}
      onSelect={() => onSelect(start.key)}
      tabStop={start.key === tabStopId}
      onFocus={(element) => {
        setFocusedId(start.key);
        lastFocused.current = { id: start.key, row: element };
      }}
    />
  );
  const row = (session: Session) => ({
    session,
    selected: session.id === selectedId,
    onSelect: () => onSelect(session.id),
    tabStop: session.id === tabStopId,
    onFocus: (element: HTMLElement) => {
      setFocusedId(session.id);
      lastFocused.current = { id: session.id, row: element };
    },
    switchTarget: isSwitchTarget(session),
  });
  const doneRow = (session: Session, { child = false, project }: DoneRowPlace = {}) =>
    // sessionhub cannot stop a session that started in a terminal outside it.
    session.outside && session.state !== 'ended' ? (
      <SessionLink key={session.id} child={child} inProject={!!project} {...row(session)} />
    ) : (
      <ActionLink
        key={session.id}
        child={child}
        inProject={!!project}
        {...row(session)}
        action="stop"
        onAct={(from) => {
          refocus.current = {
            from,
            selectors: session.review ? afterReviewStop : afterStop(project),
          };
        }}
      />
    );
  const endedRow = (session: Session, inProject = false) => (
    <ActionLink
      key={session.id}
      inProject={inProject}
      {...row(session)}
      action="reopen"
      onAct={(from) => {
        const reopened = `[data-session-id="${CSS.escape(session.id)}"]`;
        const inFold = session.review ? ['[data-group="done-reviews"]'] : [];
        refocus.current = { from, selectors: [reopened, ...inFold] };
      }}
    />
  );

  return (
    <nav
      ref={nav}
      data-section="sidebar"
      className={styles.sidebar}
      style={{ width }}
      aria-label="Sessions"
    >
      <div className={styles.brand}>
        <img className={styles.logo} src={logoUrl} alt="" />
        <span className={styles.name}>sessionhub</span>
        <Notifications onOpen={onOpenNotice} />
        <button
          type="button"
          className={styles.panelButton}
          aria-label="Open the floating panel"
          title="Open the floating panel"
          onClick={() => void bridge().openPanel()}
        >
          <Icon name="panel" size={14} />
        </button>
      </div>
      <button type="button" className={styles.launch} onClick={() => onOpenLauncher('session')}>
        <Icon name="search" size={15} />
        Open a repo
        {shortcuts.label('launcher') && (
          <span className={styles.shortcut}>{shortcuts.label('launcher')}</span>
        )}
      </button>
      {!settingUp && <InstallNotice />}
      <VersionNotice onOpenRestart={onOpenRestart} />
      <div ref={zone} className={styles.zone}>
        <div
          className={styles.list}
          data-tour="sidebar-sessions"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null);
          }}
        >
          {projectsSupported && (
            <div className={styles.sectionHeader}>
              <div className={styles.section}>
                Projects <AlphaBadge small />
              </div>
              <button
                type="button"
                className={styles.add}
                aria-label="New project"
                title="New project"
                onClick={() => setCreatingProject(true)}
              >
                <Icon name="plus" size={12} />
              </button>
            </div>
          )}
          {grouped.projects.map((group) => {
            const { project, active, done, stopped } = group;
            const folded = folds.projectFolded(project.id);
            const doneFolded = folds.doneFolded(project.id);
            const stoppedFolded = folds.stoppedFolded(project.id);
            return (
              <div key={project.id} role="group" aria-label={project.name}>
                <ProjectRow
                  group={group}
                  starts={startsOf(project.id)}
                  folded={folded}
                  selected={project.id === selectedProjectId}
                  alerted={alertedProjects.has(project.id)}
                  switchTarget={
                    folded &&
                    active.some(({ session, children }) =>
                      [session, ...children].some(isSwitchTarget),
                    )
                  }
                  onOpen={(opened) => onOpenProject(opened.id)}
                  onRename={onRenameProject}
                  onDelete={onDeleteProject}
                  onToggle={() => folds.toggleProject(project.id)}
                />
                {!folded && (
                  <div className={styles.projectSessions}>
                    {active.map(({ session, children }) => (
                      <div key={session.id}>
                        <SessionLink inProject {...row(session)} />
                        {children.map((child) =>
                          awaitsClear(child) ? (
                            doneRow(child, { child: true, project })
                          ) : (
                            <SessionLink key={child.id} inProject child {...row(child)} />
                          ),
                        )}
                      </div>
                    ))}
                    {startsOf(project.id).map((start) => startRow(start, true))}
                    {done.length > 0 && (
                      <DoneGroup
                        group="done"
                        project={project}
                        sessions={done}
                        folded={doneFolded}
                        onToggle={() => folds.toggleDone(project.id)}
                        clearLabel={`Clear the done sessions of ${project.name}`}
                        clearTitle="Stop every done session of this project and move it to Stopped"
                        onClear={(from) => {
                          refocus.current = { from, selectors: afterStop(project) };
                        }}
                      >
                        {done.map((session) => doneRow(session, { project }))}
                      </DoneGroup>
                    )}
                    {stopped.length > 0 && (
                      <>
                        <GroupHeading
                          name="Stopped"
                          group="stopped"
                          project={project}
                          count={stopped.length}
                          folded={stoppedFolded}
                          onToggle={() => folds.toggleStopped(project.id)}
                          clearLabel={`Clear the stopped sessions of ${project.name}`}
                          clearTitle="Archive every stopped session of this project"
                          onClear={(button) => {
                            clearButton.current = button;
                            setClearing({ sessionIds: stopped.map(({ id }) => id), project });
                          }}
                        />
                        {!stoppedFolded && stopped.map((session) => endedRow(session, true))}
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <div className={styles.section}>Active</div>
          {activeStarts.map((start) => startRow(start))}
          {grouped.active.length === 0 && activeStarts.length === 0 && (
            <p className={styles.empty}>No sessions. Open a repo to start one.</p>
          )}
          {grouped.active.map(({ session, children }) => (
            <div key={session.id}>
              <SessionLink {...row(session)} />
              {children.map((child) =>
                awaitsClear(child) ? (
                  doneRow(child, { child: true })
                ) : (
                  <SessionLink key={child.id} child {...row(child)} />
                ),
              )}
            </div>
          ))}
          {grouped.done.length > 0 && (
            <DoneGroup
              group="done"
              sessions={grouped.done}
              folded={!showDone}
              onToggle={() => setShowDone(!showDone)}
              clearLabel="Clear the done sessions"
              clearTitle="Stop every done session and move it to Ended"
              onClear={(from) => {
                refocus.current = { from, selectors: afterStop() };
              }}
            >
              {grouped.done.map((session) => doneRow(session))}
            </DoneGroup>
          )}
          {grouped.ended.length > 0 && (
            <>
              <GroupHeading
                name="Ended"
                group="ended"
                count={grouped.ended.length}
                folded={!showEnded}
                onToggle={() => setShowEnded(!showEnded)}
                clearLabel="Clear the ended sessions"
                clearTitle="Archive every ended session"
                onClear={() => setClearing({ sessionIds: grouped.ended.map(({ id }) => id) })}
              />
              {showEnded && grouped.ended.map((session) => endedRow(session))}
            </>
          )}
          <div data-tour="sidebar-reviews" role="group" aria-label="Reviews">
            <div className={styles.sectionHeader}>
              <div className={styles.section}>Reviews</div>
              <button
                ref={startReview}
                type="button"
                data-group="start-review"
                className={styles.add}
                aria-label="Start a review"
                title="Start a review"
                onClick={() => onOpenLauncher('review')}
              >
                <Icon name="plus" size={12} />
              </button>
            </div>
            {offerReviewsTour && reviewStarts.length === 0 && noReviews && (
              <TourOffer tour="reviews" onDismiss={() => startReview.current?.focus()} />
            )}
            <ul className={styles.reviews} aria-label="Reviews">
              {reviewStarts.map((start) => (
                <li key={start.key}>{startRow(start)}</li>
              ))}
              {reviews.active.map((session) => (
                <li key={session.id}>
                  <SessionLink {...row(session)} />
                </li>
              ))}
            </ul>
            {reviews.done.length > 0 && (
              <DoneGroup
                group="done-reviews"
                sessions={reviews.done}
                folded={!showDoneReviews}
                onToggle={() => setShowDoneReviews(!showDoneReviews)}
                switchTarget={!showDoneReviews && reviews.done.some(isSwitchTarget)}
                clearLabel="Clear the done reviews"
                clearTitle="Stop every done review and move it to Stopped"
                onClear={(from) => {
                  refocus.current = { from, selectors: afterReviewStop };
                }}
              >
                {reviews.done.map((session) => doneRow(session))}
              </DoneGroup>
            )}
            {reviews.stopped.length > 0 && (
              <>
                <GroupHeading
                  name="Stopped"
                  group="stopped-reviews"
                  count={reviews.stopped.length}
                  folded={!showStoppedReviews}
                  onToggle={() => setShowStoppedReviews(!showStoppedReviews)}
                  alert={reviews.stopped.some(needsYou) && 'A stopped review needs you'}
                  switchTarget={!showStoppedReviews && reviews.stopped.some(isSwitchTarget)}
                  clearLabel="Clear the stopped reviews"
                  clearTitle="Archive every stopped review"
                  onClear={(button) => {
                    clearButton.current = button;
                    setClearing({ sessionIds: reviews.stopped.map(({ id }) => id), reviews: true });
                  }}
                />
                {showStoppedReviews && reviews.stopped.map((session) => endedRow(session))}
              </>
            )}
          </div>
        </div>
        <div className={styles.footer}>
          {restart && (
            <button
              type="button"
              className={styles.restart}
              data-safe={restart.safe}
              title="Whether a restart of the daemon cuts work off. Closing the app is always safe."
              onClick={onOpenRestart}
            >
              <Icon name="restart" />
              <span>{restartLabel(restart)}</span>
            </button>
          )}
          <button
            type="button"
            className={styles.gear}
            aria-label="Settings"
            title={
              shortcuts.label('settings') ? `Settings (${shortcuts.label('settings')})` : 'Settings'
            }
            onClick={onOpenSettings}
          >
            <Icon name="gear" />
          </button>
        </div>
      </div>
      {creatingProject && <NewProjectDialog onClose={() => setCreatingProject(false)} />}
      {clearing && (
        <ClearEndedDialog
          sessionIds={clearing.sessionIds}
          projectName={clearing.project?.name}
          reviews={clearing.reviews}
          onClose={() => {
            const { project, reviews: ofReviews } = clearing;
            if ((project || ofReviews) && clearButton.current)
              refocus.current = {
                from: clearButton.current,
                selectors: [
                  project ? projectControl('project', project) : '[data-group="start-review"]',
                ],
              };
            setClearing(null);
          }}
        />
      )}
    </nav>
  );
}
