import { vi } from 'vitest';
import type { Config, MethodName, ParamsOf, ResultOf } from '@sessionhub/protocol';
import { FEATURES } from '@sessionhub/protocol';
import type {
  CloseNotice,
  Bridge,
  Notice,
  NoticeSource,
  SaveConfigResult,
} from '../../shared/bridge.ts';
import { fakeSpeech } from './speech.ts';

type Handlers = { [M in MethodName]?: (params: ParamsOf<M>) => ResultOf<M> | Promise<ResultOf<M>> };

/**
 * Installs a fake `window.sessionhub`. The install status defaults to no integrations, and
 * other missing handlers reject. `speech` is a fakeSpeech, which tests drive through its `ready`,
 * `fail` and `emit`.
 */
export function installBridge(handlers: Handlers = {}) {
  const request = vi.fn(async (method: MethodName, params: unknown) => {
    const handler = handlers[method] as ((params: unknown) => unknown) | undefined;
    if (!handler && method === 'install.status') return [];
    if (!handler) throw new Error(`no handler for ${method}`);
    return handler(params);
  });
  let maximized = false;
  const maximizedListeners = new Set<(maximized: boolean) => void>();
  /** Reports a maximize (true) or a restore (false), as the main process does. */
  const setMaximized = (value: boolean) => {
    maximized = value;
    for (const listener of maximizedListeners) listener(value);
  };
  const closeNotices = new Set<(notice: CloseNotice) => void>();
  const hides = new Set<() => void>();
  /** Holds back the first close of the window, as the main process does. */
  const noticeClose = (notice: CloseNotice) => {
    for (const listener of closeNotices) listener(notice);
  };
  /** Closes the window to the tray. */
  const hideWindow = () => {
    for (const listener of hides) listener();
  };
  const appWindow = {
    minimize: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    onMaximized: (listener: (maximized: boolean) => void) => {
      maximizedListeners.add(listener);
      listener(maximized);
      return () => void maximizedListeners.delete(listener);
    },
    onCloseNotice: (listener: (notice: CloseNotice) => void) => {
      closeNotices.add(listener);
      return () => void closeNotices.delete(listener);
    },
    onHide: (listener: () => void) => {
      hides.add(listener);
      return () => void hides.delete(listener);
    },
  };
  const openMain = vi.fn(async () => {});
  /** Saves every configuration, as the main process does when no command changed. */
  const saveConfig = vi.fn(async (config: Config): Promise<SaveConfigResult> => ({
    saved: true,
    config,
  }));
  const speech = fakeSpeech();
  const openUrl = vi.fn(async (_url: string) => {});
  const themeTrials = new Set<Parameters<Bridge['onThemeTrial']>[0]>();
  /** Tells the page about a look to try, as the main process does. */
  const tryTheme: Parameters<Bridge['onThemeTrial']>[0] = (theme, kept) => {
    for (const listener of themeTrials) listener(theme, kept);
  };
  const alerts = {
    setShownSession: vi.fn((_sessionId: string | null) => {}),
    setShownProject: vi.fn((_projectId: string | null) => {}),
    mark: vi.fn(),
    inbox: new Set<(items: Notice[]) => void>(),
    listeners: new Set<(source: NoticeSource, noticeId: string) => void>(),
    /** Opens an alert as a click on its notification does. */
    open(source: NoticeSource, noticeId: string) {
      for (const listener of alerts.listeners) listener(source, noticeId);
    },
  };
  const bridge = {
    platform: 'linux',
    startTheme: null,
    request,
    on: () => () => {},
    onConnection: () => () => {},
    daemonInfo: async () => ({ app: '0.0.0', daemon: '0.0.0', features: [...FEATURES] }),
    restartDaemon: vi.fn(async () => true),
    lookAgain: async () => false,
    pickFolder: async () => null,
    clipboard: {
      readText: async () => '',
      writeText: async () => {},
      hasOnlyImage: async () => false,
    },
    openUrl,
    revealProjectFile: async () => {},
    openPath: async () => {},
    openPathIn: async () => {},
    openPanel: async () => {},
    openMain,
    appWindow,
    saveConfig,
    showSession: async () => {},
    onShowSession: () => () => {},
    onLeaveTour: () => () => {},
    speech: speech.speech,
    onThemeTrial(listener: typeof tryTheme) {
      themeTrials.add(listener);
      return () => void themeTrials.delete(listener);
    },
    alerts: {
      showInbox: () => {},
      onInbox: (listener: (items: Notice[]) => void) => {
        alerts.inbox.add(listener);
        return () => void alerts.inbox.delete(listener);
      },
      mark: alerts.mark,
      setShownSession: alerts.setShownSession,
      setShownProject: alerts.setShownProject,
      onOpen: (listener: (source: NoticeSource, noticeId: string) => void) => {
        alerts.listeners.add(listener);
        return () => void alerts.listeners.delete(listener);
      },
      onPlaySound: () => () => {},
    },
  } as unknown as Bridge;
  window.sessionhub = bridge;
  return {
    request,
    appWindow,
    openMain,
    setMaximized,
    noticeClose,
    hideWindow,
    saveConfig,
    speech,
    openUrl,
    alerts,
    tryTheme,
  };
}
