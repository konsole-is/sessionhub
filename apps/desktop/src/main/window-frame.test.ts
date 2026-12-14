import { describe, expect, it } from 'vitest';
import { mainFrame, toggleMaximize, type Maximizable } from './window-frame.ts';

function fakeWindow(maximized: boolean) {
  const state = { maximized };
  const window: Maximizable = {
    isMaximized: () => state.maximized,
    maximize: () => (state.maximized = true),
    unmaximize: () => (state.maximized = false),
  };
  return { state, window };
}

describe('mainFrame', () => {
  it('keeps the traffic lights of macOS over the page', () => {
    expect(mainFrame('darwin')).toEqual({ titleBarStyle: 'hiddenInset' });
  });

  it('drops the system frame on Linux and Windows', () => {
    expect(mainFrame('linux')).toEqual({ frame: false });
    expect(mainFrame('win32')).toEqual({ frame: false });
  });
});

describe('toggleMaximize', () => {
  it('maximizes a window that is not maximized', () => {
    const { state, window } = fakeWindow(false);
    toggleMaximize(window);
    expect(state.maximized).toBe(true);
  });

  it('restores a maximized window', () => {
    const { state, window } = fakeWindow(true);
    toggleMaximize(window);
    expect(state.maximized).toBe(false);
  });
});
