import type {
  Config,
  GitAlert,
  MethodName,
  NotificationName,
  Notifications,
  ParamsOf,
  ProjectAlert,
  ResultOf,
  SessionAlert,
  SpeechModelId,
} from '@sessionhub/protocol';
import type { Theme, ThemeSettings } from '@sessionhub/protocol/themes';

export type NoticeSource =
  | ({ kind: 'git' } & Pick<GitAlert, 'sessionId' | 'key' | 'entry' | 'entries'>)
  | ({ kind: 'session' } & Pick<
      SessionAlert,
      'sessionId' | 'tab' | 'prompt' | 'questionGroupId' | 'advice'
    >)
  | ({ kind: 'project' } & Pick<ProjectAlert, 'projectId' | 'item'>)
  | ({ kind: 'review'; sessionId: string } & Required<SessionAlert>['review']);

export interface Notice {
  id: string;
  at: number;
  title: string;
  body: string;
  read: boolean;
  source: NoticeSource;
}

export type ConnectionState = 'connecting' | 'connected' | 'disconnected';

/**
 * The version of the app, and of the daemon that answered last (null before one did), with the
 * features that this daemon named. A daemon from before the features names none.
 */
export interface DaemonInfo {
  app: string;
  daemon: string | null;
  features: string[];
}

/**
 * What a save of the configuration did. `config` is the configuration in force afterwards, or
 * null when the daemon did not answer. `error` says why a value was refused or the write
 * failed. A result without `saved` and without `error` is a save that the owner cancelled.
 */
export interface SaveConfigResult {
  saved: boolean;
  config: Config | null;
  error?: string;
}

export type SpeechErrorReason = 'download' | 'engine';

/** What the speech engine tells the page that started a run. */
export type SpeechEvent =
  | { type: 'downloading'; model: SpeechModelId; received: number; total: number }
  | { type: 'final'; text: string }
  | { type: 'error'; reason: SpeechErrorReason; message: string };

/** A speech model that is on disk. */
export interface SpeechModelInfo {
  id: SpeechModelId;
  /** Bytes on disk. */
  bytes: number;
}

/**
 * Speech to text. A run is one listening, from `start` to its `final` event. One run is open at a
 * time in the whole app.
 */
export interface SpeechBridge {
  /**
   * Resolves once the model is on disk and the page can send audio, even while the engine
   * loads. Rejects on cancellation, a busy window, or a failed start. A later load failure
   * ends the run with an error event.
   */
  start(model: SpeechModelId): Promise<void>;
  /** 16 kHz mono samples of the open run. Ignored when no run is open. */
  pushAudio(samples: Float32Array): void;
  /** Ends the open run. The engine decodes the rest and sends one `final` event. */
  stop(): Promise<void>;
  /** Drops the open run, or the start that waits, without a `final` event. */
  cancel(): Promise<void>;
  onEvent(listener: (event: SpeechEvent) => void): () => void;
  listModels(): Promise<SpeechModelInfo[]>;
  deleteModel(model: SpeechModelId): Promise<void>;
  /** On macOS, asks the system for access to the microphone. Resolves true on other systems. */
  requestMicrophone(): Promise<boolean>;
  /**
   * With true, silences other apps. With false, brings their sound back once a headset had time
   * to leave call mode, so call it after the microphone closes. Does nothing outside Linux.
   */
  muteOthers(muted: boolean): Promise<void>;
}

/** Where a file opens outside the app. `folder` is the file manager, `viewer` the desktop app. */
export type OpenPlace = 'browser' | 'editor' | 'folder' | 'viewer';

/** The API that the preload script gives the renderer as `window.sessionhub`. */
export interface Bridge {
  revealProjectFile(params: ParamsOf<'projects.file'>): Promise<void>;
  pickProjectFile?: () => Promise<string | null>;
  /** The value of `process.platform` in the main process, such as "linux" or "darwin". */
  platform: string;
  /** Rejects with `{ message, code }`, not an Error, when the daemon refuses the call. */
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
  /**
   * Lets the daemon find a program that the user installed while the app runs. Restarts the daemon,
   * unless a session or a terminal is live. Resolves whether the daemon restarts. On Windows, the
   * user must first close and open the app, because a running app keeps the PATH of its start there.
   */
  lookAgain(): Promise<boolean>;
  /** Asks the owner for a folder. Resolves its path, or null when the owner cancels. */
  pickFolder(): Promise<string | null>;
  clipboard: {
    readText(): Promise<string>;
    writeText(text: string): Promise<void>;
    /** True when the clipboard holds an image and no text. */
    hasOnlyImage(): Promise<boolean>;
  };
  openUrl(url: string): Promise<void>;
  /**
   * Opens text in the configured editor, uses the desktop viewer for media and reveals unknown
   * files. On Windows, refuses a network share without a folder of the session, with a message.
   */
  openPath(sessionId: string, path: string): Promise<void>;
  /**
   * Opens a file in the place that the owner chose. `browser` takes only an HTML file, and
   * `line` is for `editor`. Rejects with the reason when the file did not open.
   */
  openPathIn(place: OpenPlace, path: string, line?: number): Promise<void>;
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
    /** The first close of the main window waits for the owner. `close` then goes through. */
    onCloseNotice(listener: (notice: CloseNotice) => void): () => void;
    /** The window closed to the tray: nobody sees the page, which goes on. */
    onHide(listener: () => void): () => void;
  };
  /**
   * Saves the settings of `config` that differ from `base`, the configuration that the page read.
   * The window cannot call `config.set`: this goes through the main process, which asks the owner
   * in a native dialog first when a command setting changed.
   */
  saveConfig(config: Config, base: Config): Promise<SaveConfigResult>;
  /** The theme settings that the app knew when the page started, or null when unknown. */
  startTheme: ThemeSettings | null;
  /** Brings the main window forward and shows a session in it. */
  showSession(sessionId: string): Promise<void>;
  onShowSession(listener: (sessionId: string) => void): () => void;
  /** The owner clicked a notification during a tour, whose page cannot show it. */
  onLeaveTour(listener: () => void): () => void;
  speech: SpeechBridge;
  /**
   * Gives the look that the owner tries, also one from before the call, and null when the trial
   * ends. `kept` tells that the look is in the configuration now.
   */
  onThemeTrial(listener: (theme: Theme | null, kept: boolean) => void): () => void;
  alerts: {
    showInbox(): void;
    onInbox(listener: (items: Notice[], open?: boolean) => void): () => void;
    mark(ids: string[], read: boolean): void;
    /** Tells the main process which session the main window shows, or null. */
    setShownSession(sessionId: string | null): void;
    /** Tells the main process which project the main window shows, or null. */
    setShownProject(projectId: string | null): void;
    /** The owner clicked the notification of an alert: show its entry. */
    onOpen(listener: (source: NoticeSource, noticeId: string) => void): () => void;
    /** Plays a sound of the app for a notification. */
    onPlaySound(
      listener: (sound: Config['reviews']['notifications']['soundName']) => void,
    ): () => void;
  };
}

/** What goes on after the main window closes. */
export interface CloseNotice {
  /** Whether the app stays in the tray. Otherwise it ends. */
  tray: boolean;
  /** The number of agents at work. */
  working: number;
}

/** IPC channel names shared by the main process and the preload script. */
export const channels = {
  request: 'sessionhub:request',
  notification: 'sessionhub:notification',
  connection: 'sessionhub:connection',
  connectionState: 'sessionhub:connection-state',
  daemonInfo: 'sessionhub:daemon-info',
  restartDaemon: 'sessionhub:restart-daemon',
  lookAgain: 'sessionhub:look-again',
  pickFolder: 'sessionhub:pick-folder',
  clipboardRead: 'sessionhub:clipboard-read',
  clipboardWrite: 'sessionhub:clipboard-write',
  clipboardOnlyImage: 'sessionhub:clipboard-only-image',
  openUrl: 'sessionhub:open-url',
  openPath: 'sessionhub:open-path',
  openPathIn: 'sessionhub:open-path-in',
  openPanel: 'sessionhub:open-panel',
  openMain: 'sessionhub:open-main',
  windowMinimize: 'sessionhub:window-minimize',
  windowToggleMaximize: 'sessionhub:window-toggle-maximize',
  windowClose: 'sessionhub:window-close',
  windowIsMaximized: 'sessionhub:window-is-maximized',
  /** The main process tells a window that it was maximized (true) or restored (false). */
  windowMaximized: 'sessionhub:window-maximized',
  /** The main process holds back the first close, for a notice in the main window. */
  windowCloseNotice: 'sessionhub:window-close-notice',
  /** The main process tells the main window that it closed to the tray. */
  windowHide: 'sessionhub:window-hide',
  saveConfig: 'sessionhub:save-config',
  /** The page asks for the theme settings before it draws. The answer is synchronous. */
  startTheme: 'sessionhub:start-theme',
  /** The renderer asks the main process to show a session. */
  requestShowSession: 'sessionhub:request-show-session',
  /** The main process tells the main window to show a session. */
  showSession: 'sessionhub:show-session',
  /** The main process tells the main window to end its tour. */
  leaveTour: 'sessionhub:leave-tour',
  speechStart: 'sessionhub:speech-start',
  speechCancel: 'sessionhub:speech-cancel',
  /** The main process sends a speech event to the page that started the run. */
  speechEvent: 'sessionhub:speech-event',
  speechListModels: 'sessionhub:speech-list-models',
  speechDeleteModel: 'sessionhub:speech-delete-model',
  revealProjectFile: 'sessionhub:reveal-project-file',
  pickProjectFile: 'sessionhub:pick-project-file',
  speechRequestMicrophone: 'sessionhub:speech-request-microphone',
  speechMuteOthers: 'sessionhub:speech-mute-others',
  /** The main process gives the page the port that carries the audio of a run. */
  speechPort: 'sessionhub:speech-port',
  /** The main window tells the main process which session it shows. */
  alertShownSession: 'sessionhub:alert-shown-session',
  alertShownProject: 'sessionhub:alert-shown-project',
  inbox: 'sessionhub:inbox',
  showInbox: 'sessionhub:show-inbox',
  mark: 'sessionhub:mark',
  /** The main process tells the main window to show the entry of a clicked notification. */
  alertOpen: 'sessionhub:alert-open',
  /** The main process asks a window to play the sound of a notification. */
  alertPlaySound: 'sessionhub:alert-play-sound',
  /** The main process gives every window the look that the owner tries. A new page asks for it. */
  themeTrial: 'sessionhub:theme-trial',
} as const;
