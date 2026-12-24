import { join } from 'node:path';
import { app, BrowserWindow, shell } from 'electron';
import { channels } from '../shared/bridge.ts';
import { addressHash, type PageAddress } from '../shared/page-address.ts';
import { isPageUrl } from './page-url.ts';
import { mainFrame, panelFrame } from './window-frame.ts';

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

export function createMainWindow(backgroundColor: string): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    backgroundColor,
    title: 'sessionhub',
    autoHideMenuBar: true,
    ...mainFrame(process.platform),
    webPreferences,
  });
  // The title bar of the page shows a maximize or a restore button.
  window.on('maximize', () => window.webContents.send(channels.windowMaximized, true));
  window.on('unmaximize', () => window.webContents.send(channels.windowMaximized, false));
  guard(window);
  load(window, { page: 'main' });
  return window;
}

/** A small window that stays above other windows and lists the sessions that need the owner. */
export function createPanelWindow(position: { x: number; y: number }): BrowserWindow {
  const window = new BrowserWindow({
    ...position,
    width: 320,
    height: 420,
    minWidth: 260,
    minHeight: 160,
    ...panelFrame,
    title: 'sessionhub panel',
    alwaysOnTop: true,
    autoHideMenuBar: true,
    skipTaskbar: true,
    // On macOS a zoom from the Window menu then opens the main window, and does not move
    // the panel into a full-screen space of its own.
    fullscreenable: false,
    webPreferences,
  });
  window.setAlwaysOnTop(true, 'floating');
  if (process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true);
  guard(window);
  load(window, { page: 'panel' });
  return window;
}
