import { describe, expect, it } from 'vitest';
import { MinimizeToPanel, type PanelActions } from './minimize-to-panel.ts';

/** Windows that record what happens to them; the main window starts open. */
function setup(enabled = true) {
  const state = { panel: false, mainOpen: true, mainMinimized: false };
  const actions: PanelActions = {
    showPanel: () => (state.panel = true),
    hidePanel: () => (state.panel = false),
    panelShown: () => state.panel,
    minimizeMain: () => {
      if (state.mainOpen) return false;
      state.mainOpen = true;
      state.mainMinimized = true;
      return true;
    },
  };
  return { state, follow: new MinimizeToPanel(actions, () => enabled) };
}

describe('MinimizeToPanel', () => {
  it('shows the panel when the main window minimizes, and hides it when that restores', () => {
    const { state, follow } = setup();
    follow.mainMinimized();
    expect(state.panel).toBe(true);
    follow.mainRestored();
    expect(state.panel).toBe(false);
  });

  it('shows no panel when the setting is off', () => {
    const { state, follow } = setup(false);
    follow.mainMinimized();
    expect(state.panel).toBe(false);
  });

  it('keeps a panel that the owner opened when the main window restores', () => {
    const { state, follow } = setup();
    state.panel = true;
    follow.mainMinimized();
    follow.mainRestored();
    expect(state.panel).toBe(true);
  });

  it('hides the panel when it minimizes, and shows it again at the next minimize of the main window', () => {
    const { state, follow } = setup();
    follow.mainMinimized();
    follow.panelMinimized();
    expect(state.panel).toBe(false);
    follow.mainRestored();
    follow.mainMinimized();
    expect(state.panel).toBe(true);
  });

  it('leaves a minimized main window in the taskbar when the panel minimizes after the main window closed', () => {
    const { state, follow } = setup();
    state.mainOpen = false;
    state.panel = true;
    follow.panelMinimized();
    expect(state).toEqual({ panel: false, mainOpen: true, mainMinimized: true });
    // The minimize of that new main window does not bring the panel back.
    follow.mainMinimized();
    expect(state.panel).toBe(false);
    // A later minimize by the owner does.
    follow.mainRestored();
    follow.mainMinimized();
    expect(state.panel).toBe(true);
  });
});
