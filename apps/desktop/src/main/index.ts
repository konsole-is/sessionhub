import { spawn } from 'node:child_process';
import { join } from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  MessageChannelMain,
  Notification,
  screen,
  session,
  shell,
  systemPreferences,
  utilityProcess,
  type IpcMainInvokeEvent,
} from 'electron';
import {
  RpcError,
  type ThemeProposal,
  DEFAULT_ZOOM,
  speechModelIds,
  type Notifications,
  type ParamsOf,
  type Session,
  type SpeechModelId,
} from '@sessionhub/protocol';
import { Inbox, isCurrentPopup } from './inbox.ts';
import { AlertNavigation, presentAlert, type Alert } from './alerts.ts';
import { resolvePaths, type CliCommand } from '@sessionhub/protocol/node';
import { themeSettingsSchema, type Theme, type ThemeSettings } from '@sessionhub/protocol/themes';
import { channels, type OpenPlace } from '../shared/bridge.ts';
import { trayView } from '../shared/tray-view.ts';
import { CloseWindow, OnceNotice } from './close-window.ts';
import { DaemonConnection, workspaceCli } from './daemon-connection.ts';
import { onPageEnd } from './terminal-attachments.ts';
import { loginShellPath } from './login-shell.ts';
import { installMenu } from './menu.ts';
import { openInEditor, openInPlace, openPath, projectReference } from './open-path.ts';
import { checkRendererMethod } from './renderer-methods.ts';
import { lookAgain } from './look-again.ts';
import { restartDaemon } from './restart-daemon.ts';
import { confirmCommands } from './confirm-commands.ts';
import { saveConfig } from './save-config.ts';
import { ThemeTrials } from './theme-trial.ts';
import { openThemeWindow } from './theme-window.ts';
import { needsX11Restart, readX11Setting, X11_SWITCH } from './x11-setting.ts';
import { createMainWindow, createPanelWindow, isAppPage, zoomPanel } from './windows.ts';
import { ZoomInForce, zoomPage } from './zoom.ts';
import { isTourUrl } from './page-url.ts';
import { toggleMaximize } from './window-frame.ts';
import { MinimizeToPanel } from './minimize-to-panel.ts';
import { readLatest } from './read-latest.ts';
import { readSetting, readThemeSettings, readZoom, windowBackground } from './settings.ts';
import { panelPosition, readPanelPosition, savePanelPosition } from './panel-position.ts';
import { deleteModel, ensureModel, listModels } from './speech/download.ts';
import { OtherAudio } from './speech/other-audio.ts';
import { allowCheck, allowRequest } from './speech/permissions.ts';
import { replacement, thisCopy } from './second-start.ts';
import { SpeechService } from './speech/speech-service.ts';
import { AppTray } from './tray/app-tray.ts';

/** Starts the app again with X11_SWITCH and ends this process once that one ends. */
function restartUnderX11(): void {
  const args = [...process.argv.slice(1), X11_SWITCH];
  if (app.isPackaged) {
    app.relaunch({ args });
    app.exit(0);
    return;
  }
  // electron-vite stops when the Electron that it started exits, so this process waits
  // for the restarted app and passes the signals of electron-vite on to it.
  const child = spawn(process.execPath, args, { stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(signal, () => child.kill(signal));
  child.on('exit', (code, signal) => app.exit(code ?? (signal ? 1 : 0)));
}

/** The folder of the punctuation model: in the resources of a packaged app, else in the checkout. */
function punctuationDir(): string {
  if (app.isPackaged) return join(process.resourcesPath, 'punctuation');
  return join(import.meta.dirname, '..', '..', 'resources', 'punctuation');
}

/**
 * A packaged app runs the CLI with the Node.js inside Electron: through its own launcher, or
 * directly on Windows, which cannot start a shell script.
 */
function cli(): CliCommand {
  if (!app.isPackaged) return workspaceCli();
  if (process.platform === 'win32')
    return {
      command: process.execPath,
      args: [join(process.resourcesPath, 'app', 'out', 'main', 'cli.js')],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    };
  return { command: join(process.resourcesPath, 'bin', 'sessionhub'), args: [] };
}

/**
 * A packaged app takes the PATH of the login shell, because the daemon that it starts
 * runs `claude`, `git` and `gh`. It settles when PATH is ready.
 */
async function takeLoginShellPath(): Promise<void> {
  // Windows gives every app the full PATH of the owner at its start.
  if (!app.isPackaged || process.platform === 'win32') return;
  const path = await loginShellPath();
  if (path) process.env.PATH = path;
}

let mainWindow: BrowserWindow | null = null;
let mainClosing: CloseWindow | null = null;
let panelWindow: BrowserWindow | null = null;
/**
 * The theme settings that the daemon answered last, or null before it did. The daemon keeps its
 * configuration while the file is broken, so the file can differ.
 */
let daemonTheme: ThemeSettings | null = null;
const themeSettings = () => daemonTheme ?? readThemeSettings();
const zoomInForce = new ZoomInForce(readZoom);
const zoom = () => zoomInForce.get();
/** The look that the owner tries now. */
let triedTheme: Theme | null = null;
/** What the tray shows of the sessions. It is known also while the setting keeps the icon away. */
let sessionsView = trayView(null);
const tray = new AppTray(
  {
    open: () => showMain(),
    openSession: showSession,
    openPanel: showPanel,
    quit: () => app.quit(),
  },
  sessionsView,
);
let quitting = false;

function showSessions(sessions: Session[] | null): void {
  sessionsView = trayView(sessions);
  tray.update(sessionsView);
}

function broadcast(channel: string, ...args: unknown[]): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, ...args);
}

/** Changes the zoom of the open windows. A window that opens later asks for the zoom itself. */
function setZoom(percent: number): void {
  const before = zoomInForce.change(percent);
  if (percent === before) return;
  if (mainWindow && !mainWindow.isDestroyed()) zoomPage(mainWindow.webContents, percent);
  if (panelWindow && !panelWindow.isDestroyed()) zoomPanel(panelWindow, before, percent);
}

function openMain(): BrowserWindow {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow(windowBackground(themeSettings()), zoom);
    const closing = closeWindow(mainWindow);
    mainClosing = closing;
    mainWindow.on('close', (event) => void closing.closing(event));
    mainWindow.on('closed', () => {
      mainWindow = null;
      mainClosing = null;
      // A hidden panel would keep the app running with no window to see.
      if (panelWindow && !panelWindow.isDestroyed() && !panelWindow.isVisible())
        panelWindow.close();
    });
    mainWindow.on('minimize', () => minimizeToPanel.mainMinimized());
    mainWindow.on('restore', () => minimizeToPanel.mainRestored());
  }
  return mainWindow;
}

function closeWindow(window: BrowserWindow): CloseWindow {
  const notice = new OnceNotice(join(app.getPath('userData'), 'close-notice.json'));
  return new CloseWindow({
    quitting: () => quitting,
    tray: () => tray.sync(readSetting('closeToTray')),
    working: () => sessionsView.working,
    noticeSeen: () => notice.seen,
    showNotice: (params) => {
      const page = window.webContents;
      if (page.isCrashed() || page.isLoadingMainFrame() || isTourUrl(page.getURL())) return false;
      // A minimized window can close from the taskbar.
      showMain();
      page.send(channels.windowCloseNotice, params);
      notice.mark();
      return true;
    },
    hide: () => {
      const hide = () => {
        // The owner can open the window again while it leaves the full screen.
        if (!mainHidden()) return;
        window.hide();
        window.webContents.send(channels.windowHide);
      };
      if (process.platform !== 'darwin' || !window.isFullScreen()) return hide();
      // macOS leaves a black screen behind a full-screen window that hides.
      window.once('leave-full-screen', hide);
      window.setFullScreen(false);
    },
    close: () => window.close(),
  });
}

function openPanel(): BrowserWindow {
  if (!panelWindow || panelWindow.isDestroyed()) {
    const file = join(resolvePaths().stateDir, 'panel-position.json');
    const position = panelPosition(
      readPanelPosition(file),
      screen.getPrimaryDisplay().workArea,
      screen.getAllDisplays().map((display) => display.workArea),
    );
    const panel = createPanelWindow(position, zoom);
    panelWindow = panel;
    // Linux reports each step of a move, so the position is saved once the panel rests.
    let saving: NodeJS.Timeout | undefined;
    const save = () => {
      clearTimeout(saving);
      const [x, y] = panel.getPosition();
      if (x !== undefined && y !== undefined) savePanelPosition(file, { x, y });
    };
    panel.on('move', () => {
      clearTimeout(saving);
      saving = setTimeout(save, 500);
    });
    panel.on('close', save);
    panel.on('closed', () => (panelWindow = null));
    panel.on('minimize', () => minimizeToPanel.panelMinimized());
    // Maximizing the panel opens the main window instead, as a click on a session does.
    // The panel shrinks back before the main window can hide it. macOS reports the
    // maximize before the zoom happens, so there the panel shrinks back after it.
    panel.on('maximize', () => {
      const restore = () => {
        if (panel.isDestroyed()) return;
        if (panel.isMaximized()) panel.unmaximize();
        showMain();
      };
      if (panel.isMaximized()) restore();
      else setImmediate(restore);
    });
    panel.on('enter-full-screen', () => {
      panel.setFullScreen(false);
      showMain();
    });
  }
  return panelWindow;
}

const minimizeToPanel = new MinimizeToPanel(
  {
    showPanel: () => openPanel().showInactive(),
    hidePanel: () => {
      if (!panelWindow || panelWindow.isDestroyed()) return;
      if (panelWindow.isMinimized()) panelWindow.close();
      else panelWindow.hide();
    },
    panelShown: () => Boolean(panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible()),
    minimizeMain: () => {
      if (mainWindow && !mainWindow.isDestroyed()) return false;
      openMain().minimize();
      return true;
    },
  },
  () => readSetting('panelOnMinimize'),
);

/** The session that the main window shows, as its page last said. */
let shownSession: string | null = null;
/** The project that the main window shows, as its page last said. */
let shownProject: string | null = null;
const alertNavigation = new AlertNavigation();
const inboxNavigation = new AlertNavigation();
/** Shown notifications, kept so that a click still reaches its handler. */
const notifications = new Map<string, Notification>();

/** The bell keeps the alert even when the focused window suppresses the popup. */
async function showAlert(connection: DaemonConnection, alert: Alert, inbox: Inbox): Promise<void> {
  const id = inbox.receive(alert);
  await presentAlert(alert, {
    settings: async () => {
      const config = await connection.request('config.get', {}, 0).catch(() => null);
      if (!isCurrentPopup(inbox.list(), id, alert)) return null;
      return config?.reviews?.notifications ?? null;
    },
    look: () => ({
      focused: !!mainWindow && mainWindow.isVisible() && mainWindow.isFocused(),
      sessionId: shownSession,
      projectId: shownProject,
    }),
    notify: (title, body, onClick) => {
      if (!Notification.isSupported()) return;
      const notification = new Notification({ title, body, silent: true });
      notifications.set(id, notification);
      notification.on('click', () => {
        notifications.delete(id);
        onClick();
      });
      notification.on('close', () => notifications.delete(id));
      notification.show();
    },
    playSound: (sound) => {
      const window = mainWindow ?? panelWindow;
      if (window && !window.isDestroyed()) window.webContents.send(channels.alertPlaySound, sound);
    },
    open: () => {
      const current = inbox.list().find((n) => n.id === id);
      if (!current || current.read) return;
      const target = showMain().webContents;
      alertNavigation.open(target.id, () => {
        target.send(channels.alertOpen, current.source, id);
      });
      leaveTour(target);
    },
  });
}

function showMain(): BrowserWindow {
  const window = openMain();
  mainClosing?.shown();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  return window;
}

/** Whether the main window closed to the tray. */
function mainHidden(): boolean {
  // On macOS, isVisible() also depends on the windows that cover this one.
  return mainClosing?.inTray ?? false;
}

function showPanel(): void {
  const panel = openPanel();
  if (panel.isMinimized()) panel.restore();
  panel.show();
}

function showSession(sessionId: string): void {
  const target = showMain().webContents;
  const send = () => target.send(channels.showSession, sessionId);
  // A tour never reports that it is ready for an alert, and it opens the session itself.
  if (isTourUrl(target.getURL())) send();
  else alertNavigation.open(target.id, send);
}

/** Ends a tour in `page`. The normal page that loads next opens what AlertNavigation holds. */
function leaveTour(page: Electron.WebContents): void {
  if (isTourUrl(page.getURL())) page.send(channels.leaveTour);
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

/** Answers a call with its result, or with the message of its error. */
async function messageReply(work: () => unknown): Promise<unknown> {
  try {
    return { ok: true, result: await work() };
  } catch (error) {
    return { ok: false, message: (error as Error).message };
  }
}

function speechModel(model: unknown): SpeechModelId {
  if (!speechModelIds.includes(model as SpeechModelId)) throw new Error('Unknown speech model.');
  return model as SpeechModelId;
}

function registerSpeech(speech: SpeechService, otherAudio: OtherAudio | null): void {
  const userData = app.getPath('userData');
  handle(channels.speechStart, (event, model: unknown, request: number) =>
    messageReply(() => speech.start(event.sender, speechModel(model), request)),
  );
  handle(channels.speechCancel, (event) =>
    messageReply(() => speech.forgetSender(event.sender.id)),
  );
  handle(channels.speechListModels, () => messageReply(() => listModels(userData)));
  handle(channels.speechDeleteModel, (_event, model: unknown) =>
    messageReply(() => deleteModel(userData, speechModel(model))),
  );
  handle(channels.speechRequestMicrophone, () =>
    messageReply(() =>
      process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : true,
    ),
  );
  handle(channels.speechMuteOthers, (event, muted: unknown) =>
    messageReply(() =>
      muted === true ? otherAudio?.mute(event.sender.id) : otherAudio?.unmute(event.sender.id),
    ),
  );
}

function registerIpc(connection: DaemonConnection, pathReady: Promise<void>, inbox: Inbox): void {
  const selected = new WeakMap<Electron.WebContents, string>();
  handle(channels.revealProjectFile, async (event, params: ParamsOf<'projects.file'>) => {
    const saved = await connection.request('projects.file', params, event.sender.id);
    shell.showItemInFolder(projectReference(saved));
  });
  handle(channels.pickProjectFile, async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    selected.delete(event.sender);
    if (!window) return null;
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: 'Share a file with the project',
      buttonLabel: 'Share file',
      properties: ['openFile'],
    });
    if (filePaths[0]) selected.set(event.sender, filePaths[0]);
    return filePaths[0] ?? null;
  });
  handle(channels.request, async (event, method: unknown, params: unknown) => {
    try {
      checkRendererMethod(method);
      if (method === 'projects.share') {
        const path = selected.get(event.sender);
        selected.delete(event.sender);
        if (!path || path !== (params as { path?: unknown })?.path)
          throw new RpcError('Choose a project file first.', 'invalid');
      }
      const before = method === 'git.resolveDiscussion' ? inbox.list() : undefined;
      const result = await connection.request(method, params as never, event.sender.id);
      if (method === 'git.resolveDiscussion')
        inbox.markDiscussionRead(params as ParamsOf<typeof method>, before);
      return { ok: true, result };
    } catch (error) {
      const code = error instanceof RpcError ? error.code : 'internal';
      return { ok: false, error: { message: (error as Error).message, code } };
    }
  });
  handle(channels.connectionState, () => connection.state);
  handle(channels.daemonInfo, () => connection.daemonInfo);
  handle(channels.lookAgain, () => lookAgain(() => connection.restartIfIdle(), takeLoginShellPath));
  handle(channels.pickFolder, async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return null;
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: 'Choose a folder with repositories',
      buttonLabel: 'Choose folder',
      properties: ['openDirectory'],
    });
    return filePaths[0] ?? null;
  });
  handle(channels.restartDaemon, (event) =>
    restartDaemon(
      {
        restartStatus: () => connection.request('restart.status', {}, event.sender.id),
        restartDaemon: () => connection.restartDaemon(),
      },
      async (reason) => {
        const window = BrowserWindow.fromWebContents(event.sender);
        const options = {
          type: 'warning' as const,
          buttons: ['Cancel', 'Restart anyway'],
          defaultId: 0,
          cancelId: 0,
          message: 'Restart the daemon anyway?',
          detail: `${reason} A restart now cuts them off.`,
        };
        const { response } = window
          ? await dialog.showMessageBox(window, options)
          : await dialog.showMessageBox(options);
        return response === 1;
      },
    ),
  );
  // The window may not call config.set. A changed command runs a program, so only the owner
  // approves one, in a dialog that the page cannot draw or press.
  handle(channels.saveConfig, (event, next: unknown, base: unknown) =>
    saveConfig(
      {
        getConfig: () => connection.request('config.get', {}, event.sender.id),
        setConfig: (config, base) =>
          connection.request('config.set', { config, base }, event.sender.id),
      },
      next,
      base,
      (changes) => confirmCommands(BrowserWindow.fromWebContents(event.sender), changes),
    ),
  );
  ipcMain.on(channels.startTheme, (event) => {
    event.returnValue = isAppPage(event.senderFrame?.url ?? '') ? themeSettings() : null;
  });
  ipcMain.on(channels.themeTrial, (event) => {
    if (triedTheme && isAppPage(event.senderFrame?.url ?? ''))
      event.reply(channels.themeTrial, triedTheme, false);
  });
  handle(channels.clipboardRead, () => clipboard.readText());
  handle(channels.clipboardWrite, (_event, text: string) => clipboard.writeText(text));
  handle(
    channels.clipboardOnlyImage,
    async () => (await clipboard.has('image/png')) && !(await clipboard.has('text/plain')),
  );
  handle(channels.openUrl, async (_event, url: string) => {
    if (/^https?:\/\//.test(url)) await shell.openExternal(url);
  });
  const startEditor = async (page: number, path: string, line?: number, check?: () => void) => {
    const { editor } = await connection.request('config.get', {}, page);
    await openInEditor(editor, path, pathReady, line, check);
  };
  const editFile = async (page: number, path: string, check: () => void) => {
    try {
      await startEditor(page, path, undefined, check);
    } catch (error) {
      dialog.showErrorBox('Could not open the editor', String(error));
    }
  };
  // A path comes from an agent, through the renderer. Showing a file that would run in
  // its folder keeps it one click away and runs nothing.
  handle(channels.openPath, (event, sessionId: string, path: string) =>
    openPath(
      path,
      () =>
        connection.request('files.trustedFolders', { sessionId, path }, event.sender.id, {
          timeoutMs: 10_000,
        }),
      {
        editor: (path, check) => editFile(event.sender.id, path, check),
        folder: (path) => shell.showItemInFolder(path),
        viewer: async (path) => void (await shell.openPath(path)),
        refused: (reason) => dialog.showErrorBox('Could not open the path', reason),
      },
    ),
  );
  handle(channels.openPathIn, (event, place: OpenPlace, path: string, line: number | undefined) =>
    messageReply(() =>
      openInPlace(place, path, {
        folder: (path) => shell.showItemInFolder(path),
        editor: (path) => startEditor(event.sender.id, path, Number.isInteger(line) ? line : 1),
        browser: (address) => shell.openExternal(address),
        viewer: async (path) => {
          const failure = await shell.openPath(path);
          if (failure) throw new Error(failure);
        },
      }),
    ),
  );
  handle(channels.openPanel, () => showPanel());
  handle(channels.openMain, () => void showMain());
  // The minimize and the maximize of the title bar go through the window, so the
  // floating panel follows them as it follows the system buttons.
  handle(channels.windowMinimize, (event) =>
    BrowserWindow.fromWebContents(event.sender)?.minimize(),
  );
  handle(channels.windowToggleMaximize, (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window) toggleMaximize(window);
  });
  handle(channels.windowClose, (event) => BrowserWindow.fromWebContents(event.sender)?.close());
  handle(
    channels.windowIsMaximized,
    (event) => BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false,
  );
  const inboxWindow = (sender: Electron.WebContents) =>
    (sender === mainWindow?.webContents || sender === panelWindow?.webContents) &&
    isAppPage(sender.getURL());
  ipcMain.on(channels.showInbox, (event) => {
    if (event.sender !== panelWindow?.webContents || !inboxWindow(event.sender)) return;
    const target = showMain().webContents;
    inboxNavigation.open(target.id, () => target.send(channels.inbox, inbox.list(), true));
    leaveTour(target);
  });
  ipcMain.on(channels.inbox, (event) => {
    if (!inboxWindow(event.sender)) return;
    event.reply(channels.inbox, inbox.list());
    if (event.sender === mainWindow?.webContents) inboxNavigation.ready(event.sender.id);
  });
  ipcMain.on(channels.mark, (event, ids, read) => {
    if (inboxWindow(event.sender) && Array.isArray(ids) && typeof read === 'boolean')
      inbox.mark(ids, read);
  });
  ipcMain.on(channels.alertOpen, (event) => {
    if (event.sender === mainWindow?.webContents && inboxWindow(event.sender))
      alertNavigation.ready(event.sender.id);
  });
  ipcMain.on(channels.alertShownSession, (event, sessionId: string | null) => {
    if (isAppPage(event.sender.getURL()) && mainWindow && event.sender === mainWindow.webContents)
      shownSession = sessionId;
  });
  ipcMain.on(channels.alertShownProject, (event, projectId: string | null) => {
    if (isAppPage(event.sender.getURL()) && mainWindow && event.sender === mainWindow.webContents)
      shownProject = projectId;
  });
  handle(channels.requestShowSession, (_event, sessionId: string) => showSession(sessionId));
}

// On Wayland no window can keep itself above the others, so the app runs under
// XWayland when the floating panel needs that.
if (needsX11Restart(process.platform, process.env, process.argv, readX11Setting())) {
  restartUnderX11();
} else if (!app.requestSingleInstanceLock(thisCopy())) {
  app.quit();
} else {
  // The login shell can take seconds. Windows open while daemon and editor launches wait.
  const pathReady = takeLoginShellPath();
  const connection = new DaemonConnection({ cli: cli(), beforeStart: pathReady });
  const speech = new SpeechService({
    userData: app.getPath('userData'),
    punctuation: punctuationDir(),
    fork: () =>
      utilityProcess.fork(join(import.meta.dirname, 'speech.js'), [], {
        serviceName: 'sessionhub speech',
      }),
    ensureModel,
    channel: () => {
      const { port1, port2 } = new MessageChannelMain();
      return { worker: port1, page: port2 };
    },
  });
  const otherAudio =
    process.platform === 'linux'
      ? new OtherAudio(join(app.getPath('userData'), 'muted-audio.json'))
      : null;
  app.on('will-quit', (event) => {
    if (!otherAudio?.active) return;
    event.preventDefault();
    void otherAudio.dispose().finally(() => app.quit());
  });
  app.on('second-instance', (_event, _args, _folder, started) => {
    const next = replacement(started, mainHidden());
    if (next) {
      app.relaunch(next);
      app.quit();
    } else showMain();
  });
  app.on('before-quit', () => (quitting = true));
  app.on('window-all-closed', () => {
    connection.close();
    speech.dispose();
    app.quit();
  });
  app.on('web-contents-created', (_event, contents) => {
    const id = contents.id;
    contents.once('destroyed', () => {
      alertNavigation.closed(id);
      inboxNavigation.closed(id);
    });
    onPageEnd(contents, () => {
      alertNavigation.reset(id);
      inboxNavigation.reset(id);
      connection.forgetWindow(id);
      speech.forgetSender(id);
      otherAudio?.unmute(id);
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) =>
      callback(allowRequest(permission, details, isAppPage)),
    );
    session.defaultSession.setPermissionCheckHandler((_contents, permission, _origin, details) =>
      allowCheck(permission, details, isAppPage),
    );
    session.defaultSession.setDevicePermissionHandler(() => false);
    installMenu();
    const inbox = new Inbox(join(app.getPath('userData'), 'notifications.json'), (items) => {
      for (const [id, notification] of notifications) {
        if (isCurrentPopup(items, id, notification)) continue;
        notifications.delete(id);
        notification.close();
      }
      mainWindow?.webContents.send(channels.inbox, items);
      panelWindow?.webContents.send(channels.inbox, items);
    });
    registerIpc(connection, pathReady, inbox);
    registerSpeech(speech, otherAudio);
    void otherAudio?.recover();
    const syncGit = () => {
      void inbox
        .syncGit((keys) => connection.request('git.waiting', { keys }, 0))
        .catch(() => {
          // The next connection or Git change retries unread notices.
        });
    };
    const syncReviews = () => {
      void inbox
        .syncReviews((sessionIds) => connection.request('reviews.newComments', { sessionIds }, 0))
        .catch(() => {
          // The next connection or change of a review retries unread notices.
        });
    };
    const syncProjects = (recoverReviews = false) => {
      void inbox
        .syncProjects(
          (projectIds) => connection.request('projects.waiting', { projectIds, recoverReviews }, 0),
          recoverReviews,
        )
        .catch(() => {
          // The next connection or change of a project retries unread notices.
        });
    };
    const syncPrompts = () => {
      void inbox
        .syncPrompts(() => connection.request('sessions.list', {}, 0))
        .catch(() => {
          // The next connection or change of a session retries unread notices.
        });
    };
    const syncSessions = readLatest(async () =>
      showSessions(await connection.request('sessions.list', {}, 0)),
    );
    const syncConfig = () => {
      void connection
        .request('config.get', {}, 0)
        .then(({ theme, closeToTray, zoom }) => {
          void tray.sync(closeToTray !== false);
          // Without the icon, nothing leads back to a window that closed to the tray.
          if (closeToTray === false && mainHidden()) showMain();
          // An older daemon sends no zoom.
          setZoom(zoom ?? DEFAULT_ZOOM);
          daemonTheme = themeSettingsSchema.parse(theme);
          // The color shows beside the page while the window grows.
          mainWindow?.setBackgroundColor(windowBackground(daemonTheme));
        })
        .catch(() => {
          // The next connection or change of the configuration asks again.
        });
    };
    const trials = new ThemeTrials({
      canShow: () => !!mainWindow?.isVisible() && !mainWindow.isMinimized(),
      open: (proposal) => openThemeWindow(mainWindow!, proposal),
      look: (theme, kept) => {
        triedTheme = theme;
        broadcast(channels.themeTrial, theme, kept);
        if (kept) syncConfig();
      },
      send: (proposalId, answer) => connection.request('theme.answer', { proposalId, answer }, 0),
    });
    connection.on('state', (state) => {
      broadcast(channels.connection, state);
      if (state !== 'connected') {
        trials.end();
        showSessions(null);
      }
      if (state === 'connected') {
        syncSessions();
        syncPrompts();
        syncConfig();
        syncGit();
        syncReviews();
        syncProjects(true);
      }
    });
    connection.on('notification', (name, params) => {
      if (name === 'theme.proposed') return void trials.propose(params as ThemeProposal);
      if (name === 'theme.ended')
        return trials.end((params as Notifications['theme.ended']).proposalId);
      broadcast(channels.notification, name, params);
      if (name === 'changed') {
        const { topic, sessionId } = params as Notifications['changed'];
        if (topic === 'git') syncGit();
        if (topic === 'reviews') syncReviews();
        if (topic === 'projects') syncProjects();
        if (topic === 'sessions') {
          syncSessions();
          syncPrompts();
        }
        // A changed configuration arrives as this notice.
        if (topic === 'sessions' && !sessionId) syncConfig();
      }
      if (name === 'git.alert' || name === 'session.alert' || name === 'project.alert')
        void showAlert(connection, params as Alert, inbox);
    });
    void tray.sync(readSetting('closeToTray'));
    connection.connect();
    showMain();
    // A click on the Dock icon of macOS, where the app goes on after its window hides.
    app.on('activate', () => {
      if (!mainWindow || mainHidden()) showMain();
    });
  });
}
