import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { bridge, request } from '../../api/bridge.ts';
import type { Zone } from '../../keys/focus-map.ts';
import { useFocusZone } from '../../keys/FocusZones.tsx';
import { platform } from '../../platform.ts';
import { token } from '../../styles/tokens.ts';
import { RAW_CTRL_V, terminalKeyAction } from './keymap.ts';
import styles from './Terminal.module.css';

export interface TerminalPaneProps {
  terminalId: string;
  fontSize: number;
  scrollback: number;
  rightClick: 'paste' | 'menu';
  /** Changes when the app reconnects to the daemon, so the pane attaches again. */
  connectionEpoch: number;
  /** Focuses the terminal when it opens, and when it opens again on a new setting. */
  autoFocus?: boolean;
  /** The focus zone of the terminal, for the keys that move the focus. */
  zone?: Zone;
  ref?: Ref<TerminalHandle>;
}

/** What a parent can do with a terminal pane. */
export interface TerminalHandle {
  focus(): void;
}

/** One terminal of the daemon, shown with xterm.js. */
export function TerminalPane({
  terminalId,
  fontSize,
  scrollback,
  rightClick,
  connectionEpoch,
  autoFocus = false,
  zone,
  ref,
}: TerminalPaneProps) {
  const host = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  // xterm.js keeps its own focus state, so the zone focuses the terminal through its API.
  useFocusZone(zone ?? null, pane, () => terminal.current?.focus());
  useImperativeHandle(ref, () => ({ focus: () => terminal.current?.focus() }), []);
  // Read through a ref, so that a shell tab that hides or shows keeps its terminal.
  const focusOnOpen = useRef(autoFocus);
  useEffect(() => {
    focusOnOpen.current = autoFocus;
  }, [autoFocus]);
  // Read through a ref, so that a new setting does not rebuild the terminal.
  const rightClickSetting = useRef(rightClick);
  useEffect(() => {
    rightClickSetting.current = rightClick;
  }, [rightClick]);

  useEffect(() => {
    const element = host.current!;
    const term = new Terminal({
      fontFamily: token('--font-mono'),
      fontSize,
      scrollback,
      theme: {
        background: token('--bg'),
        foreground: token('--text'),
        cursor: token('--text'),
        selectionBackground: token('--text-selection'),
      },
      cursorBlink: true,
    });
    let disposed = false;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    terminal.current = term;

    const write = (data: string) =>
      void request('terminals.write', { terminalId, data }).catch(() => {});
    const copy = () => {
      const text = term.getSelection();
      if (text) void bridge().clipboard.writeText(text);
      term.clearSelection();
    };
    const paste = async () => {
      if (await bridge().clipboard.hasOnlyImage()) write(RAW_CTRL_V);
      else {
        const text = await bridge().clipboard.readText();
        if (!disposed) term.paste(text);
      }
    };

    term.attachCustomKeyEventHandler((event) => {
      const action = terminalKeyAction(event, term.hasSelection(), platform);
      if (action.kind === 'default') return true;
      if (event.type === 'keydown') {
        event.preventDefault();
        if (action.kind === 'send') write(action.data);
        else if (action.kind === 'copy') copy();
        else void paste();
      }
      return false;
    });
    // A program that tracks the mouse, such as Claude Code, selects text itself, so xterm.js
    // has no selection after a drag. A right-click there must not paste the selected text back.
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      if (term.hasSelection()) copy();
      else if (rightClickSetting.current === 'paste' && term.modes.mouseTrackingMode === 'none')
        void paste();
    };
    element.addEventListener('contextmenu', onContextMenu);
    // A paste from the Edit menu (Command+V on macOS) with only an image on the clipboard
    // sends Ctrl+V, so the agent reads the image itself.
    const onPaste = (event: ClipboardEvent) => {
      const types = event.clipboardData?.types ?? [];
      if (types.includes('text/plain') || !types.includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
      write(RAW_CTRL_V);
    };
    element.addEventListener('paste', onPaste, true);

    // Output that arrives before the scrollback is written waits, so it keeps its order.
    let pending: Array<{ data: string; start?: number }> | null = [];
    // Where the attached scrollback ends. The main process does not keep the order of the attach
    // reply and the output events, so output that the scrollback holds can come before or after it.
    let attachedEnd: number | undefined;
    const show = ({ data, start }: { data: string; start?: number }) => {
      if (attachedEnd === undefined || start === undefined) return term.write(data);
      if (start + data.length <= attachedEnd) return;
      term.write(start < attachedEnd ? data.slice(attachedEnd - start) : data);
    };
    const offData = bridge().on('terminal.data', (event) => {
      if (event.terminalId !== terminalId) return;
      if (pending) pending.push(event);
      else show(event);
    });
    const offExit = bridge().on('terminal.exit', (event) => {
      if (event.terminalId !== terminalId) return;
      term.write('\r\n\x1b[2m[the process ended]\x1b[0m\r\n');
      // A shell that reopens keeps the terminal id, and its output counts from 0 again.
      attachedEnd = undefined;
    });
    void request('terminals.attach', { terminalId })
      .then(({ buffer, end, cols, rows }) => {
        if (disposed) return;
        // A hidden pane cannot measure its box, so it would draw the output at the default
        // 80x24 while the program drew it for the size of the pseudo-terminal. Wrapped lines
        // then break the program's redraws, and the damage stays after the pane shows.
        const measurable = element.clientWidth > 0 && element.clientHeight > 0;
        if (!measurable && cols && rows) term.resize(cols, rows);
        attachedEnd = end;
        term.write(buffer);
        for (const event of pending ?? []) show(event);
        pending = null;
      })
      .catch(() => (pending = null));

    // On the second screen, where a full-screen program such as Claude Code draws, the
    // terminal still offers a scrollbar over the history of the first screen. A drag there
    // shows old output behind the program, until its next redraw jumps back.
    const markScreen = () =>
      element.toggleAttribute('data-full-screen', term.buffer.active.type === 'alternate');
    term.buffer.onBufferChange(markScreen);
    markScreen();
    term.onData(write);
    term.onResize(
      ({ cols, rows }) =>
        void request('terminals.resize', { terminalId, cols, rows }).catch(() => {}),
    );
    const observer = new ResizeObserver(() => {
      if (element.clientWidth > 0 && element.clientHeight > 0) fit.fit();
    });
    observer.observe(element);
    fit.fit();
    if (focusOnOpen.current) term.focus();

    return () => {
      disposed = true;
      observer.disconnect();
      element.removeEventListener('contextmenu', onContextMenu);
      element.removeEventListener('paste', onPaste, true);
      offData();
      offExit();
      void request('terminals.detach', { terminalId }).catch(() => {});
      terminal.current = null;
      term.dispose();
    };
  }, [terminalId, fontSize, scrollback, connectionEpoch]);

  return (
    <div ref={pane} className={styles.pane}>
      <div ref={host} className={styles.host} />
    </div>
  );
}
