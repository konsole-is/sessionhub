import { vi } from 'vitest';
import type { Config, MethodName, ParamsOf, ResultOf } from '@sessionhub/protocol';
import type { Bridge, SaveConfigResult } from '../../shared/bridge.ts';
import { fakeSpeech } from './speech.ts';

type Handlers = { [M in MethodName]?: (params: ParamsOf<M>) => ResultOf<M> | Promise<ResultOf<M>> };

/**
 * Installs a fake `window.sessionhub`. A method without a handler rejects. `speech` is a
 * fakeSpeech, which tests drive through its `ready`, `fail` and `emit`.
 */
export function installBridge(handlers: Handlers = {}) {
  const request = vi.fn(async (method: MethodName, params: unknown) => {
    const handler = handlers[method] as ((params: unknown) => unknown) | undefined;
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
  const appWindow = {
    minimize: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    onMaximized: (listener: (maximized: boolean) => void) => {
      maximizedListeners.add(listener);
      listener(maximized);
      return () => void maximizedListeners.delete(listener);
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
  const bridge = {
    platform: 'linux',
    request,
    on: () => () => {},
    onConnection: () => () => {},
    daemonInfo: async () => ({ app: '0.0.0', daemon: '0.0.0' }),
    restartDaemon: vi.fn(async () => true),
    clipboard: {
      readText: async () => '',
      writeText: async () => {},
      hasOnlyImage: async () => false,
    },
    openUrl,
    openPath: async () => {},
    openPanel: async () => {},
    openMain,
    appWindow,
    saveConfig,
    showSession: async () => {},
    onShowSession: () => () => {},
    speech: speech.speech,
  } as unknown as Bridge;
  window.sessionhub = bridge;
  return { request, appWindow, openMain, setMaximized, saveConfig, speech, openUrl };
}
