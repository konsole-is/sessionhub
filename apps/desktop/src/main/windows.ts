import { join } from 'node:path';
import { app, BrowserWindow, screen, shell } from 'electron';
import { channels } from '../shared/bridge.ts';
import { addressHash, type PageAddress } from '../shared/page-address.ts';
import { isPageUrl } from './page-url.ts';
import { mainFrame, panelFrame } from './window-frame.ts';
import { fullSize, grownBounds, workArea, zoomedSize, zoomPage, type Size } from './zoom.ts';

const preload = join(import.meta.dirname, '../preload/index.cjs');
const page = join(import.meta.dirname, '../renderer/index.html');

/** The page of `make dev`. A packaged app ignores the variable and loads its own files. */
const devUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;

/** Whether `url` is the app's own page, in a packaged app or under `make dev`. */
export function isAppPage(url: string): boolean {
  return isPageUrl(url, page, devUrl);
}

function load(window: BrowserWindow, address: PageAddress): void {
  const hash = addressHash(address);
  if (devUrl) void window.loadURL(`${devUrl}#${hash}`);
  else void window.loadFile(page, { hash });
}

/** Opens http links in the browser and keeps every window on the app's own page. */
function guard(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== window.webContents.getURL()) event.preventDefault();
  });
}

const webPreferences = { preload, contextIsolation: true, sandbox: true, nodeIntegration: false };

/** Shows each page that `window` loads at the zoom of that moment, in percent. */
function keepZoom(window: BrowserWindow, zoom: () => number): void {
  window.webContents.on('dom-ready', () => zoomPage(window.webContents, zoom()));
}

export function createMainWindow(backgroundColor: string, zoom: () => number): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    backgroundColor,
    title: 'sessionhub',
    autoHideMenuBar: true,
    ...mainFrame(process.platform),
    // The first paint has the zoom too, before the page is ready.
    webPreferences: { ...webPreferences, zoomFactor: zoom() / 100 },
  });
  keepZoom(window, zoom);
  // The title bar of the page shows a maximize or a restore button.
  window.on('maximize', () => window.webContents.send(channels.windowMaximized, true));
  window.on('unmaximize', () => window.webContents.send(channels.windowMaximized, false));
  guard(window);
  load(window, { page: 'main' });
  return window;
}

const panelSize = { width: 320, height: 420 };
const panelMinSize = { width: 260, height: 160 };
/** The size of a panel at 100%, and the size that it got for the zoom. */
const panelSizes = new WeakMap<BrowserWindow, { full: Size; shown: Size }>();

/** A small window that stays above other windows and lists the sessions that need the owner. */
export function createPanelWindow(
  position: { x: number; y: number },
  zoom: () => number,
): BrowserWindow {
  const factor = zoom() / 100;
  const area = screen.getDisplayNearestPoint(position).workArea;
  const min = zoomedSize(panelMinSize, factor, area);
  const bounds = grownBounds({ ...position, ...panelSize }, factor, area);
  const window = new BrowserWindow({
    ...bounds,
    minWidth: min.width,
    minHeight: min.height,
    ...panelFrame,
    title: 'sessionhub panel',
    alwaysOnTop: true,
    autoHideMenuBar: true,
    skipTaskbar: true,
    // On macOS a zoom from the Window menu then opens the main window, and does not move
    // the panel into a full-screen space of its own.
    fullscreenable: false,
    webPreferences: { ...webPreferences, zoomFactor: factor },
  });
  keepZoom(window, zoom);
  panelSizes.set(window, { full: panelSize, shown: bounds });
  window.setAlwaysOnTop(true, 'floating');
  if (process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true);
  guard(window);
  load(window, { page: 'panel' });
  return window;
}

/**
 * Changes the zoom of the panel from `before` to `percent`. The window grows or shrinks with its
 * page. The caller gives `before`, because Chromium can share a new zoom of the main window with
 * the panel, which then no longer knows its old one.
 */
export function zoomPanel(panel: BrowserWindow, before: number, percent: number): void {
  const factor = percent / 100;
  const area = workArea(panel);
  const min = zoomedSize(panelMinSize, factor, area);
  const now = panel.getBounds();
  const full = fullSize(now, before / 100, panelSizes.get(panel));
  const bounds = grownBounds({ ...now, ...full }, factor, area);
  panelSizes.set(panel, { full, shown: bounds });
  panel.setMinimumSize(min.width, min.height);
  panel.setBounds(bounds);
  zoomPage(panel.webContents, percent);
}
