import { createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { Notifications, ResultOf } from '@sessionhub/protocol';
import { builtInThemes, midnight } from '@sessionhub/protocol/themes';
import type { ILink, ITerminalOptions, Terminal } from '@xterm/xterm';
import type { Bridge } from '../../../shared/bridge.ts';
import type { TerminalHandle } from './TerminalPane.tsx';
import type { FileLink } from '../files/linked-file.ts';
import type { FileLinkSource } from './useFileLinks.tsx';
import { installBridge } from '../../test/bridge.ts';
import { ThemeStyles } from '../themes/ThemeStyles.tsx';

const terminals: FakeTerminal[] = [];
const fit = vi.fn();
const { Terminal: Xterm } = await vi.importActual<{ Terminal: typeof Terminal }>('@xterm/xterm');

interface FakeLinkProvider {
  provideLinks(y: number, callback: (links: ILink[] | undefined) => void): void;
}

class FakeTerminal {
  disposed = false;
  linkProviders: FakeLinkProvider[] = [];
  disposedProviders = 0;
  /** The text of each line, one character per cell. */
  lines: string[] = [];
  scrollToLine = vi.fn();
  scrollToBottom = vi.fn();
  /** The color behind each line, or none for the color of the terminal. */
  backgrounds: Array<number | undefined> = [];
  written: string[] = [];
  pasted: string[] = [];
  writesAfterDispose = 0;
  mouseTrackingMode: 'none' | 'any' = 'none';
  get modes() {
    return { ...this.xterm.modes, mouseTrackingMode: this.mouseTrackingMode };
  }
  private screenChanged = () => {};
  buffer = {
    active: {
      type: 'normal' as 'normal' | 'alternate',
      viewportY: 0,
      baseY: 0,
      cursorY: 0,
      length: 0,
      getLine: (y: number) => {
        const text = this.lines[y];
        if (text === undefined) return undefined;
        return {
          length: text.length,
          translateToString: () => text,
          getCell: (x: number) => ({
            getChars: () => text[x] ?? '',
            getWidth: () => 1,
            isBgDefault: () => this.backgrounds[y] === undefined,
            getBgColorMode: () => 0,
            getBgColor: () => this.backgrounds[y],
          }),
        };
      },
    },
    onBufferChange: (listener: () => void) => {
      this.screenChanged = listener;
    },
  };
  switchScreen(screen: 'normal' | 'alternate') {
    this.buffer.active.type = screen;
    this.screenChanged();
  }
  options: ITerminalOptions;
  constructor(options: ITerminalOptions) {
    this.options = options;
    terminals.push(this);
  }
  registerLinkProvider(provider: FakeLinkProvider) {
    this.linkProviders.push(provider);
    return { dispose: () => this.disposedProviders++ };
  }
  cols = 80;
  private resizedRows?: number;
  get rows() {
    return this.resizedRows ?? this.lines.length;
  }
  rendered = () => {};
  onRender(listener: () => void) {
    this.rendered = listener;
  }
  onWriteParsed() {
    return { dispose() {} };
  }
  loadAddon() {}
  screen = document.createElement('div');
  open(element: HTMLElement) {
    this.screen.className = 'xterm-screen';
    element.append(this.screen);
  }
  paste(text: string) {
    this.pasted.push(text);
  }
  attachCustomKeyEventHandler() {}
  readonly xterm = new Xterm();
  readonly parser = this.xterm.parser;
  readonly onData = this.xterm.onData;
  private resized = (_: { cols: number; rows: number }) => {};
  onResize(listener: typeof this.resized) {
    this.resized = listener;
  }
  focus() {}
  hasSelection() {
    return false;
  }
  resize(cols: number, rows: number) {
    this.cols = cols;
    this.resizedRows = rows;
    this.written.push(`[resize ${cols}x${rows}]`);
    this.resized({ cols, rows });
  }
  drained?: () => void;
  hold = false;
  write(data: string, callback?: () => void) {
    this.written.push(data);
    if (this.disposed) this.writesAfterDispose++;
    if (this.hold) this.drained = callback;
    else callback?.();
  }
  dispose() {
    this.disposed = true;
    this.xterm.dispose();
  }
}

vi.mock('@xterm/xterm', () => ({ Terminal: FakeTerminal }));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit = fit;
  },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

const { TerminalPane } = await import('./TerminalPane.tsx');

describe('TerminalPane', () => {
  beforeEach(() => {
    terminals.length = 0;
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  it('keeps the Codex footer below the cursor at the bottom until the screen fills', () => {
    installBridge({
      'terminals.attach': () => new Promise(() => {}),
      'terminals.detach': () => null,
    });
    render(
      <TerminalPane
        terminalId="t1"
        fontSize={13}
        scrollback={100}
        rightClick="paste"
        connectionEpoch={1}
        alignBottom="codex"
      />,
    );
    const term = terminals.at(-1)!;
    term.lines = ['prompt', 'footer', '', ''];
    term.rendered();
    expect(term.screen.style.translate).toBe('0px 50%');
    term.buffer.active.cursorY = 2;
    term.rendered();
    expect(term.screen.style.translate).toBe('0px 25%');
    term.lines[3] = 'more';
    term.rendered();
    expect(term.screen.style.translate).toBe('');
    term.lines[3] = '';
    term.switchScreen('alternate');
    term.rendered();
    expect(term.screen.style.translate).toBe('');
    term.switchScreen('normal');
    term.buffer.active.baseY = 10;
    term.rendered();
    expect(term.screen.style.translate).toBe('');
  });

  it('writes nothing into a terminal that closed before its scrollback arrived', async () => {
    let attach = (_: { buffer: string }) => {};
    installBridge({
      'terminals.attach': () => new Promise((resolve) => (attach = resolve)),
      'terminals.detach': () => null,
    });
    const { unmount } = render(
      <TerminalPane
        terminalId="t1"
        fontSize={13}
        scrollback={100}
        rightClick="paste"
        connectionEpoch={1}
      />,
    );
    unmount();
    await act(async () => attach({ buffer: 'old output' }));
    expect(terminals.at(-1)!.writesAfterDispose).toBe(0);
  });

  it('keeps its terminal when the right-click setting changes', () => {
    installBridge({
      'terminals.attach': () => new Promise(() => {}),
      'terminals.detach': () => null,
    });
    const props = { terminalId: 't1', fontSize: 13, scrollback: 100, connectionEpoch: 1 };
    const { rerender } = render(<TerminalPane {...props} rightClick="paste" />);
    const created = terminals.length;
    rerender(<TerminalPane {...props} rightClick="menu" />);
    expect(terminals.length).toBe(created);
  });

  describe('a jump to a message', () => {
    const history = { toEnd: 'END', pageUp: 'PAGE', up: 'UP', down: 'DOWN', messageMark: '❯ ' };
    const open = () => {
      const sent: string[] = [];
      installBridge({
        'terminals.attach': () => ({ buffer: '', end: 0 }),
        'terminals.detach': () => null,
        'terminals.write': ({ data }) => {
          sent.push(data);
          return null;
        },
      });
      const ref = createRef<TerminalHandle>();
      const { container } = render(
        <TerminalPane
          ref={ref}
          terminalId="t1"
          fontSize={13}
          scrollback={100}
          rightClick="paste"
          connectionEpoch={1}
        />,
      );
      const term = terminals.at(-1)!;
      term.lines = ['Welcome', '❯ Fix the restore', '', 'Done.'];
      return {
        sent,
        pane: ref.current!,
        term,
        host: container.firstElementChild!.firstElementChild!,
      };
    };

    it('reads the screen of an agent that draws on the second screen', async () => {
      const { pane, term, sent } = open();
      term.switchScreen('alternate');
      expect(await pane.jumpTo(history, 'Fix the restore', 0)).toBe('found');
      expect(sent).toEqual(['END']);
    });

    it('sends no keys to an agent that prints to the first screen', async () => {
      const { pane, sent } = open();
      expect(await pane.jumpTo(history, 'Fix the restore', 0)).toBe('missing');
      expect(sent).toEqual([]);
    });

    const codex = { ...history, messageMark: '› ', scrollback: true };

    it('scrolls to the older duplicate in normal Codex history without sending keys', async () => {
      const { pane, term, sent } = open();
      term.lines = [...Array<string>(8).fill(''), '› Fix it', '', '› Fix it', ''];
      term.buffer.active.length = term.lines.length;
      term.buffer.active.viewportY = 7;
      expect(await pane.jumpTo(codex, 'Fix it', 1)).toBe('found');
      expect(term.scrollToLine).toHaveBeenCalledWith(5);
      pane.toLatest(codex);
      expect(term.scrollToBottom).toHaveBeenCalledOnce();
      expect(sent).toEqual([]);
    });

    it('uses the absolute cursor row to exclude only the editable Codex prompt', async () => {
      const { pane, term, sent } = open();
      term.lines = [
        'Output',
        '────',
        '› Sent',
        '',
        '────',
        '› Draft',
        '  continued',
        '────',
        '  status',
      ];
      term.buffer.active.length = term.lines.length;
      term.buffer.active.baseY = 4;
      term.buffer.active.cursorY = 2;
      const controls = { ...codex, draftBelowRule: true };
      expect(await pane.jumpTo(controls, 'Sent', 0)).toBe('found');
      expect(await pane.jumpTo(controls, 'Draft continued', 0)).toBe('missing');
      expect(sent).toEqual([]);
    });

    it('keeps a prompt between output rules when the cursor is below them', async () => {
      const { pane, term } = open();
      term.lines = ['────', '› Sent', '', '────', 'Answer'];
      term.buffer.active.length = term.lines.length;
      term.buffer.active.cursorY = 4;
      expect(await pane.jumpTo({ ...codex, draftBelowRule: true }, 'Sent', 0)).toBe('found');
    });

    it('returns to the bottom when a Codex prompt has left scrollback', async () => {
      const { pane, term, sent } = open();
      term.buffer.active.length = term.lines.length;
      expect(await pane.jumpTo(codex, 'gone', 0)).toBe('missing');
      expect(term.scrollToBottom).toHaveBeenCalledOnce();
      expect(sent).toEqual([]);
    });

    it('reads where a message ends from the color behind its rows', async () => {
      const { pane, term } = open();
      term.switchScreen('alternate');
      term.lines = ['Welcome', '❯ ok', '', '  now fix it', '', 'Done.'];
      term.backgrounds = [undefined, 8, 8, 8];
      expect(await pane.jumpTo(history, 'ok\n\nnow fix it', 0)).toBe('found');
    });

    it('sends no keys to the shell once the agent ends', async () => {
      const { pane, term, sent } = open();
      term.switchScreen('alternate');
      const jump = pane.jumpTo(history, 'Not here', 0);
      term.switchScreen('normal');
      expect(await jump).toBe('stopped');
      pane.toLatest(history);
      expect(sent).toEqual(['END']);
    });

    it('stops when the owner presses a key or turns the wheel in the terminal', async () => {
      const { pane, term, sent, host } = open();
      term.switchScreen('alternate');
      for (const stop of [() => fireEvent.keyDown(host), () => fireEvent.wheel(host)]) {
        sent.length = 0;
        const jump = pane.jumpTo(history, 'Not here', 0);
        stop();
        expect(await jump).toBe('stopped');
        expect(sent).toEqual(['END']);
      }
    });

    it('stops for a newer jump', async () => {
      const { pane, term } = open();
      term.switchScreen('alternate');
      const first = pane.jumpTo(history, 'Not here', 0);
      const second = pane.jumpTo(history, 'Fix the restore', 0);
      expect(await first).toBe('stopped');
      expect(await second).toBe('found');
    });
  });

  describe('output around the attach', () => {
    let listeners: Array<(event: Notifications['terminal.data']) => void> = [];
    let exitListeners: Array<(event: Notifications['terminal.exit']) => void> = [];
    const emit = (data: string, start?: number, generation?: number) =>
      act(() =>
        listeners.forEach((listener) => listener({ terminalId: 't1', data, start, generation })),
      );
    const exit = (generation?: number) =>
      act(() =>
        exitListeners.forEach((listener) => listener({ terminalId: 't1', code: 0, generation })),
      );
    const attachWith = (read?: () => { buffer: string }, sent: string[] = []) => {
      let attach = (_: ResultOf<'terminals.attach'>) => {};
      installBridge({
        'terminals.attach': () => new Promise((resolve) => (attach = resolve)),
        'terminals.replay': read ?? (() => ({ buffer: '' })),
        'terminals.write': ({ data }) => {
          sent.push(data);
          return null;
        },
        'terminals.detach': () => null,
      });
      listeners = [];
      exitListeners = [];
      window.sessionhub!.on = ((name: string, listener: never) => {
        if (name === 'terminal.data') listeners.push(listener);
        if (name === 'terminal.exit') exitListeners.push(listener);
        return () => {};
      }) as Bridge['on'];
      render(
        <TerminalPane
          terminalId="t1"
          fontSize={13}
          scrollback={100}
          rightClick="paste"
          connectionEpoch={1}
        />,
      );
      terminals.at(-1)!.hold = !!read;
      return (reply: ResultOf<'terminals.attach'>) => act(async () => attach(reply));
    };

    it('answers a shell startup query that arrived before the first client input', async () => {
      const sent: string[] = [];
      const reply = attachWith(undefined, sent);
      const term = terminals.at(-1)!;
      vi.spyOn(term, 'write').mockImplementation((data, done) => term.xterm.write(data, done));
      await reply({ buffer: 'start\x1b[6n', replyFrom: 0, end: 9, replayStart: 0, generation: 1 });
      await vi.waitFor(() => expect(sent).toEqual(['\x1b[1;6R']));
      expect(window.sessionhub!.request).toHaveBeenCalledWith('terminals.write', {
        terminalId: 't1',
        data: '\x1b[1;6R',
        parsed: { generation: 1, end: 9 },
      });
      await emit('\x1b[6n', 9, 1);
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      expect(window.sessionhub!.request).toHaveBeenCalledWith('terminals.write', {
        terminalId: 't1',
        data: '\x1b[1;6R',
        parsed: { generation: 1, end: 13 },
      });
    });

    it('reports only parsed output when typing while a live query waits behind replay', async () => {
      const reply = attachWith(() => ({ buffer: 'more' }));
      const term = terminals.at(-1)!;
      await reply({ buffer: 'old', replayId: 'r', generation: 1, end: 27, replayStart: 20 });
      await emit('\x1b[6n', 27, 1);
      term.xterm.input('a');
      await Promise.resolve();
      expect(window.sessionhub!.request).toHaveBeenCalledWith('terminals.write', {
        terminalId: 't1',
        data: 'a',
        parsed: { generation: 1, end: 20 },
      });
      await act(async () => term.drained?.());
      term.xterm.input('b');
      await Promise.resolve();
      expect(window.sessionhub!.request).toHaveBeenCalledWith('terminals.write', {
        terminalId: 't1',
        data: 'b',
        parsed: { generation: 1, end: 23 },
      });
    });

    it('answers the query sent while detached across pages and a saved resize', async () => {
      const sent: string[] = [];
      const reply = attachWith(() => ({ buffer: '6nold\x1b[6nnew\x1b[6n' }), sent);
      const term = terminals.at(-1)!;
      vi.spyOn(term, 'write').mockImplementation((data, done) => term.xterm.write(data, done));
      await reply({
        buffer: '\x1b[',
        replayId: 'r',
        replyFrom: 11,
        sizes: [
          { offset: 0, cols: 80, rows: 24 },
          { offset: 7, cols: 90, rows: 24 },
        ],
      });
      await vi.waitFor(() => expect(sent).toEqual(['\x1b[1;7R']));
    });

    it('reports the current focus once when the restored program still tracks it', async () => {
      const sent: string[] = [];
      const reply = attachWith(undefined, sent);
      const term = terminals.at(-1)!;
      vi.spyOn(term, 'write').mockImplementation((data, done) => term.xterm.write(data, done));
      const buffer = '\x1b[?1004h\x1b[?1004l\x1b[?1004h';
      await reply({ buffer, replyFrom: buffer.length });
      await vi.waitFor(() => expect(sent).toEqual(['\x1b[O']));
    });

    it('sends the cursor and focus replies together in order at startup', async () => {
      const sent: string[] = [];
      const reply = attachWith(undefined, sent);
      const term = terminals.at(-1)!;
      vi.spyOn(term, 'write').mockImplementation((data, done) => term.xterm.write(data, done));
      await reply({ buffer: '\x1b[6n\x1b[?1004h', replyFrom: 0 });
      await vi.waitFor(() => expect(sent).toEqual(['\x1b[1;1R\x1b[O']));
    });

    it('does not send a pending cursor reply into a replacement shell', async () => {
      const sent: string[] = [];
      const reply = attachWith(undefined, sent);
      const term = terminals.at(-1)!;
      vi.spyOn(term, 'write').mockImplementation((data, done) => term.xterm.write(data, done));
      await exit(1);
      await emit('new\x1b[6n', 0, 2);
      await reply({ buffer: '\x1b[6n', generation: 1, replayStart: 0, end: 4 });
      await new Promise<void>((done) => term.xterm.write('', done));
      expect(sent).toHaveLength(1);
      expect(window.sessionhub!.request).toHaveBeenCalledWith('terminals.write', {
        terminalId: 't1',
        data: sent[0],
        parsed: { generation: 2, end: 7 },
      });
    });

    it.each(['tracking stops', 'the program exits'])(
      'drops the saved focus report when %s during replay',
      async (reason) => {
        const sent: string[] = [];
        const reply = attachWith(() => ({ buffer: 'done' }), sent);
        const term = terminals.at(-1)!;
        vi.spyOn(term, 'write').mockImplementation((data, done) => term.xterm.write(data, done));
        const buffer = '\x1b[?1004h';
        if (reason === 'the program exits') {
          await exit(1);
          await emit('new', 0, 2);
        } else await emit('\x1b[?1004l', buffer.length + 4, 1);
        await reply({ buffer, replayId: 'r', replyFrom: buffer.length + 4, generation: 1 });
        await vi.waitFor(() =>
          expect(term.write).toHaveBeenCalledWith(
            reason === 'the program exits' ? 'new' : '\x1b[?1004l',
            expect.any(Function),
          ),
        );
        await new Promise<void>((done) => term.xterm.write('', done));
        expect(sent).toEqual([]);
      },
    );

    it('restores a color set in the same command as a saved color query', async () => {
      const sent: string[] = [];
      const reply = attachWith(undefined, sent);
      const term = terminals.at(-1)!;
      const { xterm } = term;
      let foreground = '';
      xterm.parser.registerOscHandler(10, (data) => {
        foreground = data.split(';')[0]!;
        xterm.input('\x1b]11;rgb:0e0e/0e0e/1010\x1b\\', false);
        return true;
      });
      vi.spyOn(term, 'write').mockImplementation((data, done) => xterm.write(data, done));
      const buffer = '\x1b]10;#ff0000;?\x07';
      await reply({ buffer, replyFrom: buffer.length });
      await new Promise<void>((done) => xterm.write('', done));
      expect(foreground).toBe('#ff0000');
      expect(sent).toEqual([]);
    });

    it('answers only live queries and accepts typing while it replays saved output', async () => {
      const query = '\x1b]11;?\x07\x1b[6n';
      const sent: string[] = [];
      const first = '\x1b[?1004h' + query + '\x1b[6';
      const last = 'n' + query + '\x1b[?1004l';
      const reply = attachWith(() => ({ buffer: last }), sent);
      const term = terminals.at(-1)!;
      const { xterm } = term;
      // Without a browser screen xterm has no theme to answer a color query.
      const color = '\x1b]11;rgb:0e0e/0e0e/1010\x1b\\';
      xterm.parser.registerOscHandler(11, () => {
        xterm.input(color, false);
        return true;
      });
      vi.spyOn(term, 'write').mockImplementation((data, done) => xterm.write(data, done));
      await emit(query);
      await reply({ buffer: first, replyFrom: first.length + last.length, replayId: 'r' });
      xterm.input('a');
      await vi.waitFor(() => expect(sent).toEqual(['a', color + '\x1b[1;1R']));
      expect(xterm.modes.sendFocusMode).toBe(false);
    });

    it('answers live queries after a failed replay page', async () => {
      const sent: string[] = [];
      const reply = attachWith(() => {
        throw new Error('Replay expired');
      }, sent);
      const term = terminals.at(-1)!;
      vi.spyOn(term, 'write').mockImplementation((data, done) => term.xterm.write(data, done));
      await emit('live\x1b[6n');
      await reply({ buffer: '\x1b[6n', replayId: 'r', replyFrom: 8 });
      await vi.waitFor(() => expect(sent).toEqual(['\x1b[1;5R']));
    });

    it('waits for xterm to drain each page and appends only new output after replay', async () => {
      const read = vi.fn(() => ({ buffer: 'cd' }));
      const reply = attachWith(read);
      await reply({ buffer: 'ab', end: 4, replayId: 'r' });
      const term = terminals.at(-1)!;
      await emit('cdEF', 2);
      expect(read).not.toHaveBeenCalled();
      expect(term.written).toEqual(['ab']);
      await act(async () => term.drained!());
      expect(read).toHaveBeenCalledWith({ terminalId: 't1', replayId: 'r' });
      expect(term.written).toEqual(['ab', 'cd', 'EF']);
    });

    it('finishes replay when a stalled pane receives a burst of live output', async () => {
      const read = vi.fn(() => ({ buffer: 'cd' }));
      const reply = attachWith(read);
      await reply({ buffer: 'ab', end: 4, replayId: 'r' });
      const term = terminals.at(-1)!;
      const lateDrain = term.drained!;
      const burst = 'x'.repeat(256 * 1024);
      await emit(burst, 4);
      expect(term.written).toHaveLength(3);
      expect(term.written).toEqual(['ab', 'cd', burst]);
      await act(async () => lateDrain());
      expect(read).toHaveBeenCalledTimes(1);
    });

    it('keeps the end marker and the next shell in order during replay', async () => {
      const reply = attachWith(() => ({ buffer: 'cd' }));
      await reply({ buffer: 'ab', end: 4, replayId: 'r' });
      const term = terminals.at(-1)!;
      await exit();
      await emit('new', 0);
      await act(async () => term.drained!());
      expect(term.written).toEqual(['ab', 'cd', expect.stringContaining('process ended'), 'new']);
    });

    it('applies resizes in a later page at their snapshot offsets before new output', async () => {
      const reply = attachWith(() => ({ buffer: 'ernew' }));
      const term = terminals.at(-1)!;
      await reply({
        buffer: 'old',
        end: 8,
        replayId: 'r',
        generation: 2,
        sizes: [
          { offset: 0, cols: 120, rows: 32 },
          { offset: 5, cols: 80, rows: 25 },
        ],
      });
      await emit('stale', 8, 1);
      await emit('live', 8, 2);
      term.hold = false;
      await act(async () => term.drained!());
      expect(term.written).toEqual([
        '[resize 120x32]',
        'old',
        'er',
        '[resize 80x25]',
        'new',
        'live',
      ]);
    });

    it('shows output that the attached buffer already holds once', async () => {
      const reply = attachWith();
      await emit('ab', 0);
      await emit('cdEF', 2);
      await reply({ buffer: 'abcd', end: 4 });
      await emit('cd', 2);
      await emit('GH', 6);
      expect(terminals.at(-1)!.written).toEqual(['abcd', 'EF', 'GH']);
    });

    it('writes the first output of a process that restarts under the same terminal whole', async () => {
      const reply = attachWith();
      await reply({ buffer: 'old shell', end: 9 });
      await exit();
      await emit('new shell', 0);
      expect(terminals.at(-1)!.written.at(-1)).toBe('new shell');
    });

    it('keeps new shell output when the previous shell exits during attach', async () => {
      const reply = attachWith();
      await emit('old', 0, 1);
      await exit(1);
      await emit('new', 0, 2);
      await reply({ buffer: 'old', end: 3, generation: 1 });
      expect(terminals.at(-1)!.written).toEqual([
        'old',
        expect.stringContaining('process ended'),
        'new',
      ]);
    });

    it('ignores a queued exit and late output from before the attached shell started', async () => {
      const reply = attachWith();
      await emit('old shell', 0, 1);
      await exit(1);
      await emit('new', 0, 2);
      await reply({ buffer: 'new', end: 3, generation: 2 });
      await exit(1);
      await emit('new!', 0, 2);
      expect(terminals.at(-1)!.written).toEqual(['new', '!']);
    });

    it('takes the size that the output was drawn for before it writes, while it is hidden', async () => {
      const reply = attachWith();
      await emit('d', 3);
      await reply({ buffer: 'abc', end: 3, cols: 120, rows: 32 });
      expect(terminals.at(-1)!.written).toEqual(['[resize 120x32]', 'abc', 'd']);
    });

    it('draws a visible pane at the shell size before fitting it to its box', async () => {
      const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
      const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
      try {
        fit.mockImplementation(() => terminals.at(-1)!.resize(90, 25));
        const reply = attachWith();
        expect(window.sessionhub!.request).not.toHaveBeenCalledWith(
          'terminals.resize',
          expect.anything(),
        );
        await emit('d', 3);
        await reply({ buffer: 'abc', end: 3, cols: 120, rows: 32 });
        expect(terminals.at(-1)!.written).toEqual([
          '[resize 120x32]',
          'abc',
          'd',
          '[resize 90x25]',
        ]);
        expect(window.sessionhub!.request).toHaveBeenLastCalledWith('terminals.resize', {
          terminalId: 't1',
          cols: 90,
          rows: 25,
        });
      } finally {
        fit.mockReset();
        width.mockRestore();
        height.mockRestore();
      }
    });

    it.each([true, false])(
      'fits only after drawing the saved screen when initially visible is %s',
      async (visible) => {
        const width = vi
          .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
          .mockReturnValue(visible ? 800 : 0);
        const height = vi
          .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
          .mockReturnValue(visible ? 600 : 0);
        try {
          const reply = attachWith();
          const terminal = terminals.at(-1)!;
          fit.mockClear();
          let parsed: (() => void) | undefined;
          vi.spyOn(terminal, 'write').mockImplementationOnce((text, done) => {
            terminal.written.push(text);
            parsed = done;
          });
          await emit('!', 3);
          await reply({
            buffer: 'abc',
            end: 3,
            cols: 120,
            rows: 32,
            sizes: [{ offset: 0, cols: 120, rows: 32 }],
          });
          expect(terminal.written).toEqual(['[resize 120x32]', 'abc', '!']);
          expect(window.sessionhub!.request).not.toHaveBeenCalledWith(
            'terminals.resize',
            expect.anything(),
          );
          expect(fit).not.toHaveBeenCalled();
          width.mockReturnValue(800);
          height.mockReturnValue(600);
          parsed!();
          expect(fit).toHaveBeenCalledOnce();
          terminal.resize(90, 25);
          expect(window.sessionhub!.request).toHaveBeenCalledWith('terminals.resize', {
            terminalId: 't1',
            cols: 90,
            rows: 25,
          });
        } finally {
          width.mockRestore();
          height.mockRestore();
        }
      },
    );

    it('keeps the shell at the saved width when the final fit emits no resize', async () => {
      const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(980);
      const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
      try {
        const reply = attachWith();
        const terminal = terminals.at(-1)!;
        terminal.resize(140, 32);
        let parsed: (() => void) | undefined;
        vi.spyOn(terminal, 'write').mockImplementationOnce((_, done) => {
          parsed = done;
        });
        await reply({
          buffer: 'abc',
          end: 3,
          cols: 120,
          rows: 32,
          sizes: [{ offset: 0, cols: 120, rows: 32 }],
        });
        expect(window.sessionhub!.request).not.toHaveBeenCalledWith(
          'terminals.resize',
          expect.anything(),
        );
        width.mockReturnValue(840);
        fit.mockClear();
        parsed!();
        expect(fit).toHaveBeenCalledOnce();
        expect(window.sessionhub!.request).not.toHaveBeenCalledWith(
          'terminals.resize',
          expect.anything(),
        );
      } finally {
        width.mockRestore();
        height.mockRestore();
      }
    });

    it('sends a deferred size after replay even if fitting leaves the pane unchanged', async () => {
      const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(980);
      const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
      try {
        const reply = attachWith();
        const terminal = terminals.at(-1)!;
        const parse: Array<() => void> = [];
        vi.spyOn(terminal, 'write').mockImplementation((_, done) => parse.push(() => done?.()));
        await emit('!', 3);
        await reply({
          buffer: 'abc',
          end: 3,
          cols: 120,
          rows: 32,
          sizes: [{ offset: 0, cols: 120, rows: 32 }],
        });
        parse.shift()!();
        terminal.resize(140, 32);
        expect(window.sessionhub!.request).not.toHaveBeenCalledWith(
          'terminals.resize',
          expect.anything(),
        );
        parse.shift()!();
        expect(window.sessionhub!.request).toHaveBeenLastCalledWith('terminals.resize', {
          terminalId: 't1',
          cols: 140,
          rows: 32,
        });
      } finally {
        width.mockRestore();
        height.mockRestore();
      }
    });

    it('replays a width change between edits at the recorded position', async () => {
      const reply = attachWith();
      await reply({
        buffer: 'oldernew',
        end: 90,
        cols: 80,
        rows: 25,
        sizes: [
          { offset: 0, cols: 120, rows: 32 },
          { offset: 5, cols: 80, rows: 25 },
        ],
      });
      expect(terminals.at(-1)!.written).toEqual([
        '[resize 120x32]',
        'older',
        '[resize 80x25]',
        'new',
      ]);
      expect(window.sessionhub!.request).not.toHaveBeenCalledWith(
        'terminals.resize',
        expect.anything(),
      );
    });

    it.each([true, false])(
      'parses buffered redraws before fitting a hidden pane with size history %s',
      async (history) => {
        const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(0);
        const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(0);
        try {
          const reply = attachWith();
          const terminal = terminals.at(-1)!;
          const parse: Array<() => void> = [];
          const drawn: Array<[string, number]> = [];
          vi.spyOn(terminal, 'write').mockImplementation((text, done) => {
            parse.push(() => {
              drawn.push([text, terminal.rows]);
              done?.();
            });
          });
          fit.mockImplementation(() => terminal.resize(10, 3));
          const prompt = '\x1b[3;1H› prompt';
          const status = '\x1b[5;1Hworking';
          await emit(status, prompt.length);
          await reply({
            buffer: prompt,
            end: prompt.length,
            cols: 10,
            rows: 5,
            sizes: history ? [{ offset: 0, cols: 10, rows: 5 }] : undefined,
          });
          width.mockReturnValue(100);
          height.mockReturnValue(60);
          parse.shift()!();
          await emit('!', prompt.length + status.length);
          while (parse.length) parse.shift()!();
          expect(drawn).toEqual([
            [prompt, 5],
            [status, 5],
            ['!', 5],
          ]);
          expect(terminal.rows).toBe(3);
        } finally {
          fit.mockReset();
          width.mockRestore();
          height.mockRestore();
        }
      },
    );

    it('writes every output when the daemon sends no positions', async () => {
      const reply = attachWith();
      await emit('late');
      await reply({ buffer: 'early' });
      await emit('later');
      expect(terminals.at(-1)!.written).toEqual(['early', 'late', 'later']);
    });
  });

  it('hides the scrollbar while a full-screen program draws on the second screen', () => {
    installBridge({});
    const { container } = render(
      <TerminalPane
        terminalId="t1"
        fontSize={13}
        scrollback={100}
        rightClick="paste"
        connectionEpoch={1}
      />,
    );
    const marked = () => container.querySelector('[data-full-screen]') !== null;
    expect(marked()).toBe(false);
    act(() => terminals[0]!.switchScreen('alternate'));
    expect(marked()).toBe(true);
    act(() => terminals[0]!.switchScreen('normal'));
    expect(marked()).toBe(false);
  });

  describe('a right-click without a selection', () => {
    const rightClick = async (mouseTrackingMode: 'none' | 'any') => {
      installBridge({
        'terminals.attach': () => new Promise(() => {}),
        'terminals.detach': () => null,
      });
      window.sessionhub!.clipboard.readText = async () => 'copied text';
      const { container } = render(
        <TerminalPane
          terminalId="t1"
          fontSize={13}
          scrollback={100}
          rightClick="paste"
          connectionEpoch={1}
        />,
      );
      const term = terminals.at(-1)!;
      term.mouseTrackingMode = mouseTrackingMode;
      // The pane holds the host element that xterm.js opens in.
      const host = container.firstElementChild!.firstElementChild!;
      await act(async () => {
        host.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
      return term.pasted;
    };

    it('pastes the clipboard in a shell', async () => {
      expect(await rightClick('none')).toEqual(['copied text']);
    });

    it('pastes nothing while the program in the terminal tracks the mouse', async () => {
      expect(await rightClick('any')).toEqual([]);
    });
  });
});

describe('TerminalPane and the theme', () => {
  const inTheme = (id: string) => (
    <>
      <ThemeStyles theme={builtInThemes.find((theme) => theme.id === id)!} />
      <TerminalPane
        terminalId="t1"
        fontSize={13}
        scrollback={100}
        rightClick="paste"
        connectionEpoch={1}
      />
    </>
  );

  it('shows the colors of a new theme in the terminal that is open', () => {
    installBridge();
    const { rerender } = render(inTheme('midnight'));
    const term = terminals.at(-1)!;
    expect(term.options.minimumContrastRatio).toBe(1);
    expect(term.options.theme).toMatchObject({ background: midnight.base.background });
    rerender(inTheme('daylight'));
    expect(terminals.at(-1)).toBe(term);
    expect(term.options.minimumContrastRatio).toBe(4.5);
    expect(term.options.theme?.background).not.toBe(midnight.base.background);
    expect(term.options.theme?.red).toMatch(/^#/);
  });
});

describe('TerminalPane links', () => {
  const link: FileLink = { root: '/work', path: 'src/a.ts', line: 4, changed: true };
  let source: {
    find: Mock<FileLinkSource['find']>;
    findUrl: Mock<FileLinkSource['findUrl']>;
    open: Mock<FileLinkSource['open']>;
  };
  const mouse = (patch: Partial<MouseEvent> = {}) =>
    ({ clientX: 0, clientY: 0, ctrlKey: false, metaKey: false, ...patch }) as MouseEvent;
  const linksOf = (term: FakeTerminal, y: number) =>
    new Promise<ILink[] | undefined>((resolve) => term.linkProviders[0]!.provideLinks(y, resolve));

  beforeEach(() => {
    terminals.length = 0;
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    installBridge({
      'terminals.attach': () => new Promise(() => {}),
      'terminals.detach': () => null,
    });
    source = {
      find: vi.fn<FileLinkSource['find']>(async (_terminalId, text) => {
        const start = text.indexOf('src/a.ts:4');
        return start < 0 ? [] : [{ start, end: start + 10, link }];
      }),
      findUrl: vi.fn<FileLinkSource['findUrl']>(async () => link),
      open: vi.fn<FileLinkSource['open']>(),
    };
  });

  const renderPane = (fileLinks?: FileLinkSource) =>
    render(
      <TerminalPane
        terminalId="t1"
        fontSize={13}
        scrollback={100}
        rightClick="paste"
        connectionEpoch={1}
        {...(fileLinks ? { fileLinks } : {})}
      />,
    );

  it('links a path at the cells of its text, on the line that xterm.js asks for', async () => {
    renderPane(source);
    const term = terminals.at(-1)!;
    term.lines = ['first line', 'Edited src/a.ts:4 now'];
    const links = await linksOf(term, 2);
    expect(source.find).toHaveBeenCalledWith('t1', 'Edited src/a.ts:4 now');
    expect(links?.map(({ range, text }) => ({ range, text }))).toEqual([
      { range: { start: { x: 8, y: 2 }, end: { x: 17, y: 2 } }, text: 'src/a.ts:4' },
    ]);
    expect(await linksOf(term, 1)).toBeUndefined();
  });

  it('opens a link only on a click with Ctrl', async () => {
    renderPane(source);
    const term = terminals.at(-1)!;
    term.lines = ['src/a.ts:4'];
    const [found] = (await linksOf(term, 1))!;
    found!.activate(mouse(), found!.text);
    expect(source.open).not.toHaveBeenCalled();
    found!.activate(mouse({ ctrlKey: true, clientX: 30, clientY: 40 }), found!.text);
    expect(source.open).toHaveBeenCalledWith(link, { x: 30, y: 40 });
  });

  it('says how to open a link while the pointer is on it', async () => {
    renderPane(source);
    const term = terminals.at(-1)!;
    term.lines = ['src/a.ts:4'];
    const [found] = (await linksOf(term, 1))!;
    act(() => found!.hover!(mouse(), found!.text));
    expect(screen.getByRole('tooltip').textContent).toBe('Choose where to open (Ctrl+click)');
    act(() => found!.leave!(mouse(), found!.text));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('opens the file of an OSC 8 file link on a click with Ctrl', async () => {
    renderPane(source);
    const handler = terminals.at(-1)!.options.linkHandler!;
    const range = { start: { x: 1, y: 1 }, end: { x: 5, y: 1 } };
    handler.activate(mouse(), 'file:///work/src/a.ts', range);
    expect(source.findUrl).not.toHaveBeenCalled();
    await act(async () =>
      handler.activate(mouse({ ctrlKey: true }), 'file:///work/src/a.ts', range),
    );
    expect(source.findUrl).toHaveBeenCalledWith('t1', 'file:///work/src/a.ts');
    expect(source.open).toHaveBeenCalledWith(expect.any(Promise), { x: 0, y: 0 });
    expect(await vi.mocked(source.open).mock.lastCall![0]).toBe(link);
  });

  it('opens nothing when the terminal closed before the file of an OSC 8 link was found', async () => {
    const found = Promise.withResolvers<typeof link>();
    vi.mocked(source.findUrl).mockReturnValue(found.promise);
    const { unmount } = renderPane(source);
    const range = { start: { x: 1, y: 1 }, end: { x: 5, y: 1 } };
    const handler = terminals.at(-1)!.options.linkHandler!;
    handler.activate(mouse({ ctrlKey: true }), 'file:///work/src/a.ts', range);
    unmount();
    found.resolve(link);
    expect(await vi.mocked(source.open).mock.lastCall![0]).toBeNull();
  });

  it('shows no links without a source, and drops its provider when it closes', async () => {
    const { unmount } = renderPane();
    const term = terminals.at(-1)!;
    term.lines = ['src/a.ts:4'];
    expect(await linksOf(term, 1)).toBeUndefined();
    unmount();
    expect(term.disposedProviders).toBe(1);
  });
});
