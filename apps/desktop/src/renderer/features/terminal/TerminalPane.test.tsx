import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bridge } from '../../../shared/bridge.ts';
import { installBridge } from '../../test/bridge.ts';

const terminals: FakeTerminal[] = [];

class FakeTerminal {
  disposed = false;
  written: string[] = [];
  pasted: string[] = [];
  writesAfterDispose = 0;
  modes = { mouseTrackingMode: 'none' as 'none' | 'any' };
  private screenChanged = () => {};
  buffer = {
    active: { type: 'normal' as 'normal' | 'alternate' },
    onBufferChange: (listener: () => void) => {
      this.screenChanged = listener;
    },
  };
  switchScreen(screen: 'normal' | 'alternate') {
    this.buffer.active.type = screen;
    this.screenChanged();
  }
  constructor() {
    terminals.push(this);
  }
  loadAddon() {}
  open() {}
  paste(text: string) {
    this.pasted.push(text);
  }
  attachCustomKeyEventHandler() {}
  onData() {}
  onResize() {}
  focus() {}
  hasSelection() {
    return false;
  }
  resize(cols: number, rows: number) {
    this.written.push(`[resize ${cols}x${rows}]`);
  }
  write(data: string) {
    this.written.push(data);
    if (this.disposed) this.writesAfterDispose++;
  }
  dispose() {
    this.disposed = true;
  }
}

vi.mock('@xterm/xterm', () => ({ Terminal: FakeTerminal }));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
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

  describe('output around the attach', () => {
    type Listener = (event: { terminalId: string; data: string; start?: number }) => void;
    let listeners: Listener[] = [];
    let exitListeners: Array<(event: { terminalId: string; code: number | null }) => void> = [];
    const emit = (data: string, start?: number) =>
      act(() => listeners.forEach((listener) => listener({ terminalId: 't1', data, start })));
    const exit = () =>
      act(() => exitListeners.forEach((listener) => listener({ terminalId: 't1', code: 0 })));
    const attachWith = () => {
      let attach = (_: { buffer: string; end?: number; cols?: number; rows?: number }) => {};
      installBridge({
        'terminals.attach': () => new Promise((resolve) => (attach = resolve)),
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
      return (reply: { buffer: string; end?: number; cols?: number; rows?: number }) =>
        act(async () => attach(reply));
    };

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

    it('takes the size that the output was drawn for before it writes, while it is hidden', async () => {
      const reply = attachWith();
      await emit('d', 3);
      await reply({ buffer: 'abc', end: 3, cols: 120, rows: 32 });
      expect(terminals.at(-1)!.written).toEqual(['[resize 120x32]', 'abc', 'd']);
    });

    it('keeps the size that it fitted to its box while it is visible', async () => {
      const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
      const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
      try {
        const reply = attachWith();
        await reply({ buffer: 'abc', end: 3, cols: 120, rows: 32 });
        expect(terminals.at(-1)!.written).toEqual(['abc']);
      } finally {
        width.mockRestore();
        height.mockRestore();
      }
    });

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
      term.modes.mouseTrackingMode = mouseTrackingMode;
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
