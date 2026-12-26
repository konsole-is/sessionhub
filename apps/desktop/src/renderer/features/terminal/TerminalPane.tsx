import type { Notifications, TerminalHistory, TerminalProgress } from '@sessionhub/protocol';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal, type ILink, type ILinkHandler } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { bridge, request } from '../../api/bridge.ts';
import { afterDialogs, dialogOrInboxOpen } from '../../components/Dialog.tsx';
import type { Zone } from '../../keys/focus-map.ts';
import { useFocusZone } from '../../keys/FocusZones.tsx';
import { platform } from '../../platform.ts';
import { isInOpenPopup, isTextField } from '../../shortcuts.ts';
import { token } from '../../styles/tokens.ts';
import { onThemeChange } from '../themes/ThemeStyles.tsx';
import { countCellsAsAgents } from './cell-widths.ts';
import { claudeGap } from './claude-gap.ts';
import { cellText } from './file-links.ts';
import {
  jumpToMessage,
  scrollbackSearch,
  type HistoryScreen,
  type JumpResult,
  type ScreenRow,
} from './history-jump.ts';
import { RAW_CTRL_V, terminalKeyAction } from './keymap.ts';
import { openScrollback, restoreParserState, type HistoryNotice } from './scrollback.ts';
import type { FileLink, FileLinkSource } from './useFileLinks.tsx';
import styles from './Terminal.module.css';

export interface TerminalPaneProps {
  terminalId: string;
  fontSize: number;
  scrollback: number;
  rightClick: 'paste' | 'menu';
  /** Changes when the app reconnects to the daemon, so the pane attaches again. */
  connectionEpoch: number;
  /** Focuses the terminal on open or reattach without interrupting typing, a popup or a dialog. */
  autoFocus?: boolean;
  /** Keeps short conversations at the bottom, including Claude's full-screen view. */
  alignBottom?: 'claude' | 'codex';
  /** The focus zone of the terminal, for the keys that move the focus. */
  zone?: Zone;
  /** Turns the paths that the terminal shows into links. Without it, the terminal shows no links. */
  fileLinks?: FileLinkSource;
  ref?: Ref<TerminalHandle>;
}

/** The key that a click on a link needs, so that a plain click still selects text. */
const LINK_KEY = platform === 'mac' ? 'Cmd' : 'Ctrl';
const opensLink = (event: MouseEvent) => (platform === 'mac' ? event.metaKey : event.ctrlKey);

/** What the tooltip of a link says, by where the link goes. */
export const linkTipText = (link: FileLink) =>
  `${link.changed ? 'Show in Changes' : 'Open in editor'} (${LINK_KEY}+click)`;

interface LinkTip {
  text: string;
  x: number;
  y: number;
}

/** What a parent can do with a terminal pane. */
export interface TerminalHandle {
  focus(): void;
  /**
   * Scrolls to a message as jumpToMessage does. A new jump, a key press,
   * a paste, a click or a wheel turn in the terminal stops it.
   */
  jumpTo(history: TerminalHistory, text: string, newer: number): Promise<JumpResult>;
  /** Stops a jump, and scrolls the agent to the bottom of its conversation. */
  toLatest(history: TerminalHistory, mode?: 'scrollbackOnly'): void;
}

/** How long the agent can take to start to draw, in milliseconds. */
const DRAW_START = 200;
/** How long no output comes when the agent finished a draw, in milliseconds. */
const DRAW_QUIET = 25;

function screenRow(term: Terminal, y: number): ScreenRow {
  const buffer = term.buffer.active;
  const line = buffer.getLine(y);
  const cell = line?.getCell(0);
  return {
    text: line?.translateToString(true) ?? '',
    cursor: y === buffer.baseY + buffer.cursorY,
    background:
      !cell || cell.isBgDefault() ? null : `${cell.getBgColorMode()}:${cell.getBgColor()}`,
  };
}

/** Whether an agent draws on the second screen. Once it ends, the keys reach its shell. */
const hasAgent = (term: Terminal) => term.buffer.active.type === 'alternate';

type Scrollback = ReturnType<typeof openScrollback>;

async function jumpInScrollback(
  term: Terminal,
  pages: Scrollback | null,
  history: TerminalHistory,
  text: string,
  newer: number,
  signal: AbortSignal,
): Promise<JumpResult> {
  if (!history.scrollback) return 'missing';
  let search = scrollbackSearch(history, text, newer);
  let length = term.buffer.active.length;
  let line: number | undefined;
  for (;;) {
    const { cols, rows } = term;
    line = search.scan(Array.from({ length }, (_, y) => screenRow(term, y)));
    if (line !== undefined) break;
    const result = await pages?.load();
    if (signal.aborted || hasAgent(term) || result === 'stopped') return 'stopped';
    if (typeof result !== 'number') {
      line = search.finish();
      break;
    }
    length = result;
    if (term.cols !== cols || term.rows !== rows) {
      search = scrollbackSearch(history, text, newer);
      length = term.buffer.active.length;
    }
  }
  if (line === undefined) {
    term.scrollToBottom();
    return 'missing';
  }
  if (pages) pages.show(line);
  else term.scrollToLine(line);
  return 'found';
}

/** The screen of a terminal, for a search that stops when the agent ends. */
function historyScreen(term: Terminal, terminalId: string, stop: AbortController): HistoryScreen {
  return {
    send: async (keys) => {
      if (!hasAgent(term)) {
        stop.abort();
        return [];
      }
      await new Promise<void>((resolve) => {
        const finish = () => {
          parsed.dispose();
          clearTimeout(quiet);
          clearTimeout(limit);
          resolve();
        };
        let quiet: ReturnType<typeof setTimeout> | undefined;
        const limit = setTimeout(finish, DRAW_START);
        const parsed = term.onWriteParsed(() => {
          clearTimeout(quiet);
          quiet = setTimeout(finish, DRAW_QUIET);
        });
        void request('terminals.write', { terminalId, data: keys }).catch(finish);
      });
      return Array.from({ length: term.rows }, (_, y) =>
        screenRow(term, term.buffer.active.viewportY + y),
      );
    },
  };
}

// Move the display without adding blank lines to scrollback. Both agents can draw
// a footer below the cursor.
function alignConversation(term: Terminal, host: HTMLElement, agent: 'claude' | 'codex') {
  const screen = host.querySelector<HTMLElement>('.xterm-screen');
  if (!screen) return;
  // xterm treats clicks above the shifted screen as clicks on its first row.
  term.element?.addEventListener(
    'mousedown',
    (event) => {
      if (event.clientY >= screen.getBoundingClientRect().top) return;
      event.preventDefault();
      event.stopPropagation();
      term.focus();
    },
    true,
  );
  const rows = screen.querySelector('.xterm-rows');
  let footer: Element | undefined;
  term.onRender(() => {
    const buffer = term.buffer.active;
    const layout =
      agent === 'claude' && buffer.type === 'alternate'
        ? claudeGap(term.rows, (y) => buffer.getLine(y)?.translateToString(true) ?? '')
        : undefined;
    const next = layout && rows?.children[layout.footer];
    if (footer !== next) {
      footer?.removeAttribute('data-claude-footer');
      footer = next;
      footer?.setAttribute('data-claude-footer', '');
    }
    if (layout) screen.style.setProperty('--claude-gap', `${(layout.gap * 100) / term.rows}%`);
    else if (agent === 'claude') screen.style.removeProperty('--claude-gap');
    let used = term.rows;
    if (buffer.type === 'normal' && buffer.baseY === 0) {
      while (used > buffer.cursorY + 1 && !buffer.getLine(used - 1)?.translateToString(true)) {
        used--;
      }
    }
    screen.style.translate = used < term.rows ? `0 ${((term.rows - used) * 100) / term.rows}%` : '';
  });
}

// xterm sends replies through the same channel as keystrokes. During replay the
// program that asked can be long gone, so its replies would reach the shell.
function ignoreSavedQueries({ parser }: Terminal) {
  const ignore = () => true;
  const handlers = [
    parser.registerCsiHandler({ final: 'n' }, ignore),
    parser.registerCsiHandler({ prefix: '?', final: 'n' }, ignore),
    parser.registerCsiHandler({ final: 'c' }, ignore),
    parser.registerCsiHandler({ prefix: '>', final: 'c' }, ignore),
    parser.registerCsiHandler({ intermediates: '$', final: 'p' }, ignore),
    parser.registerCsiHandler({ prefix: '?', intermediates: '$', final: 'p' }, ignore),
    parser.registerDcsHandler({ intermediates: '$', final: 'q' }, ignore),
  ];
  return () => handlers.forEach((handler) => handler.dispose());
}

const paletteNames = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const;

/** The colors of xterm.js for a terminal in `element`, from the theme of the app. */
function terminalLook(element: Element) {
  const palette = paletteNames.flatMap((name, index) => {
    const color = token(`--terminal-${index}`, element);
    return color ? [[name, color] as const] : [];
  });
  return {
    minimumContrastRatio: Number(token('--terminal-contrast', element)) || 1,
    theme: {
      background: token('--bg', element),
      foreground: token('--text', element),
      cursor: token('--terminal-cursor', element) || token('--text', element),
      selectionBackground: token('--text-selection', element),
      ...Object.fromEntries(palette),
    },
  };
}

/** One terminal of the daemon, shown with xterm.js. */
export function TerminalPane({
  terminalId,
  fontSize,
  scrollback,
  rightClick,
  connectionEpoch,
  autoFocus = false,
  alignBottom,
  zone,
  fileLinks,
  ref,
}: TerminalPaneProps) {
  const host = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  // xterm.js keeps its own focus state, so the zone focuses the terminal through its API.
  useFocusZone(zone ?? null, pane, () => terminal.current?.focus());
  const jump = useRef<AbortController | null>(null);
  const pages = useRef<Scrollback | null>(null);
  const opening = useRef<Promise<void> | null>(null);
  const [notice, setNotice] = useState<HistoryNotice>(null);
  useImperativeHandle(
    ref,
    () => ({
      focus: () => terminal.current?.focus(),
      jumpTo: async (history, text, newer) => {
        jump.current?.abort();
        const term = terminal.current;
        if (!term) return 'missing';
        const stop = (jump.current = new AbortController());
        if (opening.current && !hasAgent(term)) {
          await opening.current;
          if (stop.signal.aborted) return 'stopped';
        }
        if (!hasAgent(term))
          return jumpInScrollback(term, pages.current, history, text, newer, stop.signal);
        const screen = historyScreen(term, terminalId, stop);
        return jumpToMessage(screen, history, text, newer, stop.signal);
      },
      toLatest: (history, mode) => {
        jump.current?.abort();
        const term = terminal.current;
        if (!term) return;
        if (!hasAgent(term)) {
          if (history.scrollback) term.scrollToBottom();
          return;
        }
        if (mode === 'scrollbackOnly') return;
        void request('terminals.write', { terminalId, data: history.toEnd }).catch(() => {});
      },
    }),
    [terminalId],
  );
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
  // Read through a ref, so that a new source does not rebuild the terminal.
  const links = useRef(fileLinks);
  useEffect(() => {
    links.current = fileLinks;
  }, [fileLinks]);
  const [tip, setTip] = useState<LinkTip | null>(null);

  useEffect(() => {
    const element = host.current!;
    let disposed = false;
    const showTip = (event: MouseEvent, text: string) => {
      const box = pane.current?.getBoundingClientRect();
      if (!box || disposed) return;
      setTip({ text, x: event.clientX - box.left + 12, y: event.clientY - box.top + 16 });
    };
    const hideTip = () => setTip(null);
    let hovers = 0;
    // A link that a program marks with OSC 8. A file link opens as a path does, and a web
    // link opens in the browser.
    const linkHandler: ILinkHandler = {
      allowNonHttpProtocols: true,
      activate: (event, url) => {
        if (!opensLink(event)) return;
        if (/^https?:\/\//.test(url)) void bridge().openUrl(url);
        const source = links.current;
        if (url.startsWith('file:') && source)
          void source.findUrl(terminalId, url).then((link) => link && source.open(link));
      },
      hover: (event, url) => {
        if (/^https?:\/\//.test(url)) return showTip(event, `${url} (${LINK_KEY}+click)`);
        // The answer can come after the pointer left the link, which then shows no tooltip.
        const hover = ++hovers;
        void links.current
          ?.findUrl(terminalId, url)
          .then((link) => link && hover === hovers && showTip(event, linkTipText(link)));
      },
      leave: () => {
        hovers++;
        hideTip();
      },
    };
    const term = new Terminal({
      fontFamily: token('--font-mono', element),
      fontSize,
      scrollback,
      ...terminalLook(element),
      cursorBlink: true,
      macOptionClickForcesSelection: true,
      // The cell widths are set through an API that xterm.js marks as proposed.
      allowProposedApi: true,
      linkHandler,
    });
    countCellsAsAgents(term);
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    if (alignBottom) alignConversation(term, element, alignBottom);
    terminal.current = term;
    const linkProvider = term.registerLinkProvider({
      provideLinks(y, callback) {
        const source = links.current;
        const line = term.buffer.active.getLine(y - 1);
        if (!source || !line) return callback(undefined);
        const { text, cells } = cellText(line);
        void source.find(terminalId, text).then((found) => {
          if (disposed || found.length === 0) return callback(undefined);
          callback(
            found.map(({ start, end, link }): ILink => ({
              range: { start: { x: cells[start]! + 1, y }, end: { x: cells[end]!, y } },
              text: text.slice(start, end),
              activate: (event) => opensLink(event) && source.open(link),
              hover: (event) => showTip(event, linkTipText(link)),
              leave: hideTip,
            })),
          );
        });
      },
    });

    let parsed: TerminalProgress | undefined;
    let generation: number | undefined;
    const write = (data: string) =>
      void request('terminals.write', {
        terminalId,
        data,
        parsed: parsed?.generation === generation ? parsed : undefined,
      }).catch(() => {});
    // xterm emits replies before the write callback. Send them together so a
    // disconnect cannot acknowledge a query whose reply is still in the pane.
    let input = '';
    const flushInput = () => {
      if (input) write(input);
      input = '';
    };
    const forward = (data: string) => {
      if (!input) queueMicrotask(flushInput);
      input += data;
    };
    const recordProgress = (source: number, end: number) => {
      parsed = { generation: source, end };
      if (source === generation) flushInput();
      else input = '';
    };
    const copy = () => {
      const text = term.getSelection();
      if (text) void bridge().clipboard.writeText(text);
      term.clearSelection();
    };
    const stopJump = () => jump.current?.abort();
    const paste = async () => {
      stopJump();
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
      stopJump();
      const types = event.clipboardData?.types ?? [];
      if (types.includes('text/plain') || !types.includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
      write(RAW_CTRL_V);
    };
    element.addEventListener('paste', onPaste, true);
    const userInput = (event: KeyboardEvent | WheelEvent) => {
      stopJump();
      // At the top xterm cannot move, so another attempt emits no scroll event.
      if (!pages.current || term.buffer.active.viewportY || term.modes.mouseTrackingMode !== 'none')
        return;
      if ('deltaY' in event ? event.deltaY < 0 : event.shiftKey && event.key === 'PageUp')
        void pages.current.load();
    };
    element.addEventListener('keydown', userInput, true);
    element.addEventListener('wheel', userInput, { capture: true, passive: true });
    element.addEventListener('pointerdown', stopJump, true);
    const ready = Promise.withResolvers<void>();
    opening.current = ready.promise;
    const screenReady = () => {
      if (opening.current === ready.promise) opening.current = null;
      ready.resolve();
    };
    let older: string | undefined;
    const clearHistory = () => {
      stopJump();
      screenReady();
      older = undefined;
      pages.current?.dispose();
      pages.current = null;
      setNotice(null);
    };

    // Output that arrives before the scrollback is written waits, so it keeps its order.
    type Output = Notifications['terminal.data' | 'terminal.exit'];
    let pending: Output[] | null = [];
    let queued = 0;
    let resume: (() => void) | undefined;
    const urgent = () => queued >= 256 * 1024;
    // Where the attached scrollback ends. The main process does not keep the order of the attach
    // reply and the output events, so output that the scrollback holds can come before or after it.
    let attachedEnd: number | undefined;
    let unparsed = 0;
    // Resizing the shell while the daemon serializes a snapshot would mix
    // redraws at the new size with output drawn for the saved size.
    const restoringScreen = () => pending !== null || unparsed > 0;
    const writeOutput = (data: string, parsed?: () => void) => {
      if (!restoringScreen()) return term.write(data, parsed);
      unparsed++;
      term.write(data, () => {
        parsed?.();
        unparsed--;
        finishRestore();
      });
    };
    const show = (event: Output) => {
      if (event.generation !== undefined) {
        if (generation !== undefined && event.generation < generation) return;
        if (event.generation !== generation) {
          clearHistory();
          attachedEnd = undefined;
        }
        generation = event.generation;
      }
      if ('code' in event) {
        clearHistory();
        writeOutput('\r\n\x1b[2m[the process ended]\x1b[0m\r\n');
        // A shell that reopens keeps the terminal id, and its output counts from 0 again.
        attachedEnd = undefined;
        if (generation !== undefined) generation++;
        return;
      }
      const { data, start, generation: source } = event;
      if (start === undefined) return writeOutput(data);
      const end = start + data.length;
      if (attachedEnd !== undefined && end <= attachedEnd) return;
      const output =
        attachedEnd !== undefined && start < attachedEnd ? data.slice(attachedEnd - start) : data;
      writeOutput(output, () => {
        if (source !== undefined) recordProgress(source, end);
      });
    };
    const receive = (event: Output) => {
      if (event.terminalId !== terminalId) return;
      if (!pending) return show(event);
      pending.push(event);
      queued += 64 + ('data' in event ? event.data.length : 0);
      // A background xterm can stall. Finish fetching history before live output piles up.
      if (urgent()) resume?.();
    };
    const offData = bridge().on('terminal.data', receive);
    const offExit = bridge().on('terminal.exit', receive);
    let shellSize: { cols: number; rows: number } | undefined;
    const resizeShell = ({ cols, rows }: { cols: number; rows: number }) => {
      if (restoringScreen()) return;
      shellSize = { cols, rows };
      void request('terminals.resize', { terminalId, cols, rows }).catch(() => {});
    };
    const fitPane = () => {
      if (disposed || restoringScreen() || !element.clientWidth || !element.clientHeight) return;
      if (pages.current) pages.current.fit(() => fit.fit());
      else fit.fit();
      // Fitting emits no resize when xterm already fits, even if the PTY differs.
      if (shellSize?.cols !== term.cols || shellSize.rows !== term.rows) resizeShell(term);
    };
    let currentReplay: string | undefined;
    let resumeReplies: (() => void) | undefined;
    let replayGeneration: number | undefined;
    let focusReport: string | undefined;
    let themeReplies: string[] | undefined;
    const finishRestore = () => {
      if (disposed || restoringScreen()) return;
      if (focusReport && generation === replayGeneration && term.modes.sendFocusMode)
        forward(focusReport);
      focusReport = undefined;
      screenReady();
      fitPane();
    };
    const cancelReplay = () => {
      if (currentReplay) {
        void request('terminals.replay', {
          terminalId,
          replayId: currentReplay,
          cancel: true,
        }).catch(() => {});
        currentReplay = undefined;
      }
    };
    const flush = () => {
      if (disposed) return;
      for (const event of pending ?? []) show(event);
      pending = null;
      finishRestore();
    };
    void request('terminals.attach', { terminalId, paged: true, latest: true })
      .then((snapshot) => {
        const {
          buffer,
          end,
          generation: attachedGeneration,
          cols,
          rows,
          sizes,
          replayId,
          replyFrom = 0,
          replayStart,
        } = snapshot;
        currentReplay = replayId;
        if (disposed) return cancelReplay();
        attachedEnd = end;
        generation = attachedGeneration;
        shellSize = cols && rows ? { cols, rows } : undefined;
        // A hidden pane cannot measure its box. Wrapping at xterm's default
        // 80x24 can corrupt partial redraws even after the pane becomes visible.
        const first = sizes?.[0] ?? shellSize;
        if (first) {
          // Buffered redraws still target the old PTY size. Fitting early can
          // clamp a footer redraw onto the prompt when the pane gets shorter.
          term.resize(first.cols, first.rows);
        } else if (element.clientWidth && element.clientHeight) fit.fit();
        // A snapshot can exceed the pane's scrollback limit. After a trim, a wider
        // pane has room again but the older page no longer joins the first row.
        const snapshotStart = snapshot.older ? term.registerMarker(0) : undefined;
        let position = 0;
        let resize = 1;
        const progress = (offset: number) => {
          if (attachedGeneration !== undefined && replayStart !== undefined)
            recordProgress(attachedGeneration, replayStart + offset);
        };
        progress(0);
        replayGeneration = attachedGeneration;
        if (snapshot.pendingReplies) themeReplies = [];
        if (replyFrom > 0) resumeReplies = ignoreSavedQueries(term);
        const answerQueries = () => {
          resumeReplies?.();
          resumeReplies = undefined;
        };
        const finishReplay = (last: string) => {
          if (disposed) return;
          older = snapshot.older;
          if (!last && !position && !older && !pending?.length) screenReady();
          // xterm parses writes in order, even when live output is already queued.
          writeOutput(last, () => {
            if (disposed) return;
            restoreParserState(term, snapshot);
            if (older && snapshotStart) {
              pages.current = openScrollback(term, terminalId, older, snapshotStart, setNotice);
              older = undefined;
            } else snapshotStart?.dispose();
            if (snapshot.pendingReplies && end !== undefined && attachedGeneration !== undefined) {
              const replies = snapshot.pendingReplies.map(
                (reply) => reply ?? themeReplies?.shift(),
              );
              themeReplies = undefined;
              if (generation === attachedGeneration) input += replies.join('');
              recordProgress(attachedGeneration, end);
            } else progress(position);
            answerQueries();
          });
          flush();
        };
        const page = (data: string, id?: string) => {
          currentReplay = id;
          if (disposed) return cancelReplay();
          let start = 0;
          while (true) {
            const size = sizes?.[resize];
            const boundary = replyFrom > position + start ? replyFrom : Infinity;
            const next = Math.min(size?.offset ?? Infinity, boundary);
            if (next > position + data.length) break;
            const offset = next - position;
            if (size && size.offset === next) resize++;
            term.write(data.slice(start, offset), () => {
              progress(next);
              if (next === boundary) answerQueries();
              if (!disposed && size?.offset === next) term.resize(size.cols, size.rows);
            });
            start = offset;
          }
          position += data.length;
          if (!id) return finishReplay(data.slice(start));
          const readNext = () => {
            if (disposed || resume !== readNext) return;
            resume = undefined;
            void request('terminals.replay', { terminalId, replayId: id })
              .then((next) => page(next.buffer, next.replayId))
              .catch(() => {
                cancelReplay();
                finishReplay('');
              });
          };
          resume = readNext;
          const pageEnd = position;
          term.write(data.slice(start), () => {
            progress(pageEnd);
            readNext();
          });
          if (urgent()) readNext();
        };
        page(buffer, replayId);
      })
      .catch(flush);

    // On the second screen, where a full-screen program such as Claude Code draws, the
    // terminal still offers a scrollbar over the history of the first screen. A drag there
    // shows old output behind the program, until its next redraw jumps back.
    const markScreen = () =>
      element.toggleAttribute('data-full-screen', term.buffer.active.type === 'alternate');
    term.buffer.onBufferChange(markScreen);
    markScreen();
    term.onData((data) => {
      // Restoring focus tracking also makes xterm report its current focus.
      if (data === '\x1b[I' || data === '\x1b[O') {
        focusReport = resumeReplies || themeReplies ? data : undefined;
        if (focusReport) return;
      }
      // One OSC command can both change a color and ask for another.
      if (
        (resumeReplies || themeReplies) &&
        data.startsWith('\x1b]') &&
        data.includes(';rgb:') &&
        data.endsWith('\x1b\\')
      ) {
        themeReplies?.push(data);
        return;
      }
      forward(data);
    });
    term.onResize(resizeShell);
    const observer = new ResizeObserver(fitPane);
    observer.observe(element);
    const stopFollowing = onThemeChange(() => {
      Object.assign(term.options, terminalLook(element));
      const font = token('--font-mono', element);
      if (term.options.fontFamily === font) return;
      term.options.fontFamily = font;
      // Another font has cells of another size, and the pane keeps its own size.
      fitPane();
    });
    const active = document.activeElement;
    let cancelFocus: (() => void) | undefined;
    if (focusOnOpen.current) {
      if (dialogOrInboxOpen()) {
        cancelFocus = afterDialogs(() => {
          if (focusOnOpen.current && document.activeElement === document.body) term.focus();
        });
      } else if (!isTextField(active) && !isInOpenPopup(active)) {
        term.focus();
      }
    }

    return () => {
      cancelFocus?.();
      stopFollowing();
      disposed = true;
      clearHistory();
      setTip(null);
      linkProvider.dispose();
      observer.disconnect();
      element.removeEventListener('contextmenu', onContextMenu);
      element.removeEventListener('paste', onPaste, true);
      element.removeEventListener('keydown', userInput, true);
      element.removeEventListener('wheel', userInput, true);
      element.removeEventListener('pointerdown', stopJump, true);
      offData();
      offExit();
      cancelReplay();
      void request('terminals.detach', { terminalId }).catch(() => {});
      terminal.current = null;
      term.dispose();
    };
  }, [terminalId, fontSize, scrollback, connectionEpoch, alignBottom]);

  return (
    <div ref={pane} className={styles.pane}>
      <div ref={host} className={styles.host} />
      {notice && (
        <div role="status" className={styles.linkTip} style={{ top: 0, right: 0 }}>
          {notice === 'expired'
            ? 'Start of available history'
            : 'Could not load history. Scroll up to retry.'}
        </div>
      )}
      {tip && (
        <div
          data-section="dialogs"
          className={styles.linkTip}
          role="tooltip"
          style={{ left: tip.x, top: tip.y }}
        >
          {tip.text}
        </div>
      )}
    </div>
  );
}
