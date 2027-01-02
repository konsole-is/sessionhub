import type { OpenGit } from '../git/target.ts';
import {
  Fragment,
  useMemo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
} from 'react';
import { claudeCommand, codexCommand, type Session } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useConfig, useGit, useOverview, useTerminals } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { useReopen } from '../../api/useReopen.ts';
import { AgentIcon } from '../../components/AgentIcon.tsx';
import { Button, IconButton } from '../../components/Button.tsx';
import { afterDialogs, dialogOrInboxOpen } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { useFocusZone, useZones } from '../../keys/FocusZones.tsx';
import { shellZone } from '../../keys/focus-map.ts';
import { useParts } from '../../keys/useParts.ts';
import { AgentRequest, useAgentRequests } from '../overview/AgentRequest.tsx';
import type { OpenProject } from '../overview/DoneCard.tsx';
import { Overview } from '../overview/Overview.tsx';
import { SharedFileContext } from '../overview/FilePage.tsx';
import type { ArtifactFocus } from '../overview/Artifacts.tsx';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import { isInOpenPopup, isTextField, shellTabStep } from '../../shortcuts.ts';
import { newerAlike, type MessageJump } from '../overview/Activity.tsx';
import { PhaseChoices, phaseLinkContext, usePhaseKeys } from '../overview/Phases.tsx';
import { PromptBar, PromptButton } from '../prompts/PromptBar.tsx';
import { SpeechControls } from '../speech/SpeechControls.tsx';
import { placeShells, selectShell, type Placement } from './placement.ts';
import { looksSame, type JumpResult } from './history-jump.ts';
import { PaneResizer } from './PaneResizer.tsx';
import { useNavigationDetail } from '../../navigation.ts';
import { nextSide, shownSide, sidesOf, type Side, type SideChoice } from './side.ts';
import {
  RepositoryChoices,
  initialRepositories,
  type RepositorySelection,
} from './Repositories.tsx';
import { SideColumn, SidePreview } from './SideColumn.tsx';
import { TerminalPane, type TerminalHandle, type TerminalPaneProps } from './TerminalPane.tsx';
import { equalSizes, moveHandle, useSavedSizes } from './sizes.ts';
import { useFileLinks } from './useFileLinks.tsx';
import styles from './Terminal.module.css';

type Settings = Pick<
  TerminalPaneProps,
  'fontSize' | 'scrollback' | 'rightClick' | 'connectionEpoch' | 'fileLinks'
>;

/** The smallest width, in pixels, that a drag or a key leaves to the agent terminal or the strip. */
const MIN_PANE_WIDTH = 160;
/** The smallest height, in pixels, that a drag or a key leaves to a shell row. */
const MIN_ROW_HEIGHT = 100;
/**
 * Where the widths of the agent terminal and the strip are saved. Not
 * `sessionhub.terminalWidths`, which holds the widths of the shell columns of older versions.
 */
const WIDTHS_KEY = 'sessionhub.shellStripWidths';
/** The saved heights of the shell rows, by the number of rows. */
const HEIGHTS_KEY = 'sessionhub.shellRowHeights';
const DEFAULT_WIDTHS = [0.6, 0.4];

/**
 * One row of shells, with a tab strip when it holds more than one. Ctrl+Page Down and
 * Ctrl+Page Up, from anywhere in the row, open the next and the previous tab and focus its
 * terminal.
 */
function ShellRow({
  row,
  index,
  titles,
  height,
  settings,
  hidden,
  onSelect,
}: {
  row: Placement[number];
  index: number;
  titles: ReadonlyMap<string, string>;
  height: number;
  settings: Settings;
  /** True while another side shows in its place: the row is no zone for the moves. */
  hidden: boolean;
  onSelect: (shellId: string) => void;
}) {
  const section = useRef<HTMLElement>(null);
  const bar = useRef<HTMLElement>(null);
  useFocusZone(hidden ? null : { kind: 'shellBar', row: index }, bar);
  const activePane = useRef<TerminalHandle>(null);
  useFocusZone(hidden ? null : { kind: 'shell', row: index }, section, () =>
    activePane.current?.focus(),
  );
  const shortcuts = useShortcuts();
  const close = useAction();
  // A tab that a key opened takes the focus, so it does not stay in the tab that hid.
  const focusOpenedTab = useRef(false);
  useEffect(() => {
    if (!focusOpenedTab.current) return;
    focusOpenedTab.current = false;
    activePane.current?.focus();
  }, [row.active]);
  const strip = useRef<HTMLDivElement>(null);
  const tabs = row.shells.length > 1;

  const step = (by: 1 | -1) => row.shells[row.shells.indexOf(row.active) + by];
  const onKeyDownCapture = (event: KeyboardEvent<HTMLElement>) => {
    const by = shellTabStep(
      {
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        isComposing: event.nativeEvent.isComposing,
        inTextField: isTextField(event.target),
      },
      shortcuts.map,
    );
    if (!by) return;
    // Like a move, the key never reaches the shell, also when no tab is there.
    event.preventDefault();
    event.stopPropagation();
    const next = step(by);
    if (!next) return;
    focusOpenedTab.current = true;
    onSelect(next);
  };
  // In the tab strip, Left and Right open the tab beside and focus it.
  const onStripKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const by = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : null;
    if (!by || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    const next = step(by);
    if (!next) return;
    onSelect(next);
    strip.current?.querySelector<HTMLElement>(`[data-shell-tab="${CSS.escape(next)}"]`)?.focus();
  };

  return (
    <section
      ref={section}
      className={styles.row}
      style={{ flexGrow: height }}
      aria-label="Shell"
      data-shell
      onKeyDownCapture={onKeyDownCapture}
    >
      <header ref={bar} className={styles.bar}>
        {tabs ? (
          <div
            ref={strip}
            className={styles.shellTabs}
            role="tablist"
            aria-label="Shells"
            onKeyDown={onStripKeyDown}
          >
            {row.shells.map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                data-shell-tab={id}
                aria-selected={id === row.active}
                tabIndex={id === row.active ? 0 : -1}
                onClick={() => onSelect(id)}
                // The arrow keys of the header zone move the focus, and the tab follows it.
                onFocus={() => onSelect(id)}
              >
                {titles.get(id)}
              </button>
            ))}
          </div>
        ) : (
          <span>{titles.get(row.active)}</span>
        )}
        <ErrorText error={close.error} />
        <IconButton
          label="Close shell"
          data-close-shell
          aria-disabled={close.busy}
          onClick={() =>
            void close.run(() => request('terminals.close', { terminalId: row.active }))
          }
        >
          <Icon name="close" size={14} />
        </IconButton>
      </header>
      {/* A hidden tab keeps its terminal, so its screen stays. */}
      {row.shells.map((id) => (
        <div key={id} className={styles.slot} hidden={id !== row.active}>
          <TerminalPane
            ref={id === row.active ? activePane : undefined}
            terminalId={id}
            autoFocus={id === row.active}
            {...settings}
          />
        </div>
      ))}
    </section>
  );
}

const noPlacement: Placement = [];

/** The last jump of the agent terminal to a message of the owner. */
interface Jump {
  terminalId: string;
  /** The last owner message inserted when the jump started. */
  ownerMessageMaxId: number | undefined;
  entryId: number;
  state: 'moving' | JumpResult;
}

/** What the window asks of the column right of the agent terminal. */
export interface SideActions {
  /** Restores the column and shows its next tab. */
  showNext(): void;
  switching: boolean;
  /** Marks the current tab on the first press. Later presses move the mark. */
  preview(backwards: boolean): void;
  /** Clears the mark. Pass true to request the marked tab and focus its contents. */
  endSwitch(commit: boolean): void;
}

/**
 * Terminal and Overview share one column to their right. The parent keeps the placement
 * of the shells and the side that the owner chose, so they stay when the session view
 * closes. onPlacement and onSide get each new one. A new prompt can select Activity in Terminal.
 * A lone end-of-turn question cannot select Activity while Artifacts shows a review marked as current.
 * When a request for artifacts is all that is left to look at, Activity gives way to their tab.
 */
export function TerminalView({
  session,
  autoFocusAgent = true,
  connectionEpoch,
  placement,
  onPlacement,
  side: choice,
  onSide,
  sideActions,
  onOpenThreads,
  onOpenGit,
  onOpenFile,
  visible = true,
  minimized = false,
  tabBarSlot,
  onMinimized,
  overviewPanel,
  onShowSession,
  onOpenProject,
  promptsOpen = false,
  onPrompts,
  onOpenPromptSettings,
}: {
  session: Session;
  autoFocusAgent?: boolean;
  connectionEpoch: number;
  placement: Placement;
  onPlacement: (placement: Placement) => void;
  /** The side that the owner chose, or null before a choice. */
  side: SideChoice | null;
  onSide: (choice: SideChoice) => void;
  sideActions?: Ref<SideActions>;
  /** Opens the Changes tab at the review threads of a pull request. */
  onOpenThreads: (prUrl: string) => void;
  /** Opens Git, optionally at an item or a specific entry. */
  onOpenGit?: OpenGit;
  /**
   * Opens a file in the Changes tab: one that a phase links to, or a changed file that a
   * path in a terminal names, at its line.
   */
  onOpenFile?: (path: string, line?: number) => void;
  /** False while another tab of the session hides the view. */
  visible?: boolean;
  minimized?: boolean;
  /** Receives the element above the main column, where the session view puts its tab row. */
  tabBarSlot?: (slot: HTMLElement | null) => void;
  onMinimized?: (value: boolean) => void;
  onShowSession?: (id: string) => void;
  onOpenProject?: OpenProject;
  /** When set, Overview takes the place of the agent terminal. */
  overviewPanel?: {
    onShowSession: (id: string) => void;
    onShowTerminal: () => void;
    onResult?: ((loaded: boolean) => void) | undefined;
    questionGroupId?: string | undefined;
  };
  /** Whether the prompt bar under the agent terminal is open. */
  promptsOpen?: boolean;
  /**
   * Opens or closes the prompt bar. A close with refocus true gives the focus back to the
   * agent terminal.
   */
  onPrompts?: (open: boolean, refocus: boolean) => void;
  /** Opens the Prompts section of Settings. */
  onOpenPromptSettings?: () => void;
}) {
  const { data: listed, error: listError, refetch: reloadTerminals } = useTerminals(session.id);
  const fileLinks = useFileLinks(session.id);
  const terminals = listed ?? [];
  const config = useConfig().data;
  const action = useAction();
  const reopening = useReopen(session.id);
  const retryWarning = useId();
  const reconnect = session.agent === 'gemini' && session.needsReopen && !!session.agentSessionId;
  const retryLabel = reconnect ? 'Reconnect' : 'Retry';
  const agent = terminals.find((terminal) => terminal.kind === 'agent' && terminal.alive);
  const shells = useMemo(
    () => listed?.filter((terminal) => terminal.kind === 'shell' && terminal.alive) ?? [],
    [listed],
  );
  // Without an agent terminal, the agent zone is the notice, so the keys reach Reopen or Take over.
  const notice = useRef<HTMLDivElement>(null);
  useFocusZone(agent && !session.outside ? null : { kind: 'agent' }, notice);
  const agentPane = useRef<TerminalHandle>(null);
  const focusOnReturn = useRef(false);
  useEffect(() => {
    if (overviewPanel || !focusOnReturn.current) return;
    focusOnReturn.current = false;
    agentPane.current?.focus();
  }, [overviewPanel]);
  const [lastJump, setLastJump] = useState<Jump | null>(null);
  const agentBar = useRef<HTMLElement>(null);
  useFocusZone({ kind: 'agentBar' }, agentBar);

  // Until the list loads, the shells keep the placement they had.
  const shown = listed
    ? placeShells(
        placement,
        shells.map((shell) => shell.id),
        config?.terminal.shellRows ?? 2,
      )
    : noPlacement;
  useEffect(() => {
    if (listed && shown !== placement) onPlacement(shown);
  }, [listed, shown, placement, onPlacement]);
  const titles = new Map(shells.map((shell) => [shell.id, shell.title]));

  const overview = useOverview(session.id);
  const git = useGit(session.id);
  const gitItems = git.data?.items;
  const gitReady = git.isSuccess && git.fetchStatus === 'idle';
  const current = overview.data?.session;
  const seen = choice?.prompts;
  const requests = useAgentRequests(overview.data, gitItems, seen);
  const hasQuestions = !!(requests.length || current?.pendingQuestions?.length);
  const prompts = useMemo(() => {
    if (!current) return seen;
    const times = new Map<string, number>();
    for (const { id, at } of current.pendingQuestions ?? []) times.set('question:' + id, at);
    const kind = current.attentionKind;
    for (const { id, at, review } of requests) {
      if (kind == null || kind === 'question' || review || id === 'review') times.set(id, at);
      else if (kind === 'permission') times.set('permission', seen?.get('permission') ?? at);
    }
    if (seen && (!gitItems || times.has('review'))) {
      for (const [id, at] of seen) {
        if (!id.startsWith('review:')) continue;
        times.delete('review');
        times.set(id, at);
      }
    }
    return times;
  }, [requests, current, gitItems, seen]);
  const phases = overview.data?.status?.phases ?? [];
  const phaseKeys = usePhaseKeys(phases);
  // A failed read of the overview counts as no phases, so the shells show as before.
  const phasesKnown = overview.isSuccess || overview.isError;
  // A project session can show its plan even before it reports phases.
  const hasPhases = phases.length > 0 || (Boolean(session.projectId) && phasesKnown);
  const allArtifacts = overview.data?.artifacts ?? [];
  const gitArtifacts = session.review
    ? []
    : allArtifacts.filter((a) => a.kind === 'pr' || a.kind === 'issue');
  const gitIds = new Set(gitArtifacts.map((a) => a.id));
  const artifacts = allArtifacts.filter((a) => !gitIds.has(a.id));
  const artifactRequest = overview.data?.artifactRequest;
  const firstRequested = artifactRequest?.artifactIds[0];
  const requestedSide =
    firstRequested !== undefined && gitIds.has(firstRequested) ? 'repositories' : 'artifacts';
  const requestedIds = artifactRequest?.artifactIds ?? [];
  // One tab can show the whole request, and no prompt waits beside it.
  const onlyArtifacts =
    requestedIds.length > 0 &&
    !hasQuestions &&
    !prompts?.size &&
    (requestedIds.every((id) => gitIds.has(id)) ||
      requestedIds.every((id) => artifacts.some((a) => a.id === id)));
  const sides = sidesOf({
    repositories: gitArtifacts.length > 0 || Boolean(!session.review && gitItems?.length),
    phases: hasPhases,
    artifacts: artifacts.length,
    shells: shells.length,
  });
  const sideShown = shownSide(choice?.side ?? null, sides);
  const reading = !!useContext(SharedFileContext)?.file;
  const asked = artifactRequest?.id;
  const reviewQuestion =
    sideShown === 'artifacts' &&
    current?.attentionKind === 'question' &&
    requests.some((request) => !request.review) &&
    artifactRequest?.canPairWithQuestion &&
    artifacts.some(({ id }) => artifactRequest.artifactIds.includes(id));
  // Until the overview loads, the request that was open before the view closed stays known.
  const opened = asked ?? choice?.request ?? null;
  const choose = useCallback(
    (side: Side) =>
      onSide({
        side,
        request: opened,
        ...(prompts?.size ? { prompts } : {}),
      }),
    [onSide, opened, prompts],
  );
  const [artifactFocus, setArtifactFocus] = useState<ArtifactFocus | null>(null);
  const [artifactId, setArtifactId] = useState<number | null>(null);
  const repositories = useState<RepositorySelection>(initialRepositories);
  const choices = useState<Map<string, boolean>>(new Map());
  const selectRepository = (next: RepositorySelection) => {
    const { filter, query } = repositories[0];
    if ((next.filter !== filter || next.query !== query) && !artifactFocus) setArtifactId(null);
    repositories[1](next);
  };
  const remember = useNavigationDetail(
    visible
      ? {
          kind: 'workspace',
          repositories: repositories[0],
          phases: [...choices[0]],
          minimized,
          side: sideShown,
          artifactId: sideShown === 'artifacts' || sideShown === 'repositories' ? artifactId : null,
        }
      : null,
    (saved) => {
      choices[1](new Map(saved.phases));
      repositories[1](saved.repositories);
      if (saved.minimized !== minimized) onMinimized?.(saved.minimized);
      if (saved.side) choose(saved.side);
      setArtifactId(saved.artifactId);
      setArtifactFocus(
        saved.artifactId === null ? null : { id: saved.artifactId, nonce: Date.now() },
      );
    },
  );
  const switchSide = (side: Side, revealRequest = false) => {
    if (revealRequest && side === 'repositories') {
      const { filter, open, past } = repositories[0];
      repositories[1]({ filter, open, past });
    }
    if (side !== sideShown) {
      remember?.();
      setArtifactId(null);
    }
    choose(side);
  };
  const showArtifact = (id: number) => {
    onMinimized?.(false);
    const destination = gitIds.has(id) ? 'repositories' : 'artifacts';
    if (minimized || sideShown !== destination || artifactId !== id) remember?.();
    setArtifactId(id);
    choose(destination);
    setArtifactFocus({ id, nonce: Date.now() });
  };
  const [marked, setMarked] = useState<Side | null>(null);
  const pendingFocus = useRef<Side | null>(null);
  if (marked && !visible) setMarked(null);
  else if (marked && !sides.includes(marked)) setMarked(sideShown);
  useImperativeHandle(sideActions, () => ({
    showNext: () => {
      onMinimized?.(false);
      if (sideShown) switchSide(nextSide(sideShown, sides));
    },
    switching: marked !== null,
    preview: (backwards) => setMarked(marked ? nextSide(marked, sides, backwards) : sideShown),
    endSwitch: (commit) => {
      setMarked(null);
      if (!commit || !marked) return;
      pendingFocus.current = marked;
      onMinimized?.(false);
      switchSide(marked);
    },
  }));
  // Restarted shells keep their original place in the list.
  const previousShells = useRef<Set<string> | null>(null);
  const pendingShell = useRef<string | undefined>(undefined);
  const zones = useZones();
  useEffect(() => {
    if (!listed) return;
    const before = previousShells.current;
    previousShells.current = new Set(shells.map(({ id }) => id));
    if (reading || minimized || !visible) {
      pendingShell.current = undefined;
      return;
    }
    const opened = before && shells.findLast(({ id }) => !before.has(id));
    if (opened) {
      // The pane mounts before the side changes. A hidden terminal cannot take focus.
      if (sideShown !== 'shells') pendingShell.current = opened.id;
      choose('shells');
    }
    if (!pendingShell.current || sideShown !== 'shells') return;
    const row = shown.findIndex(({ active }) => active === pendingShell.current);
    pendingShell.current = undefined;
    const focused = document.activeElement;
    if (row >= 0 && !dialogOrInboxOpen() && !isTextField(focused) && !isInOpenPopup(focused))
      zones?.focusZone({ kind: 'shell', row });
  }, [listed, shells, choose, minimized, reading, visible, sideShown, shown, zones]);

  const layout = useRef<HTMLDivElement>(null);
  // React sends no blur for a control that it removes, so this stays true when an answered
  // prompt takes its focused button away. It also stays true while a dialog borrows the focus.
  const sideBodyFocused = useRef(false);
  const [focusAfterDialogs, setFocusAfterDialogs] = useState(false);
  useEffect(() => {
    if (!focusAfterDialogs || minimized || !visible) return;
    return afterDialogs(() => {
      setFocusAfterDialogs(false);
      if (
        firstRequested !== undefined &&
        sideShown === requestedSide &&
        document.activeElement === document.body
      )
        setArtifactFocus({ id: firstRequested, nonce: Date.now() });
    });
  }, [focusAfterDialogs, minimized, visible, firstRequested, requestedSide, sideShown]);
  useEffect(() => {
    const target = pendingFocus.current;
    pendingFocus.current = null;
    if (!zones || !target || target !== sideShown || minimized || !visible) return;
    if (target !== 'shells') return void zones.focusZone({ kind: 'sideBody' });
    const active = zones.zoneOf(document.activeElement);
    const row =
      active?.kind === 'shell' || active?.kind === 'shellBar' ? active.row : zones.lastShellRow();
    const shell = shellZone(zones.shellRowCount(), row);
    if (shell) zones.focusZone(shell);
  }, [zones, marked, sideShown, minimized, visible]);
  useEffect(() => {
    if (!sideShown) return;
    const artifact = asked !== undefined && asked !== choice?.request;
    const previous = choice?.prompts;
    const added =
      prompts &&
      [...prompts.keys()].some((id) => {
        if (previous?.has(id))
          return !id.startsWith('review:') && previous.get(id) !== prompts.get(id);
        return !id.startsWith('review:') || !previous?.has('review');
      });
    const removed = prompts && previous && [...previous.keys()].some((id) => !prompts.has(id));
    if (!artifact && !added && !removed) return;
    if (sideShown === 'activity' && onlyArtifacts) {
      const focused = document.activeElement;
      if (
        zones?.zoneOf(focused)?.kind === 'sideBody' ||
        (sideBodyFocused.current && (focused === document.body || dialogOrInboxOpen()))
      )
        setFocusAfterDialogs(true);
      return choose(requestedSide);
    }
    const inColumn = layout.current
      ?.querySelector('[data-session-side]')
      ?.contains(document.activeElement);
    const busy = reading || minimized || marked || inColumn || (visible && dialogOrInboxOpen());
    if (!busy && artifact) choose(requestedSide);
    else if (!busy && added && visible && !overviewPanel) {
      // Git can still clear a remembered question. Wait before counting the new one as seen.
      if (reviewQuestion && !gitReady && prompts.size > 1) return;
      choose(reviewQuestion && prompts.size === 1 ? sideShown : 'activity');
    } else choose(sideShown);
  }, [
    sideShown,
    asked,
    choice,
    choose,
    minimized,
    visible,
    reading,
    marked,
    requestedSide,
    onlyArtifacts,
    reviewQuestion,
    gitReady,
    prompts,
    overviewPanel,
    zones,
  ]);

  // A shell that closes with the focus in it leaves the focus on no control: it goes to the
  // next tab of its row, else to the row above, else to the agent terminal.
  const shownBefore = useRef(shown);
  useEffect(() => {
    const before = shownBefore.current;
    shownBefore.current = shown;
    if (document.activeElement && document.activeElement !== document.body) return;
    const open = new Set(shown.flatMap((row) => row.shells));
    const closed = before.findIndex((row) => row.shells.some((id) => !open.has(id)));
    if (closed === -1) return;
    for (let index = closed; index >= 0; index--) {
      const row = shown.findIndex(({ id }) => id === before[index]!.id);
      if (row !== -1) return void zones?.focusZone({ kind: 'shell', row });
    }
    zones?.focusZone({ kind: overviewPanel ? 'panel' : 'agent' });
  }, [shown, zones, overviewPanel]);

  const inactive = useRef<HTMLDivElement>(null);
  useParts(overviewPanel ? layout : inactive);
  const strip = useRef<HTMLDivElement>(null);
  const [widths, setWidths] = useSavedSizes(WIDTHS_KEY, 2, DEFAULT_WIDTHS);
  const [heights, setHeights] = useSavedSizes(HEIGHTS_KEY, shown.length, equalSizes(shown.length));
  const moveWidth = (start: number[], delta: number) => {
    const total = layout.current?.clientWidth ?? 0;
    if (total > 0) setWidths(moveHandle(start, 0, delta, total, MIN_PANE_WIDTH));
  };
  const moveHeight = (handle: number) => (start: number[], delta: number) => {
    const total = strip.current?.clientHeight ?? 0;
    if (total > 0) setHeights(moveHandle(start, handle, delta, total, MIN_ROW_HEIGHT));
  };

  const summary = overview.data?.activitySummary;
  // A delayed message can change the number of copies to skip without changing the newest timestamp.
  const ownerMessageMaxId =
    summary?.ownerMessageMaxId ??
    summary?.latestOwnerMessageId ??
    overview.data?.activity.reduce(
      (max, entry) =>
        entry.kind === 'message' && entry.sessionId === session.id ? Math.max(max, entry.id) : max,
      0,
    );
  const jumped =
    lastJump?.terminalId === agent?.id && lastJump?.ownerMessageMaxId === ownerMessageMaxId
      ? lastJump
      : null;
  // The shell that started the agent keeps the terminal alive after the agent ends.
  const running = session.state === 'ended' || session.state === 'archived' ? undefined : agent;
  const history = running?.history;
  const overtaken =
    lastJump && lastJump.terminalId === running?.id && !jumped ? lastJump.state : null;
  useEffect(() => {
    if (!history) return;
    if (overtaken === 'moving') agentPane.current?.toLatest(history);
    if (overtaken === 'found' && history.scrollback)
      agentPane.current?.toLatest(history, 'scrollbackOnly');
  }, [overtaken, history]);
  const jump: MessageJump | undefined = history && {
    latestOwnerMessageId: summary?.latestOwnerMessageId,
    ownerMessageMaxId: summary?.ownerMessageMaxId,
    entryId: jumped && jumped.state !== 'stopped' ? jumped.entryId : null,
    missing: jumped?.state === 'missing',
    onJump: (entry, activity) => {
      const pane = agentPane.current;
      if (!pane) return;
      overviewPanel?.onShowTerminal();
      const started: Jump = {
        terminalId: running.id,
        ownerMessageMaxId,
        entryId: entry.id,
        state: 'moving',
      };
      setLastJump(started);
      void pane
        .jumpTo(history, entry.text, newerAlike(activity, entry, looksSame))
        // A later jump shows its own result.
        .then((state) => setLastJump((now) => (now === started ? { ...started, state } : now)));
    },
  };
  const toLatest = () => {
    if (history) agentPane.current?.toLatest(history);
    agentPane.current?.focus();
    setLastJump(null);
  };

  const settings: Settings = {
    fontSize: config?.terminal.fontSize ?? 13,
    scrollback: config?.terminal.scrollback ?? 10000,
    rightClick: config?.terminal.rightClick ?? 'paste',
    connectionEpoch,
    fileLinks,
  };

  const retry = agent?.geminiFailed && !!session.agentSessionId;
  const missingConversation = !session.agentSessionId &&
    (agent?.geminiFailed || session.geminiUnconfirmed) && (
      <ErrorText error="Antigravity did not report a conversation ID. Check for work still running in Antigravity before starting another session." />
    );
  const listFailure = reconnect && listError && (
    <>
      <ErrorText error={`Could not load terminals. ${listError.message}`} />
      <Button variant="primary" onClick={() => void reloadTerminals()}>
        Retry
      </Button>
    </>
  );
  const outside = session.outside && (
    <div ref={notice} className={styles.notice}>
      <p>
        This session runs in a terminal outside sessionhub. Its overview and changes stay current
        from its hooks.
      </p>
      <p>
        To move it here, exit the agent in the other terminal first. Then take it over: sessionhub
        resumes the session in a terminal that it can type comments into.
      </p>
      <Button
        variant="primary"
        aria-disabled={action.busy}
        onClick={() =>
          void action.run(() => request('sessions.takeOver', { sessionId: session.id }))
        }
      >
        Take over
      </Button>
      <ErrorText error={action.error} />
    </div>
  );
  const command = config?.agents[session.agent]?.command;
  const usesCodex =
    session.usesCodex ?? (session.agent === 'codex' || codexCommand(command ?? '').matches);
  const usesClaude = agent?.usesClaude ?? claudeCommand(command ?? session.agent).matches;

  const mainWidth = { flexGrow: minimized ? 1 : widths[0] };
  const workspace = (
    <div
      ref={layout}
      className={styles.layout}
      data-tour="session-terminal"
      onFocus={(event) => {
        sideBodyFocused.current = zones?.zoneOf(event.target)?.kind === 'sideBody';
      }}
      onBlur={() => {
        if (!dialogOrInboxOpen()) sideBodyFocused.current = false;
      }}
    >
      <div className={styles.main} style={mainWidth}>
        <div ref={tabBarSlot} />
        <section hidden={!!overviewPanel} className={styles.column} aria-label="Agent terminal">
          {outside || (
            <>
              <header ref={agentBar}>
                <div className={styles.bar}>
                  <AgentIcon agent={session.agent} command={command} />
                  <span>{session.agent}</span>
                  {agent && !session.hooksSeen && usesCodex && (
                    <span role="status">No hook events yet. Check /hooks.</span>
                  )}
                  <span className={styles.cwd}>{session.cwd}</span>
                  <span className={styles.tools}>
                    {agent && onPrompts && (
                      <PromptButton
                        open={promptsOpen}
                        onToggle={() => onPrompts(!promptsOpen, true)}
                      />
                    )}
                    <SpeechControls sessionId={session.id} microphone={!!agent} />
                  </span>
                </div>
                {agent && (listFailure || missingConversation) && (
                  <div className={styles.retry}>{listFailure || missingConversation}</div>
                )}
                {agent && !listFailure && (retry || reconnect) && (
                  <div className={styles.retry}>
                    <div>
                      {reconnect && <span>Disconnected from Antigravity.</span>}
                      <ErrorText
                        error={
                          reopening.error ??
                          (reconnect ? null : 'Antigravity exited with an error.')
                        }
                      />
                      <span id={retryWarning}>
                        {retryLabel} replaces this shell and may stop its background or suspended
                        jobs.
                      </span>
                    </div>
                    <Button
                      size="sm"
                      aria-describedby={retryWarning}
                      disabled={reopening.busy}
                      onClick={reopening.reopen}
                    >
                      {reopening.restartLabel ?? retryLabel}
                    </Button>
                  </div>
                )}
              </header>
              {agent ? (
                <div className={styles.agentArea}>
                  <TerminalPane
                    key={agent.id}
                    ref={agentPane}
                    terminalId={agent.id}
                    alignBottom={usesClaude ? 'claude' : usesCodex ? 'codex' : undefined}
                    zone={{ kind: 'agent' }}
                    autoFocus={autoFocusAgent}
                    {...settings}
                  />
                  {history && (jumped?.state === 'found' || jumped?.state === 'stopped') && (
                    <div className={styles.latest}>
                      <Button variant="primary" onClick={toLatest}>
                        Back to the latest
                      </Button>
                    </div>
                  )}
                  {promptsOpen && onPrompts && (
                    <PromptBar
                      sessionId={session.id}
                      prompts={config?.prompts ?? []}
                      onClose={(refocus) => onPrompts(false, refocus)}
                      onOpenSettings={() => onOpenPromptSettings?.()}
                    />
                  )}
                </div>
              ) : missingConversation || (reconnect && (!listed || listError)) ? (
                <div ref={notice} className={styles.notice}>
                  {missingConversation || listFailure || <p role="status">Loading terminals…</p>}
                </div>
              ) : (
                <div ref={notice} className={styles.notice}>
                  <p>
                    {reconnect
                      ? 'Disconnected from Antigravity.'
                      : session.needsReopen
                        ? 'The computer restarted since this session last ran.'
                        : 'The agent is not running.'}
                  </p>
                  <Button
                    variant="primary"
                    aria-disabled={reopening.busy}
                    onClick={reopening.reopen}
                  >
                    {reopening.restartLabel ?? (reconnect ? 'Reconnect' : 'Reopen')}
                  </Button>
                  <ErrorText error={reopening.error} />
                </div>
              )}
            </>
          )}
        </section>
        {overviewPanel && (
          <div data-section="overview" className={styles.column}>
            <Overview
              requests={requests}
              sessionId={session.id}
              onResult={overviewPanel.onResult}
              questionGroupId={overviewPanel.questionGroupId}
              onShowSession={overviewPanel.onShowSession}
              onAnswerInTerminal={() => {
                focusOnReturn.current = true;
                overviewPanel.onShowTerminal();
              }}
              onShowArtifact={showArtifact}
              {...(onOpenGit ? { onOpenGit } : {})}
              {...(onOpenFile ? { onOpenFile } : {})}
              onOpenProject={onOpenProject}
            />
          </div>
        )}
      </div>
      {sideShown && (
        <>
          {!minimized && (
            <PaneResizer
              orientation="vertical"
              label="Agent terminal width"
              handle="side"
              sizes={widths}
              value={widths[0]! * 100}
              onMove={moveWidth}
              onReset={() => setWidths(equalSizes(2))}
            />
          )}
          {marked && <SidePreview side={marked} />}
          <SideColumn
            key="panel"
            hasQuestions={hasQuestions}
            agentRequest={
              !overviewPanel &&
              overview.data &&
              !onlyArtifacts &&
              (hasQuestions || artifactRequest) ? (
                <AgentRequest
                  overview={overview.data}
                  requests={requests}
                  gitItems={gitItems}
                  onOpenGit={onOpenGit}
                  onOpenFile={onOpenFile}
                  onAnswerInTerminal={() => agentPane.current?.focus()}
                />
              ) : null
            }
            marked={marked}
            minimized={minimized}
            artifactFocus={artifactFocus}
            onArtifactFocused={() => setArtifactFocus(null)}
            session={session}
            overview={overview.data && { ...overview.data, artifacts }}
            gitItems={gitItems ?? []}
            gitArtifacts={gitArtifacts}
            onShowSession={onShowSession}
            onOpenProject={onOpenProject}
            links={phaseLinkContext(overview.data?.artifacts ?? [], gitItems ?? [], {
              sessionId: session.id,
              cwd: session.cwd,
              asked: artifactRequest,
              onOpenGitItem: onOpenGit && ((url) => onOpenGit({ url })),
              onOpenFile,
              onShowArtifact: showArtifact,
            })}
            sides={sides}
            side={sideShown}
            shellCount={shells.length}
            onSide={switchSide}
            onOpenThreads={onOpenThreads}
            visible={visible && !minimized}
            jump={jump}
            style={{ flexGrow: widths[1] }}
          >
            {shown.length > 0 && (
              <div
                ref={strip}
                className={styles.strip}
                hidden={sideShown !== 'shells'}
                role="group"
                aria-label="Shells"
              >
                {shown.map((row, index) => (
                  <Fragment key={row.id}>
                    {index > 0 && (
                      <PaneResizer
                        orientation="horizontal"
                        label={`Shell row ${index} height`}
                        handle={`row-${index}`}
                        sizes={heights}
                        value={heights[index - 1]! * 100}
                        onMove={moveHeight(index - 1)}
                        onReset={() => setHeights(equalSizes(shown.length))}
                      />
                    )}
                    <ShellRow
                      row={row}
                      index={index}
                      titles={titles}
                      height={heights[index]!}
                      settings={settings}
                      hidden={minimized || sideShown !== 'shells'}
                      onSelect={(shellId) => onPlacement(selectShell(shown, shellId))}
                    />
                  </Fragment>
                ))}
              </div>
            )}
          </SideColumn>
        </>
      )}
    </div>
  );
  return (
    <PhaseChoices value={[...choices, phaseKeys]}>
      <RepositoryChoices value={[repositories[0], selectRepository]}>{workspace}</RepositoryChoices>
    </PhaseChoices>
  );
}
