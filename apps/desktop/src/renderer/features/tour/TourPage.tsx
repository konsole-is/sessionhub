import { useState } from 'react';
import { App } from '../../App.tsx';
import { InTour } from './in-tour.ts';
import type { Tour, TourAction } from './tour.ts';
import { TourLayer } from './TourLayer.tsx';

/** The app at the place of each stop, with the card over it. It needs the bridge of `startDemo`. */
export function TourPage({
  tour,
  startAt = 0,
  onLeave,
}: {
  tour: Tour;
  startAt?: number;
  onLeave: (action: TourAction | null) => void;
}) {
  const [index, setIndex] = useState(startAt);
  return (
    <>
      <InTour value={true}>
        <App tourPlace={tour.stops[index]!.place} />
      </InTour>
      <TourLayer stops={tour.stops} index={index} onIndex={setIndex} onLeave={onLeave} />
    </>
  );
}
