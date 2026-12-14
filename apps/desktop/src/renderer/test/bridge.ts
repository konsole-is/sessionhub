import { vi } from 'vitest';
import type { MethodName, ParamsOf, ResultOf } from '@sessionhub/protocol';
import type { Bridge } from '../../shared/bridge.ts';

type Handlers = { [M in MethodName]?: (params: ParamsOf<M>) => ResultOf<M> | Promise<ResultOf<M>> };

/** Installs a fake `window.sessionhub`. A method without a handler rejects. */
export function installBridge(handlers: Handlers = {}) {
  const request = vi.fn(async (method: MethodName, params: unknown) => {
    const handler = handlers[method] as ((params: unknown) => unknown) | undefined;
    if (!handler) throw new Error(`no handler for ${method}`);
    return handler(params);
  });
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
    openUrl: async () => {},
    openPath: async () => {},
    openPanel: async () => {},
    showSession: async () => {},
    onShowSession: () => () => {},
  } as unknown as Bridge;
  window.sessionhub = bridge;
  return { request };
}
