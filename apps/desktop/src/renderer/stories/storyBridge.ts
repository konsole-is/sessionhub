import type { Bridge } from '../../shared/bridge.ts';
import {
  createFakeBridge,
  type FakeBridgeOptions,
  type FakeHandlers,
} from '../demo/fake-bridge.ts';

export type StoryHandlers = FakeHandlers;
/** What a story gives the fake bridge, as the `bridge` parameter of the story. */
export type StoryBridgeOptions = FakeBridgeOptions;

/** Installs a fake `window.sessionhub` for a story. */
export function installStoryBridge(options: StoryBridgeOptions = {}): Bridge {
  const { bridge } = createFakeBridge(options);
  window.sessionhub = bridge;
  return bridge;
}
