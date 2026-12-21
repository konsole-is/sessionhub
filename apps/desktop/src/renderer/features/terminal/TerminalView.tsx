import {
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
} from 'react';
import { codexCommand, type Session } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useConfig, useGit, useOverview, useTerminals } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { AgentIcon } from '../../components/AgentIcon.tsx';
import { Button, IconButton } from '../../components/Button.tsx';
import { dialogOpen } from '../../components/Dialog.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { useFocusZone, useZones } from '../../keys/FocusZones.tsx';
import { useParts } from '../../keys/useParts.ts';
import { Overview } from '../overview/Overview.tsx';
import { SharedFileContext } from '../overview/FilePage.tsx';
import type { ArtifactFocus } from '../overview/Artifacts.tsx';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import { isTextField, shellTabStep } from '../../shortcuts.ts';
import { newerAlike, type MessageJump } from '../overview/Activity.tsx';
import { PhaseChoices, phaseLinkContext } from '../overview/Phases.tsx';
import { PromptBar, PromptButton } from '../prompts/PromptBar.tsx';
import { SpeechControls } from '../speech/SpeechControls.tsx';
import { placeShells, selectShell, type Placement } from './placement.ts';
import { looksSame, type JumpResult } from './history-jump.ts';
import { PaneResizer } from './PaneResizer.tsx';
import { useNavigationDetail } from '../../navigation.ts';
import { nextSide, shownSide, sidesOf, type Side, type SideChoice } from './side.ts';
import { RepositoryChoices, type RepositorySelection } from './Repositories.tsx';
import { SideColumn } from './SideColumn.tsx';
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
  /** The newest message when the jump started. */
  lastMessage: number | undefined;
  entryId: number;
  state: 'moving' | JumpResult;
}

/** What the window asks of the column right of the agent terminal. */
export interface SideActions {
  /** Restores the column and shows its next tab. */
  showNext(): void;
}

/**
 * Terminal and Overview share one column to their right. It shows one side at a time,
 * the phases of the session, with the project plan for a session in a project, its artifacts,
 * its activity, worktrees or its shells, stacked in rows. The parent keeps the placement of the shells
 * and the side that the owner chose, so they stay when the session view closes. onPlacement
 * and onSide get each new one. A shell that opens shows the shells. A request of the agent to
 * look at artifacts opens the first requested item’s tab once. The side stays while the focus is in the column or
 * a dialog is open over it, and each tab with requested items shows a dot.
 */
export function TerminalView({
  session,
  connectionEpoch,
  placement,
  onPlacement,
  side: choice,
  onSide,
  sideActions,
  onOpenThreads,
  onOpenGitItem,
  onOpenFile,
  visible = true,
  minimized = false,
  onMinimized,
  overviewPanel,
  onShowSession,
  promptsOpen = false,
  onPrompts,
  onOpenPromptSettings,
}: {
  session: Session;
  connectionEpoch: number;
  placement: Placement;
  onPlacement: (placement: Placement) => void;
  /** The side that the owner chose, or null before a choice. */
  side: SideChoice | null;
  onSide: (choice: SideChoice) => void;
  sideActions?: Ref<SideActions>;
  /** Opens the Changes tab at the review threads of a pull request. */
  onOpenThreads: (prUrl: string) => void;
  /** Opens a pull request or an issue that a phase links to, by its URL. */
  onOpenGitItem?: (url: string) => void;
  /**
   * Opens a file in the Changes tab: one that a phase links to, or a changed file that a
   * path in a terminal names, at its line.
   */
  onOpenFile?: (path: string, line?: number) => void;
  /** False while another tab of the session hides the view. */
  visible?: boolean;
  minimized?: boolean;
  onMinimized?: (value: boolean) => void;
  onShowSession?: (id: string) => void;
  /** When set, Overview takes the place of the agent terminal. */
  overviewPanel?: {
    onShowSession: (id: string) => void;
    onShowTerminal: () => void;
    onResult?: ((loaded: boolean) => void) | undefined;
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
  const listed = useTerminals(session.id).data;
  const fileLinks = useFileLinks(session.id, onOpenFile);
  const terminals = listed ?? [];
  const config = useConfig().data;
  const action = useAction();
  const agent = terminals.find((terminal) => terminal.kind === 'agent' && terminal.alive);
  const shells = terminals.filter((terminal) => terminal.kind === 'shell' && terminal.alive);
  // Without an agent terminal, the agent zone is the notice, so the keys reach Reopen or Take over.
  const notice = useRef<HTMLDivElement>(null);
  useFocusZone(agent && !session.outside ? null : { kind: 'agent' }, notice);
  const agentPane = useRef<TerminalHandle>(null);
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
  const onOverviewResult = overviewPanel?.onResult;
  useEffect(() => {
    if (!overview.isFetching && !overview.isPending) onOverviewResult?.(overview.isSuccess);
  }, [onOverviewResult, overview.isFetching, overview.isPending, overview.isSuccess]);
  const gitItems = useGit(session.id).data?.items;
  const phases = overview.data?.status?.phases ?? [];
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
  const firstRequested = overview.data?.artifactRequest?.artifactIds[0];
  const requestedSide =
    firstRequested !== undefined && gitIds.has(firstRequested) ? 'repositories' : 'artifacts';
  const sides = sidesOf({
    repositories: gitArtifacts.length > 0 || Boolean(!session.review && gitItems?.length),
    phases: hasPhases,
    artifacts: artifacts.length,
    shells: shells.length,
  });
  const sideShown = shownSide(choice?.side ?? null, sides);
  const reading = !!useContext(SharedFileContext)?.file;
  const asked = overview.data?.artifactRequest?.id;
  // Until the overview loads, the request that was open before the view closed stays known.
  const opened = asked ?? choice?.request ?? null;
  const choose = useCallback((side: Side) => onSide({ side, request: opened }), [onSide, opened]);
  const [artifactFocus, setArtifactFocus] = useState<ArtifactFocus | null>(null);
  const [artifactId, setArtifactId] = useState<number | null>(null);
  const repositories = useState<RepositorySelection>({ filter: 'all', expanded: [] });
  const choices = useState<Map<string, boolean>>(new Map());
  const selectRepository = (next: RepositorySelection) => {
    if (next.filter !== repositories[0].filter && !artifactFocus) setArtifactId(null);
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
      const { filter, expanded } = repositories[0];
      repositories[1]({ filter, expanded });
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
  useImperativeHandle(sideActions, () => ({
    showNext: () => {
      onMinimized?.(false);
      if (sideShown) switchSide(nextSide(sideShown, sides));
    },
  }));
  // Counted from the first list, so the shells that are open when the view opens do not count.
  const shellCount = useRef<number | null>(null);
  useEffect(() => {
    if (!listed) return;
    const before = shellCount.current;
    shellCount.current = shells.length;
    if (!reading && !minimized && before !== null && shells.length > before) choose('shells');
  }, [listed, shells.length, choose, minimized, reading]);

  const layout = useRef<HTMLDivElement>(null);
  const zones = useZones();
  useEffect(() => {
    if (!sideShown || asked === undefined || asked === choice?.request) return;
    const inColumn = layout.current
      ?.querySelector('[data-session-side]')
      ?.contains(document.activeElement);
    choose(
      reading || minimized || inColumn || (visible && dialogOpen()) ? sideShown : requestedSide,
    );
  }, [sideShown, asked, choice?.request, choose, minimized, visible, reading, requestedSide]);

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

  const activity = overview.data?.activity ?? [];
  // A message to a session below this one does not move this terminal.
  const lastMessage = activity.find(
    (entry) => entry.kind === 'message' && entry.sessionId === session.id,
  )?.id;
  // A new message of the owner moves the agent to its latest text, which ends the jump.
  const jumped =
    lastJump?.terminalId === agent?.id && lastJump?.lastMessage === lastMessage ? lastJump : null;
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
    entryId: jumped && jumped.state !== 'stopped' ? jumped.entryId : null,
    missing: jumped?.state === 'missing',
    onJump: (entry) => {
      const pane = agentPane.current;
      if (!pane) return;
      overviewPanel?.onShowTerminal();
      const started: Jump = {
        terminalId: running.id,
        lastMessage,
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
    fileLinks: fileLinks.source,
  };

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
  const usesCodex =
    session.usesCodex ??
    (session.agent === 'codex' ||
      codexCommand(config?.agents[session.agent]?.command ?? '').matches);

  const mainWidth = { flexGrow: minimized ? 1 : widths[0] };
  const workspace = (
    <div ref={layout} className={styles.layout}>
      <section
        hidden={!!overviewPanel}
        className={styles.column}
        style={mainWidth}
        aria-label="Agent terminal"
      >
        {outside || (
          <>
            <header ref={agentBar} className={styles.bar}>
              <AgentIcon agent={session.agent} command={config?.agents[session.agent]?.command} />
              <span>{session.agent}</span>
              {agent && !session.hooksSeen && usesCodex && (
                <span role="status">No hook events yet. Check /hooks.</span>
              )}
              <span className={styles.cwd}>{session.cwd}</span>
              <span className={styles.tools}>
                {agent && onPrompts && (
                  <PromptButton open={promptsOpen} onToggle={() => onPrompts(!promptsOpen, true)} />
                )}
                <SpeechControls sessionId={session.id} microphone={!!agent} />
              </span>
            </header>
            {agent ? (
              <div className={styles.agentArea}>
                <TerminalPane
                  key={agent.id}
                  ref={agentPane}
                  terminalId={agent.id}
                  alignBottom={usesCodex}
                  zone={{ kind: 'agent' }}
                  autoFocus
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
            ) : (
              <div ref={notice} className={styles.notice}>
                <p>
                  {session.needsReopen
                    ? 'The computer restarted since this session last ran.'
                    : 'The agent is not running.'}
                </p>
                <Button
                  variant="primary"
                  aria-disabled={action.busy}
                  onClick={() =>
                    void action.run(() => request('sessions.reopen', { sessionId: session.id }))
                  }
                >
                  Reopen
                </Button>
                <ErrorText error={action.error} />
              </div>
            )}
          </>
        )}
      </section>
      {overviewPanel && (
        <div className={styles.column} style={mainWidth}>
          <Overview
            sessionId={session.id}
            onShowSession={overviewPanel.onShowSession}
            phasesInPanel={!minimized && sideShown === 'phases' && !session.projectId}
            onShowArtifact={showArtifact}
            {...(onOpenGitItem ? { onOpenGitItem } : {})}
            {...(onOpenFile ? { onOpenFile } : {})}
          />
        </div>
      )}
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
          <SideColumn
            key="panel"
            minimized={minimized}
            artifactFocus={artifactFocus}
            onArtifactFocused={() => setArtifactFocus(null)}
            session={session}
            overview={overview.data && { ...overview.data, artifacts }}
            gitItems={gitItems ?? []}
            gitArtifacts={gitArtifacts}
            onShowSession={onShowSession}
            links={phaseLinkContext(overview.data?.artifacts ?? [], gitItems ?? [], {
              cwd: session.cwd,
              asked: overview.data?.artifactRequest,
              onOpenGitItem,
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
      {fileLinks.dialog}
    </div>
  );
  return (
    <PhaseChoices value={choices}>
      <RepositoryChoices value={[repositories[0], selectRepository]}>{workspace}</RepositoryChoices>
    </PhaseChoices>
  );
}
