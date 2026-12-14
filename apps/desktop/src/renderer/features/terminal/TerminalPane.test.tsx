import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installBridge } from '../../test/bridge.ts';

const terminals: FakeTerminal[] = [];

class FakeTerminal {
  disposed = false;
  writesAfterDispose = 0;
  constructor() {
    terminals.push(this);
  }
  loadAddon() {}
  open() {}
  attachCustomKeyEventHandler() {}
  onData() {}
  onResize() {}
  focus() {}
  hasSelection() {
    return false;
  }
  write() {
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
});
