import type {
  Config,
  MethodName,
  NotificationName,
  Notifications,
  ParamsOf,
  ResultOf,
} from '@sessionhub/protocol';

export type ConnectionState = 'connecting' | 'connected' | 'disconnected';

/** The version of the app, and of the daemon that answered last (null before one did). */
export interface DaemonInfo {
  app: string;
  daemon: string | null;
}

/**
 * What a save of the configuration did. `config` is the configuration in force afterwards, or
 * null when the daemon did not answer. `error` says why a value was refused or the write
 * failed, and `field` is the dotted path of a refused value, such as `terminal.fontSize`. A
 * result without `saved` and without `error` is a save that the owner cancelled.
 */
export interface SaveConfigResult {
  saved: boolean;
  config: Config | null;
  error?: string;
  field?: string;
}

/** The API that the preload script gives the renderer as `window.sessionhub`. */
export interface Bridge {
  /** The value of `process.platform` in the main process, such as "linux" or "darwin". */
  platform: string;
  request<M extends MethodName>(method: M, params: ParamsOf<M>): Promise<ResultOf<M>>;
  on<N extends NotificationName>(name: N, listener: (params: Notifications[N]) => void): () => void;
  /** Calls the listener now with the current state, and again on each change. */
  onConnection(listener: (state: ConnectionState) => void): () => void;
  /** A daemon version that differs from the app version can lack methods that the app calls. */
  daemonInfo(): Promise<DaemonInfo>;
  /**
   * Restarts the daemon, which stops every session. When that cuts work off, the app asks
   * the owner first. Resolves whether the daemon restarts.
   */
  restartDaemon(): Promise<boolean>;
  clipboard: {
    readText(): Promise<string>;
    writeText(text: string): Promise<void>;
    /** True when the clipboard holds an image and no text. */
    hasOnlyImage(): Promise<boolean>;
  };
  openUrl(url: string): Promise<void>;
  /** Opens a plain document, data file or folder with its default app. Any other path is shown in its folder. */
  openPath(path: string): Promise<void>;
  openPanel(): Promise<void>;
  /** Brings the main window forward, and opens it when it is closed. */
  openMain(): Promise<void>;
  /** The window of the page that calls it, for the title bar that the app draws. */
  appWindow: {
    /** Minimizes the window, as the system button does, so the floating panel can follow. */
    minimize(): Promise<void>;
    /** Restores a maximized window, and maximizes any other. */
    toggleMaximize(): Promise<void>;
    close(): Promise<void>;
    /** Calls the listener now with whether the window is maximized, and again on each change. */
    onMaximized(listener: (maximized: boolean) => void): () => void;
  };
  /**
   * Saves the whole configuration. The window cannot call `config.set`: this goes through the
   * main process, which asks the owner in a native dialog first when a command setting changed.
   */
  saveConfig(config: Config): Promise<SaveConfigResult>;
  /** Brings the main window forward and shows a session in it. */
  showSession(sessionId: string): Promise<void>;
  onShowSession(listener: (sessionId: string) => void): () => void;
}

/** IPC channel names shared by the main process and the preload script. */
export const channels = {
  request: 'sessionhub:request',
  notification: 'sessionhub:notification',
  connection: 'sessionhub:connection',
  connectionState: 'sessionhub:connection-state',
  daemonInfo: 'sessionhub:daemon-info',
  restartDaemon: 'sessionhub:restart-daemon',
  clipboardRead: 'sessionhub:clipboard-read',
  clipboardWrite: 'sessionhub:clipboard-write',
  clipboardOnlyImage: 'sessionhub:clipboard-only-image',
  openUrl: 'sessionhub:open-url',
  openPath: 'sessionhub:open-path',
  openPanel: 'sessionhub:open-panel',
  openMain: 'sessionhub:open-main',
  windowMinimize: 'sessionhub:window-minimize',
  windowToggleMaximize: 'sessionhub:window-toggle-maximize',
  windowClose: 'sessionhub:window-close',
  windowIsMaximized: 'sessionhub:window-is-maximized',
  /** The main process tells a window that it was maximized (true) or restored (false). */
  windowMaximized: 'sessionhub:window-maximized',
  saveConfig: 'sessionhub:save-config',
  /** The renderer asks the main process to show a session. */
  requestShowSession: 'sessionhub:request-show-session',
  /** The main process tells the main window to show a session. */
  showSession: 'sessionhub:show-session',
} as const;
