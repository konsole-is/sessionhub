import { createFakeBridge, type FakeBridge, type FakeHandlers } from '../../demo/fake-bridge.ts';
import type { Tour } from './tour.ts';

/** Makes the bridge of one run of `tour`, with new demo data. `handlers` adds answers of its own. */
export function startDemo(tour: Tour, handlers: FakeHandlers = {}): FakeBridge {
  const fake: FakeBridge = createFakeBridge({
    handlers: { ...tour.world((name, params) => fake.emit(name, params)), ...handlers },
  });
  fake.bridge.speech.start = async () => {
    throw new Error('The demo does not listen. In your own session, this types what you say.');
  };
  return fake;
}
