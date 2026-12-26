import type { Notifications, ResultOf } from '@sessionhub/protocol';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Terminal } from '@xterm/xterm';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bridge } from '../../../shared/bridge.ts';
import { installBridge } from '../../test/bridge.ts';
import { TerminalPane, type TerminalHandle } from './TerminalPane.tsx';

type Page = ResultOf<'terminals.older'>;
const history = {
  toEnd: 'END',
  pageUp: 'PAGE',
  up: 'UP',
  down: 'DOWN',
  messageMark: '› ',
  scrollback: true,
};
const launch = {
  ...history,
  launchTask: { instructions: 'Rules', task: '  Task:', pageDown: 'DOWN' },
};
const props = {
  terminalId: 't1',
  fontSize: 13,
  scrollback: 100,
  rightClick: 'paste',
  connectionEpoch: 1,
} as const;

const text = (term: Terminal, y: number) => term.buffer.normal.getLine(y)?.translateToString(true);
const write = (term: Terminal, data: string) =>
  new Promise<void>((resolve) => term.write(data, resolve));

async function open(
  older: (params: { before: string }) => Page | Promise<Page>,
  buffer = '› Repeat\r\n\r\nlive\r\nprompt',
  scrollback = 100,
  precedingJoinState?: number,
  shiftCharset?: string,
) {
  const { request } = installBridge({
    'terminals.attach': () => ({
      buffer,
      cols: 12,
      rows: 2,
      generation: 1,
      end: buffer.length,
      older: 'first',
      precedingJoinState,
      shiftCharset,
    }),
    'terminals.older': older,
    'terminals.write': () => null,
    'terminals.resize': () => null,
    'terminals.detach': () => null,
  });
  let emit = (_: Notifications['terminal.data']) => {};
  window.sessionhub!.on = ((name: string, listener: never) => {
    if (name === 'terminal.data') emit = listener;
    return () => {};
  }) as Bridge['on'];
  const opened = vi.spyOn(Terminal.prototype, 'open');
  const ref = createRef<TerminalHandle>();
  const { rerender } = render(<TerminalPane {...props} ref={ref} scrollback={scrollback} />);
  const term = opened.mock.instances[0] as Terminal;
  await waitFor(() => expect(term.buffer.normal.baseY).toBe(2));
  const live = async (data: string, generation = 1) => {
    emit({ terminalId: 't1', data, generation });
    await write(term, '');
  };
  const reads = () => request.mock.calls.filter(([name]) => name === 'terminals.older');
  return { rerender, request, reads, term, pane: ref.current!, live };
}

describe('terminal history on demand', () => {
  let fit: () => void;
  function fitTo(term: Terminal, width: number, height: number) {
    const host = term.element!.parentElement!;
    Object.defineProperties(host, {
      clientHeight: { value: height, configurable: true },
      clientWidth: { value: width, configurable: true },
    });
    host.style.width = width + 'px';
    host.style.height = height + 'px';
    term.element!.style.padding = '0px';
    act(() => fit());
  }

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          fit = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.stubGlobal('matchMedia', () => ({ addListener() {}, removeListener() {} }));
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(256);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(16);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('asks for the latest screen without fetching older rows on open or live output', async () => {
    const { request, term, live } = await open(() => ({ cols: 12, rows: 1, buffer: 'old' }));
    await live('!\r\nnext');
    expect(text(term, 4)).toBe('next');
    expect(request.mock.calls).toEqual([
      ['terminals.attach', { terminalId: 't1', paged: true, latest: true }],
    ]);
  });

  it('holds the viewport, selection and markers during a single read and concurrent output', async () => {
    const page = Promise.withResolvers<Page>();
    const { reads, term, live } = await open(() => page.promise);
    const marker = term.registerMarker()!;
    term.scrollToTop();
    expect(term.buffer.normal.viewportY).toBe(0);
    term.select(2, 0, 6);
    fireEvent.wheel(term.element!, { deltaY: -10 });
    await live('!\r\nnext');
    expect(reads()).toEqual([['terminals.older', { terminalId: 't1', before: 'first' }]]);
    page.resolve({
      cols: 12,
      rows: 2,
      buffer: '\x1b[31mred\x1b[0m\r\nsrc/a.ts:4',
      older: 'second',
    });
    await waitFor(() => expect(text(term, 0)).toBe('red'));
    expect(term.buffer.normal.getLine(0)!.getCell(0)!.getFgColor()).toBe(1);
    expect(text(term, 1)).toBe('src/a.ts:4');
    expect(text(term, term.buffer.normal.viewportY)).toBe('› Repeat');
    expect(term.getSelection()).toBe('Repeat');
    expect(text(term, marker.line)).toBe('prompt!');
    await live('!');
    expect(text(term, 6)).toBe('next!');
    expect(reads()).toHaveLength(1);
  });

  it('reflows older rows at the current width and keeps a wrap across the page boundary', async () => {
    const { term } = await open(() => ({
      cols: 6,
      rows: 4,
      buffer: '⚠️12345678\r\n\r\nabcdef',
      continues: true,
    }));
    term.scrollToTop();
    await waitFor(() => expect(text(term, 0)).toBe('⚠️12345678'));
    expect(text(term, 1)).toBe('');
    expect(term.buffer.normal.getLine(3)!.isWrapped).toBe(true);
    term.selectLines(2, 3);
    expect(term.getSelection()).toBe('abcdef› Repeat');
    fitTo(term, 206, 32);
    expect(term.cols).toBe(24);
    term.selectLines(2, term.buffer.normal.getLine(3)?.isWrapped ? 3 : 2);
    expect(term.getSelection()).toBe('abcdef› Repeat');
  });

  it('retains the nearest rows that fit, even when narrowing expands the last line', async () => {
    const { term, reads } = await open(
      () => ({
        cols: 20,
        rows: 2,
        buffer: 'first\r\nabcdefghijklmnop',
        older: 'more',
      }),
      undefined,
      4,
    );
    term.scrollToTop();
    await waitFor(() => expect(text(term, 0)).toBe('abcdefghijkl'));
    expect(text(term, 1)).toBe('mnop');
    expect(term.buffer.normal.getLine(1)!.isWrapped).toBe(true);
    expect(term.buffer.normal.baseY).toBe(4);
    term.resize(24, 2);
    term.scrollToBottom();
    term.scrollToTop();
    expect(reads()).toHaveLength(1);
  });

  it.each([
    ['trimmed\r\n', 0],
    ['', 1],
  ] as const)(
    'only loads contiguous history after widening a full snapshot (case %#)',
    async (prefix, count) => {
      const { term, pane, reads } = await open(
        () => ({ cols: 12, rows: 1, buffer: 'older row' }),
        prefix + 'abcdefghijklmnop\r\nlive\r\nprompt',
        2,
      );
      term.resize(24, 2);
      expect(text(term, 0)).toBe('abcdefghijklmnop');
      await pane.jumpTo(history, 'absent', 0);
      expect(reads()).toHaveLength(count);
      expect(text(term, 0)).toBe(count ? 'older row' : 'abcdefghijklmnop');
    },
  );

  it('uses the saved cursor for live output and never sends replies to old escape sequences', async () => {
    const { term, request, live } = await open(
      () => ({ cols: 12, rows: 1, buffer: 'old\x1b[6n\x1b[?2004h' }),
      '1\r\n2\r\nlive\r\nsaved\x1b7\x1b[1;1H',
    );
    term.scrollToTop();
    await waitFor(() => expect(text(term, 0)).toBe('old'));
    await live('\x1b8!');
    expect(text(term, 4)).toBe('saved!');
    expect(term.modes.bracketedPasteMode).toBe(false);
    expect(request.mock.calls.some(([name]) => name === 'terminals.write')).toBe(false);
  });

  it('stops at the requested duplicate without paging again when the jump reaches the top', async () => {
    const { term, pane, reads } = await open(({ before }) =>
      before === 'first'
        ? { cols: 12, rows: 2, buffer: 'older\r\n', older: 'second' }
        : { cols: 12, rows: 2, buffer: '› Repeat\r\n', older: 'third' },
    );
    expect(await pane.jumpTo(history, 'Repeat', 1)).toBe('found');
    expect(term.buffer.normal.viewportY).toBe(0);
    expect(text(term, 0)).toBe('› Repeat');
    expect(reads()).toEqual([
      ['terminals.older', { terminalId: 't1', before: 'first' }],
      ['terminals.older', { terminalId: 't1', before: 'second' }],
    ]);
  });

  it.each(['key', 'scrollbar', 'paste', 'right-click'])(
    'stops a pending jump on %s input',
    async (input) => {
      const page = Promise.withResolvers<Page>();
      const { term, pane, reads } = await open(() => page.promise);
      const jump = pane.jumpTo(history, 'Repeat', 1);
      if (input === 'key') fireEvent.keyDown(term.element!, { key: 'a' });
      if (input === 'scrollbar')
        fireEvent.pointerDown(term.element!.querySelector('.scrollbar.vertical')!);
      if (input === 'paste') fireEvent.paste(term.element!);
      if (input === 'right-click') fireEvent.contextMenu(term.element!);
      const { normal } = term.buffer;
      const fromBottom = normal.baseY - normal.viewportY;
      page.resolve({ cols: 12, rows: 2, buffer: '› Repeat\r\n', older: 'second' });
      expect(await jump).toBe('stopped');
      expect(normal.baseY - normal.viewportY).toBe(fromBottom);
      expect(reads()).toHaveLength(1);
    },
  );

  it('lets the user retry from the top after a failed request and keeps input live', async () => {
    let count = 0;
    const { term, request } = await open(() => {
      if (!count++) throw new Error('offline');
      return { cols: 12, rows: 1, buffer: 'found' };
    });
    term.scrollToTop();
    await screen.findByRole('status');
    term.input('a');
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('terminals.write', { terminalId: 't1', data: 'a' }),
    );
    term.scrollToTop();
    fireEvent.wheel(term.element!, { deltaY: -10 });
    await waitFor(() => expect(text(term, 0)).toBe('found'));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('reports the end of expired history without asking again', async () => {
    const { term, reads } = await open(() => ({ cols: 12, rows: 0, buffer: '', expired: true }));
    term.scrollToTop();
    expect(await screen.findByRole('status')).toHaveTextContent(/available history/i);
    fireEvent.wheel(term.element!, { deltaY: -10 });
    expect(reads()).toHaveLength(1);
    act(() => term.scrollToBottom());
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('leaves scrolling to a full-screen application until it exits', async () => {
    const { term, live, reads } = await open(() => ({ cols: 12, rows: 1, buffer: 'found' }));
    await live('\x1b[?1049h');
    fireEvent.wheel(term.element!, { deltaY: -10 });
    expect(reads()).toHaveLength(0);
    await live('\x1b[?1049l');
    term.scrollToTop();
    await waitFor(() => expect(text(term, 0)).toBe('found'));
  });

  it.each(['restart', 'reconnect', 'clear'])('discards a late reply after %s', async (event) => {
    const page = Promise.withResolvers<Page>();
    const { term, live, request, rerender, pane } = await open(() => page.promise);
    const pending = pane.jumpTo(history, 'stale', 0);
    expect(request).toHaveBeenCalledWith('terminals.older', expect.anything());
    if (event === 'restart') await live('!', 2);
    if (event === 'clear') await live('\x1b[3J');
    if (event === 'reconnect') rerender(<TerminalPane {...props} connectionEpoch={2} />);
    page.resolve({ cols: 12, rows: 1, buffer: 'stale' });
    await pending;
    expect(text(term, 0)).not.toBe('stale');
  });

  it('keeps OSC 8 destinations distinct when both pages use the same local link ID', async () => {
    const link = (url: string) => '\x1b]8;;' + url + '\x07link\x1b]8;;\x07';
    const { term } = await open(
      () => ({ cols: 12, rows: 1, buffer: link('https://old.test/') }),
      link('https://new.test/') + '\r\n2\r\n3\r\n4',
    );
    term.scrollToTop();
    await waitFor(() => expect(term.buffer.normal.baseY).toBe(3));
    term.scrollToTop();
    const area = term.element!.querySelector<HTMLElement>('.xterm-screen')!;
    area.style.padding = '0px';
    fireEvent.mouseMove(area, { clientX: 4, clientY: 4 });
    expect(screen.getByRole('tooltip')).toHaveTextContent('https://old.test/');
    fireEvent.mouseMove(area, { clientX: 4, clientY: 20 });
    expect(screen.getByRole('tooltip')).toHaveTextContent('https://new.test/');
  });

  it('fits a tall window on open without fetching an older page', async () => {
    const { term, reads } = await open(() => new Promise<Page>(() => {}));
    fitTo(term, 110, 80);
    expect(reads()).toHaveLength(0);
    expect(term.rows).toBe(5);
  });

  it('uses the same rows as the daemon when a pane grows past the snapshot', async () => {
    const { term, reads } = await open(() => ({
      cols: 12,
      rows: 2,
      buffer: 'before\r\nprior',
      older: 'second',
    }));
    fitTo(term, 110, 32);
    fitTo(term, 110, 80);
    await waitFor(() => expect(term.rows).toBe(5));
    expect(text(term, term.buffer.normal.viewportY)).toBe('› Repeat');
    expect(text(term, term.buffer.normal.baseY + term.buffer.normal.cursorY)).toBe('prompt');
    expect(reads()).toHaveLength(0);
  });

  it('keeps the original selection when all loaded text was selected', async () => {
    const { term } = await open(() => ({ cols: 12, rows: 1, buffer: 'older' }));
    term.selectAll();
    const selection = term.getSelection();
    term.scrollToTop();
    await waitFor(() => expect(text(term, 0)).toBe('older'));
    expect(term.getSelection()).toBe(selection);
  });

  it('keeps the same logical row on screen when the width changes above it', async () => {
    const { term, reads } = await open(() => ({
      cols: 12,
      rows: 2,
      buffer: 'abcdefghijkl\r\nstart',
      older: 'second',
    }));
    term.scrollToTop();
    await waitFor(() => expect(text(term, 0)).toBe('abcdefghijkl'));
    expect(text(term, term.buffer.normal.viewportY)).toBe('› Repeat');
    fitTo(term, 78, 32);
    await waitFor(() => expect(term.cols).toBe(8));
    expect(text(term, term.buffer.normal.viewportY)).toBe('› Repeat');
    expect(reads()).toHaveLength(1);
  });

  it.each([
    ['abcdefghijk你0123456789Xanchor', 78, 8, 'Xanchor', '3456789X'],
    ['abcdefghijk 你0123456789Xanchor', 78, 8, 'Xanchor', 'Xanchor'],
    ['abcdefghij你界0123456789Xanchor', 78, 8, 'Xanchor', 'Xanchor'],
    ['abcdefghijkl你0123456789🤔anchor', 118, 13, '🤔anchor', '🤔anchor'],
  ] as const)(
    'keeps the first visible character when resizing during a history read (case %#)',
    async (line, width, cols, before, after) => {
      const page = Promise.withResolvers<Page>();
      const { term, live, reads } = await open(() => page.promise, line + '\r\nprompt');
      await live('\r\nnext');
      term.scrollToLine(2);
      const top = () => text(term, term.buffer.normal.viewportY);
      expect(top()).toBe(before);
      expect(reads()).toHaveLength(1);
      await live('!');
      fitTo(term, width, 32);
      await waitFor(() => expect(term.cols).toBe(cols));
      expect(top()).toBe(after);
      page.resolve({ cols: 12, rows: 1, buffer: 'older' });
      await waitFor(() => expect(text(term, 0)).toBe('older'));
      expect(top()).toBe(after);
      term.scrollToBottom();
      await live('?');
      expect(text(term, term.buffer.normal.baseY + term.buffer.normal.cursorY)).toBe('next!?');
    },
  );

  it('lets a newer jump reuse the pending page and own the final position', async () => {
    const page = Promise.withResolvers<Page>();
    const { term, pane, reads } = await open(() => page.promise);
    const first = pane.jumpTo(history, 'first', 0);
    const second = pane.jumpTo(history, 'second', 0);
    page.resolve({ cols: 12, rows: 6, buffer: '› first\r\n\r\nold\r\nrows\r\n› second\r\n' });
    expect(await first).toBe('stopped');
    expect(await second).toBe('found');
    expect(term.buffer.normal.viewportY).toBe(1);
    expect(reads()).toHaveLength(1);
  });

  it.each([
    ['a reset', '\x1bc'],
    ['clearing scrollback', '\x1b[2J\x1b[3J\x1b[H'],
  ])('stops a pending launch-task jump after %s', async (_, reset) => {
    const page = Promise.withResolvers<Page>();
    const { term, pane, live, reads } = await open(
      () => page.promise,
      '› Rules\r\n  Task:\r\n  Original\r\n',
    );
    const moving = pane.jumpTo(launch, 'Original', 0);
    expect(reads()).toHaveLength(1);
    await live(reset + '› Rules\r\n  Task:\r\n  Fresh\r\n\r\nnewest\r\nprompt');
    const top = () => text(term, term.buffer.normal.viewportY);
    expect(top()).toBe('newest');
    page.resolve({ cols: 12, rows: 1, buffer: 'stale' });
    expect(await moving).toBe('stopped');
    expect(top()).toBe('newest');
    expect(await pane.jumpTo(launch, 'Fresh', 0)).toBe('found');
    expect(top()).toBe('› Rules');
    expect(reads()).toHaveLength(1);
  });

  it('keeps the top row in view on resize after a terminal reset', async () => {
    const { term, live, reads } = await open(() => ({ cols: 12, rows: 1, buffer: 'stale' }));
    await live('\x1bcabcdefghijkl\r\nstart\r\nreading\r\nbelow\r\nlatest\r\nprompt');
    term.scrollToLine(2);
    expect(text(term, term.buffer.normal.viewportY)).toBe('reading');
    fitTo(term, 78, 32);
    await waitFor(() => expect(term.cols).toBe(8));
    expect(text(term, term.buffer.normal.viewportY)).toBe('reading');
    expect(reads()).toHaveLength(0);
  });

  it('only loads earlier rows on upward movement near the top', async () => {
    const { term, reads, live } = await open(() => ({ cols: 12, rows: 1, buffer: 'oldest' }));
    await live('\r\nmore'.repeat(10));
    term.scrollLines(-1);
    term.scrollToBottom();
    expect(reads()).toHaveLength(0);
    term.scrollToLine(1);
    await waitFor(() => expect(text(term, 0)).toBe('oldest'));
    expect(term.buffer.normal.viewportY).toBe(2);
  });

  it('lets a failed message jump retry the same page', async () => {
    let count = 0;
    const { pane, term } = await open(() => {
      if (!count++) throw new Error('offline');
      return { cols: 12, rows: 2, buffer: '› Older\r\n' };
    });
    expect(await act(() => pane.jumpTo(history, 'Older', 0))).toBe('stopped');
    expect(screen.getByRole('status')).toHaveTextContent(/retry/i);
    expect(await act(() => pane.jumpTo(history, 'Older', 0))).toBe('found');
    expect(text(term, term.buffer.normal.viewportY)).toBe('› Older');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('keeps link targets when the original link row unwraps into the preceding row', async () => {
    const { term } = await open(() => ({
      cols: 6,
      rows: 2,
      buffer: 'abcdefg\x1b]8;;https://old.test/\x07link\x1b]8;;\x07',
    }));
    term.scrollToTop();
    await waitFor(() => expect(text(term, 0)).toBe('abcdefglink'));
    term.scrollToTop();
    const area = term.element!.querySelector<HTMLElement>('.xterm-screen')!;
    area.style.padding = '0px';
    fireEvent.mouseMove(area, { clientX: 60, clientY: 4 });
    expect(screen.getByRole('tooltip')).toHaveTextContent('https://old.test/');
  });

  it('waits for the initial screen when a message is selected while opening', async () => {
    const reply = Promise.withResolvers<ResultOf<'terminals.attach'>>();
    installBridge({
      'terminals.attach': () => reply.promise,
      'terminals.older': () => ({ cols: 12, rows: 2, buffer: '› Older\r\n' }),
      'terminals.detach': () => null,
    });
    const ref = createRef<TerminalHandle>();
    render(<TerminalPane {...props} ref={ref} />);
    const moving = ref.current!.jumpTo(history, 'Older', 0);
    reply.resolve({ buffer: 'live\r\nprompt', cols: 12, rows: 2, older: 'first' });
    expect(await moving).toBe('found');
  });

  it.each([
    ['0', '│'],
    ['B', 'x'],
  ])('keeps the active character set until a shift to %s', async (shiftCharset, shifted) => {
    const { term, live } = await open(
      () => ({ cols: 12, rows: 1, buffer: 'old' }),
      'one\r\ntwo\r\nthree\r\n\x1b)A\x0e',
      100,
      undefined,
      shiftCharset,
    );
    await live('#\x0f\x0ex#');
    expect(text(term, 3)).toBe('£' + shifted + '#');
  });

  it('continues a repeat command that started before the session opened', async () => {
    const probe = new Terminal();
    await write(probe, 'abc');
    const { _core } = probe as unknown as {
      _core: { _inputHandler: { _parser: { precedingJoinState: number } } };
    };
    const state = _core._inputHandler._parser.precedingJoinState;
    probe.dispose();
    const { term, live } = await open(
      () => ({ cols: 12, rows: 1, buffer: 'old' }),
      '\r\n\r\n\r\nabc\x1b[2;4H\x1b[3',
      100,
      state,
    );
    await live('b!');
    expect(text(term, 3)).toBe('abcccc!');
  });

  it('reports the original output offset with the pending replies in order', async () => {
    const { request } = installBridge({
      'terminals.attach': () => ({
        buffer: '\x1b]11;?\x07prompt',
        pendingReplies: ['\x1b[1;4R', null, '\x1b[0n'],
        generation: 1,
        end: 100000,
      }),
      'terminals.write': () => null,
      'terminals.detach': () => null,
    });
    render(<TerminalPane {...props} />);
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('terminals.write', {
        terminalId: 't1',
        data: expect.stringContaining('\x1b[1;4R\x1b]11;rgb:'),
        parsed: { generation: 1, end: 100000 },
      }),
    );
    const writes = request.mock.calls.filter(([name]) => name === 'terminals.write');
    expect(writes).toHaveLength(1);
    expect(writes[0]![1]).toMatchObject({ data: expect.stringContaining('\x1b\\\x1b[0n') });
  });

  it('waits for queued live output before jumping to the newest copy of a message', async () => {
    const reply = Promise.withResolvers<ResultOf<'terminals.attach'>>();
    installBridge({
      'terminals.attach': () => reply.promise,
      'terminals.detach': () => null,
    });
    let emit = (_: Notifications['terminal.data']) => {};
    window.sessionhub!.on = ((name: string, listener: never) => {
      if (name === 'terminal.data') emit = listener;
      return () => {};
    }) as Bridge['on'];
    const opened = vi.spyOn(Terminal.prototype, 'open');
    const ref = createRef<TerminalHandle>();
    render(<TerminalPane {...props} ref={ref} />);
    const term = opened.mock.instances[0] as Terminal;
    const draw = term.write.bind(term);
    const live = '\r\n› Repeat\r\n\r\nprompt';
    const resume = Promise.withResolvers<void>();
    vi.spyOn(term, 'write').mockImplementation((data, done) => {
      if (data === live) void resume.promise.then(() => draw(data, done));
      else draw(data, done);
    });
    const jump = vi.spyOn(term, 'scrollToLine');
    const moving = ref.current!.jumpTo(history, 'Repeat', 0);
    emit({ terminalId: 't1', data: live });
    reply.resolve({ buffer: '› Repeat\r\n\r\nold\r\nmore', cols: 12, rows: 2 });
    await waitFor(() => expect(text(term, 0)).toBe('› Repeat'));
    expect(jump).not.toHaveBeenCalled();
    resume.resolve();
    expect(await moving).toBe('found');
    expect(term.buffer.normal.viewportY).toBeGreaterThan(0);
  });

  it('searches each loaded row once when a message is missing', async () => {
    let remaining = 20;
    const { term, pane } = await open(() => ({
      cols: 12,
      rows: 4,
      buffer: 'log\r\nlog\r\nlog\r\nlog',
      older: --remaining ? String(remaining) : undefined,
    }));
    const read = vi.spyOn(term.buffer.normal, 'getLine');
    expect(await pane.jumpTo(history, 'Absent', 0)).toBe('missing');
    expect(remaining).toBe(0);
    expect(read.mock.calls.length).toBeGreaterThanOrEqual(84);
    expect(read.mock.calls.length).toBeLessThan(150);
  });

  it('counts copies with part of a message on the next page', async () => {
    const { pane, reads } = await open(
      ({ before }) =>
        before === 'first'
          ? { cols: 12, rows: 3, buffer: 'together\r\n\r\n› All', older: 'second' }
          : { cols: 12, rows: 2, buffer: '\r\n› All' },
      'together\r\n\r\nlive\r\nprompt',
    );
    expect(await pane.jumpTo(history, 'All together', 1)).toBe('found');
    expect(reads()).toHaveLength(2);
  });

  it.each([
    ['Quoted', 0, 'missing'],
    ['Original', 0, 'found'],
    ['Original', 1, 'missing'],
  ] as const)(
    'checks the oldest launch wrapper for %s after skipping %i copies',
    async (message, newer, expected) => {
      const { pane, reads, term } = await open(
        ({ before }) =>
          before === 'first'
            ? { cols: 12, rows: 4, buffer: '› Rules\r\n  Task:\r\n  Original\r\n', older: 'second' }
            : { cols: 12, rows: 5, buffer: 'start\r\n› Rules\r\n  Task:\r\n  Original\r\n' },
        '› Rules\r\n  Task:\r\n  Quoted\r\n',
      );
      expect(await pane.jumpTo(launch, message, newer)).toBe(expected);
      expect(reads()).toHaveLength(2);
      if (expected === 'found') expect(text(term, term.buffer.normal.viewportY)).toBe('start');
    },
  );

  it('counts an ordinary prompt without counting a later quoted task', async () => {
    const { pane, reads, term } = await open(
      () => ({
        cols: 12,
        rows: 6,
        buffer: 'start\r\n› Rules\r\n  Task:\r\n  Repeat\r\n\r\n› Repeat',
      }),
      '› Rules\r\n  Task:\r\n  Repeat\r\n',
    );
    expect(await pane.jumpTo(launch, 'Repeat', 1)).toBe('found');
    expect(reads()).toHaveLength(1);
    expect(text(term, term.buffer.normal.viewportY)).toBe('start');
  });

  it('keeps a split launch task in view after loading earlier shell output', async () => {
    const { pane, reads, term } = await open(
      ({ before }) =>
        before === 'first'
          ? { cols: 12, rows: 2, buffer: 'padding\r\n› Rules', older: 'second' }
          : { cols: 12, rows: 5, buffer: 'one\r\ntwo\r\nthree\r\nfour\r\ntail' },
      '  Task:\r\n  Original\r\n\r\nprompt',
    );
    expect(await pane.jumpTo(launch, 'Original', 0)).toBe('found');
    expect(reads()).toHaveLength(2);
    expect(text(term, term.buffer.normal.viewportY)).toBe('tail');
  });
});
