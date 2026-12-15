import { Fragment, useEffect, useRef, type KeyboardEvent } from 'react';
import type { Session } from '@sessionhub/protocol';
import { request } from '../../api/bridge.ts';
import { useConfig, useTerminals } from '../../api/queries.ts';
import { useAction } from '../../api/useAction.ts';
import { Button, IconButton } from '../../components/Button.tsx';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import { useFocusZone, useZones } from '../../keys/FocusZones.tsx';
import { useShortcuts } from '../../keys/useShortcuts.ts';
import { isTextField, shellTabStep } from '../../shortcuts.ts';
import { ColumnResizer } from './ColumnResizer.tsx';
import { placeShells, selectShell, type Placement } from './placement.ts';
import { TerminalPane, type TerminalHandle, type TerminalPaneProps } from './TerminalPane.tsx';
import { equalWidths, moveHandle, usePaneWidths } from './widths.ts';
import styles from './Terminal.module.css';

type Settings = Pick<
  TerminalPaneProps,
  'fontSize' | 'scrollback' | 'rightClick' | 'connectionEpoch'
>;

/**
 * One column of shells, with a tab strip when it holds more than one. Ctrl+Page Down and
 * Ctrl+Page Up, from anywhere in the column, open the next and the previous tab and focus its
 * terminal.
 */
function ShellColumn({
  column,
  index,
  titles,
  width,
  settings,
  onSelect,
}: {
  column: Placement[number];
  index: number;
  titles: ReadonlyMap<string, string>;
  width: number;
  settings: Settings;
  onSelect: (shellId: string) => void;
}) {
  const section = useRef<HTMLElement>(null);
  const activePane = useRef<TerminalHandle>(null);
  useFocusZone({ kind: 'shell', column: index }, section, () => activePane.current?.focus());
  const shortcuts = useShortcuts();
  const close = useAction();
  // A tab that a key opened takes the focus, so it does not stay in the tab that hid.
  const focusOpenedTab = useRef(false);
  useEffect(() => {
    if (!focusOpenedTab.current) return;
    focusOpenedTab.current = false;
    activePane.current?.focus();
  }, [column.active]);
  const strip = useRef<HTMLDivElement>(null);
  const tabs = column.shells.length > 1;

  const step = (by: 1 | -1) => column.shells[column.shells.indexOf(column.active) + by];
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
      className={styles.column}
      style={{ flexGrow: width }}
      aria-label="Shell"
      data-shell
      onKeyDownCapture={onKeyDownCapture}
    >
      <header className={styles.bar}>
        {tabs ? (
          <div
            ref={strip}
            className={styles.shellTabs}
            role="tablist"
            aria-label="Shells"
            onKeyDown={onStripKeyDown}
          >
            {column.shells.map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                data-shell-tab={id}
                aria-selected={id === column.active}
                tabIndex={id === column.active ? 0 : -1}
                onClick={() => onSelect(id)}
              >
                {titles.get(id)}
              </button>
            ))}
          </div>
        ) : (
          <span>{titles.get(column.active)}</span>
        )}
        <ErrorText error={close.error} />
        <IconButton
          label="Close shell"
          data-close-shell
          aria-disabled={close.busy}
          onClick={() =>
            void close.run(() => request('terminals.close', { terminalId: column.active }))
          }
        >
          <Icon name="close" size={14} />
        </IconButton>
      </header>
      {/* A hidden tab keeps its terminal, so its screen stays. */}
      {column.shells.map((id) => (
        <div key={id} className={styles.slot} hidden={id !== column.active}>
          <TerminalPane
            ref={id === column.active ? activePane : undefined}
            terminalId={id}
            autoFocus={id === column.active}
            {...settings}
          />
        </div>
      ))}
    </section>
  );
}

const noPlacement: Placement = [];

/**
 * The agent terminal of a session, with its shells in columns beside it. The placement of the
 * shells is kept by the parent, so it stays when the session view closes; onPlacement gets
 * each new one.
 */
export function TerminalView({
  session,
  connectionEpoch,
  placement,
  onPlacement,
}: {
  session: Session;
  connectionEpoch: number;
  placement: Placement;
  onPlacement: (placement: Placement) => void;
}) {
  const listed = useTerminals(session.id).data;
  const terminals = listed ?? [];
  const config = useConfig().data;
  const action = useAction();
  const agent = terminals.find((terminal) => terminal.kind === 'agent' && terminal.alive);
  const shells = terminals.filter((terminal) => terminal.kind === 'shell' && terminal.alive);
  // Without an agent terminal, the agent zone is the notice, so the keys reach Reopen or Take over.
  const notice = useRef<HTMLDivElement>(null);
  useFocusZone(agent && !session.outside ? null : { kind: 'agent' }, notice);

  // Until the list loads, the shells keep the placement they had.
  const shown = listed
    ? placeShells(
        placement,
        shells.map((shell) => shell.id),
        config?.terminal.shellColumns ?? 2,
      )
    : noPlacement;
  useEffect(() => {
    if (listed && shown !== placement) onPlacement(shown);
  }, [listed, shown, placement, onPlacement]);
  const titles = new Map(shells.map((shell) => [shell.id, shell.title]));

  // A shell that closes with the focus in it leaves the focus on no control: it goes to the
  // next tab of its column, else to the column on its left, else to the agent terminal.
  const zones = useZones();
  const shownBefore = useRef(shown);
  useEffect(() => {
    const before = shownBefore.current;
    shownBefore.current = shown;
    if (document.activeElement && document.activeElement !== document.body) return;
    const open = new Set(shown.flatMap((column) => column.shells));
    const closed = before.findIndex((column) => column.shells.some((id) => !open.has(id)));
    if (closed === -1) return;
    for (let index = closed; index >= 0; index--) {
      const column = shown.findIndex(({ id }) => id === before[index]!.id);
      if (column !== -1) return void zones?.focusZone({ kind: 'shell', column });
    }
    zones?.focusZone({ kind: 'agent' });
  }, [shown, zones]);

  const layout = useRef<HTMLDivElement>(null);
  const [widths, setWidths] = usePaneWidths(shown.length + 1);
  const moveHandleBy = (handle: number) => (start: number[], delta: number) => {
    const total = layout.current?.clientWidth ?? 0;
    if (total > 0) setWidths(moveHandle(start, handle, delta, total));
  };
  const resetWidths = () => setWidths(equalWidths(shown.length + 1));
  const resizer = (handle: number) => (
    <ColumnResizer
      label={handle === 0 ? 'Agent terminal width' : `Shell column ${handle} width`}
      widths={widths}
      value={widths[handle]! * 100}
      onMove={moveHandleBy(handle)}
      onReset={resetWidths}
    />
  );

  const settings: Settings = {
    fontSize: config?.terminal.fontSize ?? 13,
    scrollback: config?.terminal.scrollback ?? 10000,
    rightClick: config?.terminal.rightClick ?? 'paste',
    connectionEpoch,
  };

  if (session.outside) {
    return (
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
  }

  return (
    <div ref={layout} className={styles.layout}>
      <section
        className={styles.column}
        style={{ flexGrow: shown.length > 0 ? widths[0] : 1 }}
        aria-label="Agent terminal"
      >
        <header className={styles.bar}>
          <span>{session.agent}</span>
          <span className={styles.cwd}>{session.cwd}</span>
        </header>
        {agent ? (
          <TerminalPane
            key={agent.id}
            terminalId={agent.id}
            zone={{ kind: 'agent' }}
            autoFocus
            {...settings}
          />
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
      </section>
      {shown.map((column, index) => (
        <Fragment key={column.id}>
          {resizer(index)}
          <ShellColumn
            column={column}
            index={index}
            titles={titles}
            width={widths[index + 1]!}
            settings={settings}
            onSelect={(shellId) => onPlacement(selectShell(shown, shellId))}
          />
        </Fragment>
      ))}
    </div>
  );
}
