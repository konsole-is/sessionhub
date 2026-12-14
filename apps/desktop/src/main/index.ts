import { join } from 'node:path';
import { app, BrowserWindow, clipboard, ipcMain, shell } from 'electron';
import type { MethodName } from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';
import { channels } from '../shared/bridge.ts';
import { DaemonConnection, workspaceCli, type CliCommand } from './daemon-connection.ts';
import { loginShellPath } from './login-shell.ts';
import { installMenu } from './menu.ts';
import { readX11Setting } from './x11-setting.ts';
import { createMainWindow, createPanelWindow } from './windows.ts';

// On Wayland no window can keep itself above the others, so the app runs under
// XWayland when the floating panel needs that.
if (process.platform === 'linux' && process.env.WAYLAND_DISPLAY && readX11Setting()) {
  app.commandLine.appendSwitch('ozone-platform', 'x11');
}

/**
 * A packaged app runs the CLI through its own launcher, which uses the Node.js inside
 * Electron. It also takes the PATH of the login shell, because the daemon that it starts
 * runs `claude`, `git` and `gh`.
 */
function cli(): CliCommand {
  if (!app.isPackaged) return workspaceCli();
  process.env.PATH = loginShellPath() ?? process.env.PATH;
  return { command: join(process.resourcesPath, 'bin', 'sessionhub'), args: [] };
}

const connection = new DaemonConnection(cli());
let mainWindow: BrowserWindow | null = null;
let panelWindow: BrowserWindow | null = null;

function broadcast(channel: string, ...args: unknown[]): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, ...args);
}

function showMain(): BrowserWindow {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow();
    mainWindow.on('closed', () => (mainWindow = null));
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  return mainWindow;
}

function registerIpc(): void {
  ipcMain.handle(channels.request, async (_event, method: MethodName, params: unknown) => {
    try {
      return { ok: true, result: await connection.request(method, params as never) };
    } catch (error) {
      const code = error instanceof RpcError ? error.code : 'internal';
      return { ok: false, error: { message: (error as Error).message, code } };
    }
  });
  ipcMain.handle(channels.connectionState, () => connection.state);
  ipcMain.handle(channels.clipboardRead, () => clipboard.readText());
  ipcMain.handle(channels.clipboardWrite, (_event, text: string) => clipboard.writeText(text));
  ipcMain.handle(
    channels.clipboardOnlyImage,
    async () => (await clipboard.has('image/png')) && !(await clipboard.has('text/plain')),
  );
  ipcMain.handle(channels.openUrl, async (_event, url: string) => {
    if (/^https?:\/\//.test(url)) await shell.openExternal(url);
  });
  ipcMain.handle(channels.openPath, async (_event, path: string) => {
    await shell.openPath(path);
  });
  ipcMain.handle(channels.openPanel, () => {
    if (panelWindow && !panelWindow.isDestroyed()) return panelWindow.show();
    panelWindow = createPanelWindow();
    panelWindow.on('closed', () => (panelWindow = null));
  });
  ipcMain.handle(channels.showSession, (_event, sessionId: string) => {
    showMain().webContents.send(channels.showSession, sessionId);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showMain());
  app.on('window-all-closed', () => {
    connection.close();
    app.quit();
  });
  void app.whenReady().then(() => {
    installMenu();
    registerIpc();
    connection.on('state', (state) => broadcast(channels.connection, state));
    connection.on('notification', (name, params) => broadcast(channels.notification, name, params));
    connection.connect();
    showMain();
  });
}
