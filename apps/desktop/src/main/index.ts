import { isAbsolute, join } from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  session,
  shell,
  type IpcMainInvokeEvent,
} from 'electron';
import type { MethodName } from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';
import type { CliCommand } from '@sessionhub/protocol/node';
import { channels } from '../shared/bridge.ts';
import { DaemonConnection, workspaceCli } from './daemon-connection.ts';
import { loginShellPath } from './login-shell.ts';
import { installMenu } from './menu.ts';
import { openTarget } from './open-path.ts';
import { readX11Setting } from './x11-setting.ts';
import { createMainWindow, createPanelWindow, isAppPage } from './windows.ts';

// On Wayland no window can keep itself above the others, so the app runs under
// XWayland when the floating panel needs that.
if (process.platform === 'linux' && process.env.WAYLAND_DISPLAY && readX11Setting()) {
  app.commandLine.appendSwitch('ozone-platform', 'x11');
}

/** A packaged app runs the CLI through its own launcher, which uses the Node.js inside Electron. */
function cli(): CliCommand {
  if (!app.isPackaged) return workspaceCli();
  return { command: join(process.resourcesPath, 'bin', 'sessionhub'), args: [] };
}

/**
 * A packaged app takes the PATH of the login shell, because the daemon that it starts
 * runs `claude`, `git` and `gh`. It settles when PATH is ready.
 */
async function takeLoginShellPath(): Promise<void> {
  if (!app.isPackaged) return;
  const path = await loginShellPath();
  if (path) process.env.PATH = path;
}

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

/** Handles an IPC channel for the app's own page only. */
function handle<A extends unknown[]>(
  channel: string,
  listener: (event: IpcMainInvokeEvent, ...args: A) => unknown,
): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isAppPage(event.senderFrame?.url ?? '')) throw new Error(`${channel}: refused`);
    return listener(event, ...(args as A));
  });
}

function registerIpc(connection: DaemonConnection): void {
  handle(channels.request, async (event, method: MethodName, params: unknown) => {
    try {
      const result = await connection.request(method, params as never, event.sender.id);
      return { ok: true, result };
    } catch (error) {
      const code = error instanceof RpcError ? error.code : 'internal';
      return { ok: false, error: { message: (error as Error).message, code } };
    }
  });
  handle(channels.connectionState, () => connection.state);
  handle(channels.daemonInfo, () => connection.daemonInfo);
  handle(channels.clipboardRead, () => clipboard.readText());
  handle(channels.clipboardWrite, (_event, text: string) => clipboard.writeText(text));
  handle(
    channels.clipboardOnlyImage,
    async () => (await clipboard.has('image/png')) && !(await clipboard.has('text/plain')),
  );
  handle(channels.openUrl, async (_event, url: string) => {
    if (/^https?:\/\//.test(url)) await shell.openExternal(url);
  });
  // A path comes from an agent, through the renderer. Showing a file that would run in
  // its folder keeps it one click away and runs nothing.
  handle(channels.openPath, async (_event, path: string) => {
    if (typeof path !== 'string' || !isAbsolute(path)) return;
    const target = openTarget(path);
    if (target?.action === 'reveal') shell.showItemInFolder(target.path);
    else if (target?.action === 'open') await shell.openPath(target.path);
  });
  handle(channels.openPanel, () => {
    if (panelWindow && !panelWindow.isDestroyed()) return panelWindow.show();
    panelWindow = createPanelWindow();
    panelWindow.on('closed', () => (panelWindow = null));
  });
  handle(channels.requestShowSession, (_event, sessionId: string) => {
    showMain().webContents.send(channels.showSession, sessionId);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // The login shell can take seconds. The windows open meanwhile; only the start of
  // the daemon waits for it.
  const pathReady = takeLoginShellPath();
  const connection = new DaemonConnection({ cli: cli(), beforeStart: pathReady });
  app.on('second-instance', () => showMain());
  app.on('window-all-closed', () => {
    connection.close();
    app.quit();
  });
  app.on('web-contents-created', (_event, contents) => {
    const id = contents.id;
    contents.once('destroyed', () => connection.forgetWindow(id));
    // A reload starts the page again with no pane attached.
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) connection.forgetWindow(id);
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.setDevicePermissionHandler(() => false);
    installMenu();
    registerIpc(connection);
    connection.on('state', (state) => broadcast(channels.connection, state));
    connection.on('notification', (name, params) => broadcast(channels.notification, name, params));
    connection.connect();
    showMain();
  });
}
