import type {
  Config,
  MethodName,
  NotificationName,
  Notifications,
  ParamsOf,
  ResultOf,
} from '@sessionhub/protocol';
import { FEATURES } from '@sessionhub/protocol';
import type {
  Bridge,
  ConnectionState,
  SaveConfigResult,
  SpeechModelInfo,
} from '../../shared/bridge.ts';

export type FakeHandlers = {
  [M in MethodName]?: (params: ParamsOf<M>) => ResultOf<M> | Promise<ResultOf<M>>;
};

/** What the fake bridge answers with. */
export interface FakeBridgeOptions {
  /** Use a factory for fresh data and notifications on each visit. */
  handlers?: FakeHandlers | ((emit: FakeBridge['emit']) => FakeHandlers);
  /** The value of `bridge().platform`. Linux when left out. */
  platform?: string;
  /** The speech models on disk. */
  speechModels?: SpeechModelInfo[];
  /** The version that the daemon reports. The version of the app, 0.0.0, when left out. */
  daemonVersion?: string;
  /** Whether Look again restarts the daemon. It refuses when left out. */
  lookAgain?: () => boolean;
  /** The folder that the user picks in the dialog of the system. Null cancels. */
  pickFolder?: () => string | null;
}

export interface FakeBridge {
  bridge: Bridge;
  /** Sends a notification of the daemon to the listeners of `bridge.on`. */
  emit: <N extends NotificationName>(name: N, params: Notifications[N]) => void;
}

/**
 * Makes a bridge that needs no main process and no daemon. It answers daemon calls from
 * `handlers`, saves every configuration, and does nothing for the window, clipboard and speech
 * calls. A saved configuration becomes the answer of `config.get`, so an edit stays.
 */
export function createFakeBridge({
  handlers = {},
  platform = 'linux',
  speechModels = [],
  daemonVersion = '0.0.0',
  lookAgain = () => false,
  pickFolder = () => null,
}: FakeBridgeOptions = {}): FakeBridge {
  let models = speechModels;
  const listeners: { [N in NotificationName]?: Set<(params: Notifications[N]) => void> } = {};
  const listenersOf = <N extends NotificationName>(name: N) =>
    (listeners[name] ??= new Set() as NonNullable<(typeof listeners)[N]>);
  const emit: FakeBridge['emit'] = (name, params) => {
    for (const listener of listenersOf(name)) listener(params);
  };
  const answers: FakeHandlers = { ...(typeof handlers === 'function' ? handlers(emit) : handlers) };
  const request = async (method: MethodName, params: unknown) => {
    const handler = answers[method] as ((params: unknown) => unknown) | undefined;
    if (!handler) throw new Error(`The fake bridge has no answer for ${method}.`);
    return handler(params);
  };
  const saveConfig = async (config: Config): Promise<SaveConfigResult> => {
    answers['config.get'] = () => config;
    return { saved: true, config };
  };
  const none = () => () => {};
  const connections = new Set<(state: ConnectionState) => void>();
  const bridge: Bridge = {
    platform,
    request: request as Bridge['request'],
    on: (name, listener) => {
      const own = listenersOf(name);
      own.add(listener);
      return () => void own.delete(listener);
    },
    onConnection: (listener) => {
      listener('connected');
      connections.add(listener);
      return () => void connections.delete(listener);
    },
    daemonInfo: async () => ({ app: '0.0.0', daemon: daemonVersion, features: [...FEATURES] }),
    restartDaemon: async () => false,
    lookAgain: async () => {
      if (!lookAgain()) return false;
      for (const listener of connections) listener('connecting');
      setTimeout(() => {
        for (const listener of connections) listener('connected');
      }, 600);
      return true;
    },
    pickFolder: async () => pickFolder(),
    clipboard: {
      readText: async () => '',
      writeText: async () => {},
      hasOnlyImage: async () => false,
    },
    openUrl: async () => {},
    revealProjectFile: async () => {},
    openPath: async () => {},
    openPathIn: async () => {},
    openPanel: async () => {},
    openMain: async () => {},
    appWindow: {
      minimize: async () => {},
      toggleMaximize: async () => {},
      close: async () => {},
      onMaximized: (listener) => {
        listener(false);
        return () => {};
      },
      onCloseNotice: none,
      onHide: none,
    },
    saveConfig,
    startTheme: null,
    showSession: async () => {},
    onShowSession: none,
    onLeaveTour: none,
    speech: {
      start: () => new Promise<void>(() => {}),
      pushAudio: () => {},
      stop: async () => {},
      cancel: async () => {},
      muteOthers: async () => {},
      onEvent: none,
      listModels: async () => models,
      deleteModel: async (model) => {
        models = models.filter((info) => info.id !== model);
      },
      requestMicrophone: async () => true,
    },
    onThemeTrial: none,
    alerts: {
      showInbox: () => {},
      onInbox: () => () => {},
      mark: () => {},
      setShownSession: () => {},
      setShownProject: () => {},
      onOpen: none,
      onPlaySound: none,
    },
  };
  return { bridge, emit };
}
