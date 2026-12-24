import { useQueryClient } from '@tanstack/react-query';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useState } from 'react';
import { connectQueries } from '../../api/queries.ts';
import { Button } from '../../components/Button.tsx';
import { sessionsTour } from './sessions-tour.tsx';
import { startDemo } from './start-demo.ts';
import type { TourAction } from './tour.ts';
import { TourPage } from './TourPage.tsx';

/** One run of the tour. It installs a bridge of its own before the app asks for data. */
function Run({
  startAt,
  onLeave,
}: {
  startAt: number;
  onLeave: (action: TourAction | null) => void;
}) {
  const client = useQueryClient();
  const [ready] = useState(() => {
    window.sessionhub = startDemo(sessionsTour).bridge;
    client.clear();
    return true;
  });
  useEffect(() => connectQueries(client), [client]);
  return ready && <TourPage tour={sessionsTour} startAt={startAt} onLeave={onLeave} />;
}

function Story({ startAt = 0 }: { startAt?: number }) {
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
      startAt={startAt}
      onLeave={(action) =>
        setLeft(
          action
            ? 'The tour closed. The app now opens the auto-fix tab of Settings.'
            : 'The tour closed. The app now shows your own sessions.',
        )
      }
    />
  );
}

const meta: Meta<typeof Story> = { title: 'Tour/Sessions', component: Story };
export default meta;
type TourStory = StoryObj<typeof Story>;

const from = (id: string): TourStory => ({
  args: { startAt: sessionsTour.stops.findIndex((stop) => stop.id === id) },
});

export const FullTour: TourStory = {};
export const AllYourSessions = from('sidebar');
export const AnswerYourAgent = from('answer');
export const SeeWhereTheWorkStands = from('overview');
export const ReviewTheCode = from('changes');
export const FollowThePullRequest = from('git');
export const LetTheAgentHandleReviews = from('autofix');
