import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { connectQueries } from '../api/queries.ts';
import { Button } from '../components/Button.tsx';
import { settingsTabs } from '../features/settings/tabs.ts';
import { startDemo } from '../features/tour/start-demo.ts';
import type { Tour, TourAction } from '../features/tour/tour.ts';
import { TourPage } from '../features/tour/TourPage.tsx';

const labelOf = ({ settings }: TourAction) => settingsTabs.find(({ id }) => id === settings)!.label;

/** One run of the tour. It installs a bridge of its own before the app asks for data. */
function Run({
  tour,
  startAt,
  onLeave,
}: {
  tour: Tour;
  startAt: number;
  onLeave: (action: TourAction | null) => void;
}) {
  const client = useQueryClient();
  const [ready] = useState(() => {
    window.sessionhub = startDemo(tour).bridge;
    client.clear();
    return true;
  });
  useEffect(() => connectQueries(client), [client]);
  return ready && <TourPage tour={tour} startAt={startAt} onLeave={onLeave} />;
}

/** A tour from the stop `stop` on, with a way to take it again after it ends. */
export function TourStory({ tour, stop }: { tour: Tour; stop?: string }) {
  const startAt = Math.max(
    tour.stops.findIndex(({ id }) => id === stop),
    0,
  );
  const [run, setRun] = useState(0);
  const [left, setLeft] = useState<string | null>(null);
  if (left !== null)
    return (
      <div style={{ display: 'grid', placeContent: 'center', gap: 16, height: '100vh' }}>
        <p>{left}</p>
        <Button
          variant="primary"
          onClick={() => {
            setRun(run + 1);
            setLeft(null);
          }}
        >
          Start again
        </Button>
      </div>
    );
  return (
    <Run
      key={run}
      tour={tour}
      startAt={startAt}
      onLeave={(action) =>
        setLeft(
          action
            ? `The tour closed. The app now opens Settings at ${labelOf(action)}.`
            : 'The tour closed. The app now shows your own sessions.',
        )
      }
    />
  );
}
