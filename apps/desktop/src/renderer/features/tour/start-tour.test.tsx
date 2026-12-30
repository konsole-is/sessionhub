import { defaultConfig, type Config } from '@sessionhub/protocol';
import { builtInThemes, themeSettingsSchema } from '@sessionhub/protocol/themes';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, expect, it, vi } from 'vitest';
import type { Bridge } from '../../../shared/bridge.ts';
import { createFakeBridge } from '../../demo/fake-bridge.ts';
import { loadPage } from '../../load-page.ts';
import { sessionsTour } from './sessions-tour.tsx';
import { startTour } from './start-tour.ts';

// jsdom has no canvas, so xterm.js cannot draw.
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options = {};
    buffer = { active: { type: 'normal' }, onBufferChange() {} };
    loadAddon() {}
    open() {}
    attachCustomKeyEventHandler() {}
    registerLinkProvider() {
      return { dispose() {} };
    }
    onData() {}
    onResize() {}
    focus() {}
    hasSelection() {
      return false;
    }
    write() {}
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
// jsdom cannot load a page.
vi.mock('../../load-page.ts', () => ({ loadPage: vi.fn() }));

/** A live bridge that keeps the path of every call, and the listeners that the page gave it. */
function liveBridge() {
  const calls: string[] = [];
  const listeners: Record<string, (...values: unknown[]) => void> = {};
  const record = (target: object, path: string): object =>
    new Proxy(target, {
      get(from, key) {
        const value = Reflect.get(from, key) as unknown;
        const name = path + String(key);
        if (typeof value === 'function')
          return (...args: unknown[]) => {
            calls.push(name);
            if (typeof args[0] === 'function') listeners[name] = args[0] as () => void;
            return (value as (...args: unknown[]) => unknown)(...args);
          };
        const isGroup = typeof value === 'object' && value && !Array.isArray(value);
        return isGroup ? record(value, `${name}.`) : value;
      },
    });
  const saved = {
    ...defaultConfig(),
    defaultAgent: 'codex',
    zoom: 150,
    shortcuts: { zoomIn: 'Alt+Z' },
  };
  let asked = 0;
  const { bridge, emit } = createFakeBridge({
    handlers: {
      // The first answer never comes, as from a daemon that hangs.
      'config.get': () => (asked++ === 0 ? new Promise<Config>(() => {}) : saved),
      'theme.drawing': ({ name }) => ({ svg: `<svg xmlns="${name}"/>` }),
    },
  });
  // The live app refuses a setting that changed since the page read it.
  const { saveConfig } = bridge;
  bridge.saveConfig = async (config, base) => {
    const current = await bridge.request('config.get', {});
    return current.zoom === base.zoom
      ? saveConfig(config, base)
      : { saved: false, config: current, error: 'The zoom changed since you opened it.' };
  };
  return { bridge: record(bridge, '') as Bridge, calls, listeners, emit };
}

const theme = (id: string) => builtInThemes.find((known) => known.id === id)!;
const accent = () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();

const card = (stop: number) =>
  screen.findByRole('dialog', { name: sessionsTour.stops[stop]!.title });

const storage = window.localStorage;
const live = liveBridge();
let callsBeforeLoad: string[];
/** The card of the last stop. */
let last: HTMLElement;

// One run for all tests, because a page starts one tour in its life. The tests run in order.
beforeAll(async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const user = userEvent.setup();
  storage.clear();
  storage.setItem('sessionhub.lastSession', 'live-session');
  document.body.innerHTML = '<div id="root"></div>';
  live.bridge.startTheme = themeSettingsSchema.parse({ use: 'phosphor' });

  await act(() => {
    const started = startTour({ page: 'tour', tour: 'sessions' }, live.bridge);
    callsBeforeLoad = [...live.calls];
    return started;
  });
  for (let stop = 0; stop < sessionsTour.stops.length - 1; stop++)
    await user.click(within(await card(stop)).getByRole('button', { name: 'Next' }));
  last = await card(sessionsTour.stops.length - 1);
});

it('listens for a click on a notification before the tour loaded', () => {
  expect(callsBeforeLoad).toEqual(['onShowSession', 'onLeaveTour']);
});

it('shows the theme of the user, and each look that an agent proposes', async () => {
  // The page has the theme of the user, also after the demo gave its configuration.
  expect(accent()).toBe(theme('phosphor').base.accent);
  // A look that an agent proposes shows in the tour too, and stays when the user keeps it.
  act(() => live.listeners.onThemeTrial!(theme('neon'), false));
  expect(accent()).toBe(theme('neon').base.accent);
  act(() => live.listeners.onThemeTrial!(null, false));
  expect(accent()).toBe(theme('phosphor').base.accent);
  act(() => live.listeners.onThemeTrial!(theme('neon'), false));
  await act(async () => live.listeners.onThemeTrial!(null, true));
  expect(accent()).toBe(theme('neon').base.accent);
  // The kept look is also the one that returns when the user declines the next.
  act(() => live.listeners.onThemeTrial!(theme('daylight'), false));
  expect(accent()).toBe(theme('daylight').base.accent);
  act(() => live.listeners.onThemeTrial!(null, false));
  expect(accent()).toBe(theme('neon').base.accent);
  // The live app holds the drawings of an agent.
  const drawn = { sections: ['git' as const], place: 'fill' as const, drawing: 'rain', opacity: 1 };
  act(() => live.listeners.onThemeTrial!({ ...theme('neon'), scenes: [drawn] }, false));
  await waitFor(() => expect(document.body.textContent).toContain('%22rain%22'));
});

it('keeps the stored choices of the user, and uses only a few parts of the live app', async () => {
  // The app of the tour stored the demo session that it shows, and the live storage kept its own.
  await waitFor(() =>
    expect(window.localStorage.getItem('sessionhub.lastSession')).toMatch(/^demo-/),
  );
  expect({ ...storage }).toEqual({
    'sessionhub.lastSession': 'live-session',
    'walkthrough.tour.sessions': 'taken',
  });
  expect(new Set(live.calls)).toEqual(
    new Set([
      'alerts.setShownSession',
      'alerts.setShownProject',
      'alerts.onPlaySound',
      'appWindow.onMaximized',
      'appWindow.onCloseNotice',
      'appWindow.onHide',
      'onShowSession',
      'onLeaveTour',
      'onThemeTrial',
      'on',
      'onConnection',
      'request',
    ]),
  );
});

it('uses the zoom and the zoom keys of the live app, and changes no other setting', async () => {
  const zoomIn = () => fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', altKey: true });
  const liveConfig = () => live.bridge.request('config.get', {});
  const before = await liveConfig();
  // The tour does not know the zoom yet, so the keys do nothing.
  zoomIn();
  await act(async () => {});
  expect(await liveConfig()).toEqual(before);
  await act(async () => {
    live.listeners.onConnection!('connecting');
    live.listeners.onConnection!('connected');
  });
  // The page cancels the event of a key that it handles. It ignores the key of the default setting.
  await waitFor(() => expect(zoomIn()).toBe(false));
  const defaultKey = { key: '=', code: 'Equal', ctrlKey: true };
  expect(fireEvent.keyDown(document.body, defaultKey)).toBe(true);
  await waitFor(async () => expect(await liveConfig()).toEqual({ ...before, zoom: 155 }));
  // The floating panel changes the zoom while the tour runs.
  await live.bridge.saveConfig({ ...before, zoom: 175 }, { ...before, zoom: 155 });
  await act(async () => {
    live.emit('changed', { topic: 'sessions', sessionId: null });
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  zoomIn();
  await waitFor(async () => expect((await liveConfig()).zoom).toBe(180));
  // A step from a zoom that is no longer the live one does not replace it.
  const now = await liveConfig();
  await live.bridge.saveConfig({ ...now, zoom: 80 }, now);
  await act(async () => zoomIn());
  expect((await liveConfig()).zoom).toBe(80);
  await act(async () => zoomIn());
  await waitFor(async () => expect((await liveConfig()).zoom).toBe(85));
});

it('leaves for a place in the live app', async () => {
  const user = userEvent.setup();
  expect(loadPage).not.toHaveBeenCalled();
  await user.click(within(last).getByRole('button', { name: 'Open this setting' }));
  expect(loadPage).toHaveBeenLastCalledWith({ page: 'main', settings: 'autofix' });
  await user.click(within(last).getByRole('button', { name: 'Back to sessionhub' }));
  expect(loadPage).toHaveBeenLastCalledWith({ page: 'main' });
  // A click on a session in the floating panel, and one on a notification.
  live.listeners.onShowSession!('s7');
  expect(loadPage).toHaveBeenLastCalledWith({ page: 'main', session: 's7' });
  live.listeners.onLeaveTour!();
  expect(loadPage).toHaveBeenCalledTimes(4);
  expect(loadPage).toHaveBeenLastCalledWith({ page: 'main' });
});
