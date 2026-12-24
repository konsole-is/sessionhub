import { createFakeBridge, type FakeBridge } from '../../demo/fake-bridge.ts';
import type { Tour } from './tour.ts';

/** Makes the bridge of one run of `tour`, with new demo data. */
export function startDemo(tour: Tour): FakeBridge {
  const fake: FakeBridge = createFakeBridge({
    handlers: tour.world((name, params) => fake.emit(name, params)),
  });
  fake.bridge.speech.start = async () => {
    throw new Error('The demo does not listen. In your own session, this types what you say.');
  };
  return fake;
}
