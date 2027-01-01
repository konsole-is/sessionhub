import type { Bridge } from '../../shared/bridge.ts';
import {
  createFakeBridge,
  type FakeBridgeOptions,
  type FakeHandlers,
} from '../demo/fake-bridge.ts';

export type StoryHandlers = FakeHandlers;
/** What a story gives the fake bridge, as the `bridge` parameter of the story. */
export type StoryBridgeOptions = Omit<FakeBridgeOptions, 'handlers'> & {
  /** A factory starts each visit to an interactive story with fresh data. */
  handlers?: StoryHandlers | (() => StoryHandlers);
};

/** Installs a fake `window.sessionhub` for a story. */
export function installStoryBridge(options: StoryBridgeOptions = {}): Bridge {
  const { handlers, ...rest } = options;
  const { bridge } = createFakeBridge({
    ...rest,
    handlers: typeof handlers === 'function' ? handlers() : (handlers ?? {}),
  });
  window.sessionhub = bridge;
  return bridge;
}
