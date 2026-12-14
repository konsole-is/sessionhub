import type {
  MethodName,
  NotificationName,
  Notifications,
  ParamsOf,
  ResultOf,
} from '@sessionhub/protocol';

export type ConnectionState = 'connecting' | 'connected' | 'disconnected';

/** The API that the preload script gives the renderer as `window.sessionhub`. */
export interface Bridge {
  /** The value of `process.platform` in the main process, such as "linux" or "darwin". */
  platform: string;
  request<M extends MethodName>(method: M, params: ParamsOf<M>): Promise<ResultOf<M>>;
  on<N extends NotificationName>(name: N, listener: (params: Notifications[N]) => void): () => void;
  /** Calls the listener now with the current state, and again on each change. */
  onConnection(listener: (state: ConnectionState) => void): () => void;
  clipboard: {
    readText(): Promise<string>;
    writeText(text: string): Promise<void>;
    /** True when the clipboard holds an image and no text. */
    hasOnlyImage(): Promise<boolean>;
  };
  openUrl(url: string): Promise<void>;
  openPath(path: string): Promise<void>;
  openPanel(): Promise<void>;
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
  clipboardRead: 'sessionhub:clipboard-read',
  clipboardWrite: 'sessionhub:clipboard-write',
  clipboardOnlyImage: 'sessionhub:clipboard-only-image',
  openUrl: 'sessionhub:open-url',
  openPath: 'sessionhub:open-path',
  openPanel: 'sessionhub:open-panel',
  showSession: 'sessionhub:show-session',
} as const;
