import { join } from 'node:path';
import { BrowserWindow, shell } from 'electron';

const preload = join(import.meta.dirname, '../preload/index.cjs');

function load(window: BrowserWindow, hash: string): void {
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) void window.loadURL(`${devUrl}#${hash}`);
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'), { hash });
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

export function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#0e0e10',
    title: 'sessionhub',
    autoHideMenuBar: true,
    webPreferences,
  });
  guard(window);
  load(window, 'main');
  return window;
}

/** A small window that stays above other windows and lists the sessions that need the owner. */
export function createPanelWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 320,
    height: 420,
    minWidth: 260,
    minHeight: 160,
    backgroundColor: '#0e0e10',
    title: 'sessionhub panel',
    alwaysOnTop: true,
    autoHideMenuBar: true,
    skipTaskbar: true,
    webPreferences,
  });
  window.setAlwaysOnTop(true, 'floating');
  if (process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true);
  guard(window);
  load(window, 'panel');
  return window;
}
