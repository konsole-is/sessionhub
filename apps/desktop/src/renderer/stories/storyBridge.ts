import type { Config, MethodName, ParamsOf, ResultOf } from '@sessionhub/protocol';
import { FEATURES } from '@sessionhub/protocol';
import type { Bridge, SaveConfigResult, SpeechModelInfo } from '../../shared/bridge.ts';

export type StoryHandlers = {
  [M in MethodName]?: (params: ParamsOf<M>) => ResultOf<M> | Promise<ResultOf<M>>;
};

/** What a story gives the fake bridge, as the `bridge` parameter of the story. */
export interface StoryBridgeOptions {
  /** The answers of the daemon, by method. A method without a handler rejects. */
  handlers?: StoryHandlers;
  /** The value of `bridge().platform`. Linux when left out. */
  platform?: string;
  /** The speech models on disk. */
  speechModels?: SpeechModelInfo[];
  /** The version that the daemon reports. The version of the app, 0.0.0, when left out. */
  daemonVersion?: string;
}

/**
 * Installs a fake `window.sessionhub` for a story. It answers daemon calls from `handlers`,
 * saves every configuration, and does nothing for the window, clipboard and speech calls.
 * A saved configuration becomes the answer of `config.get`, so a story keeps an edit.
 */
export function installStoryBridge({
  handlers = {},
  platform = 'linux',
  speechModels = [],
  daemonVersion = '0.0.0',
}: StoryBridgeOptions = {}): Bridge {
  let models = speechModels;
  const answers: StoryHandlers = { ...handlers };
  const request = async (method: MethodName, params: unknown) => {
    const handler = answers[method] as ((params: unknown) => unknown) | undefined;
    if (!handler) throw new Error(`The story has no answer for ${method}.`);
    return handler(params);
  };
  const saveConfig = async (config: Config): Promise<SaveConfigResult> => {
    answers['config.get'] = () => config;
    return { saved: true, config };
  };
  const none = () => () => {};
  const bridge: Bridge = {
    platform,
    request: request as Bridge['request'],
    on: none,
    onConnection: (listener) => {
      listener('connected');
      return () => {};
    },
    daemonInfo: async () => ({ app: '0.0.0', daemon: daemonVersion, features: [...FEATURES] }),
    restartDaemon: async () => false,
    clipboard: {
      readText: async () => '',
      writeText: async () => {},
      hasOnlyImage: async () => false,
    },
    openUrl: async () => {},
    revealProjectFile: async () => {},
    openPath: async () => {},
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
    },
    saveConfig,
    startTheme: null,
    showSession: async () => {},
    onShowSession: none,
    speech: {
      start: () => new Promise<void>(() => {}),
      pushAudio: () => {},
      stop: async () => {},
      cancel: async () => {},
      onEvent: none,
      listModels: async () => models,
      deleteModel: async (model) => {
        models = models.filter((info) => info.id !== model);
      },
      requestMicrophone: async () => true,
    },
    onThemeTrial: () => () => {},
    alerts: {
      showInbox: () => {},
      onInbox: () => () => {},
      mark: () => {},
      setShownSession: () => {},
      onOpen: none,
      onPlaySound: none,
    },
  };
  window.sessionhub = bridge;
  return bridge;
}
