import { StateDot } from '../../components/StateDot.tsx';
import { CountBadge } from '../git/CountBadge.tsx';
import { CART, FIXED_COMMENT, PULL_REQUEST } from './demo/story.ts';
import { sessionsWorld } from './demo/sessions-world.ts';
import type { Tour, TourPlace } from './tour.ts';

const inCart = (tab: Extract<TourPlace, { kind: 'session' }>['tab']) =>
  ({
    kind: 'session',
    sessionId: CART,
    tab,
    side: tab === 'overview' ? 'phases' : 'activity',
  }) as const;

export const sessionsTour: Tour = {
  world: sessionsWorld,
  stops: [
    {
      id: 'launcher',
      place: { kind: 'launcher', starts: 'session' },
      target: 'launcher',
      title: 'Open a repository',
      text: 'Pick a repository, and sessionhub starts your agent in it. The list comes from the folders that you choose in Settings.',
    },
    {
      id: 'sidebar',
      place: inCart('terminal'),
      target: 'sidebar-sessions',
      title: 'All your sessions',
      text: 'Each session is one agent, and all of them keep working when you close sessionhub. The dot shows the state of each one.',
      legend: [
        {
          mark: <StateDot state="needs_you" />,
          label: 'Needs you',
          text: 'Something waits for you.',
        },
        { mark: <StateDot state="working" />, label: 'Working', text: 'The agent is busy.' },
        {
          mark: <StateDot state="waiting" />,
          label: 'Waiting',
          text: 'Other work runs, such as CI.',
        },
        { mark: <StateDot state="idle" />, label: 'Idle', text: 'Ready for your next message.' },
        { mark: <StateDot state="idle" done />, label: 'Done', text: 'All the work is finished.' },
      ],
    },
    {
      id: 'answer',
      place: inCart('terminal'),
      target: 'session-terminal',
      live: 'session-question',
      title: 'Answer your agent',
      text: 'This is the terminal of the agent, and you can type in it as usual. A question also shows on the right, with buttons.',
      tryIt: 'Try it: pick an answer.',
    },
    {
      id: 'overview',
      place: inCart('overview'),
      target: 'session-terminal',
      corner: 'left',
      live: 'session-question',
      title: 'See where the work stands',
      text: 'Overview shows the summary, phases and links to the work. Open Phases beside the terminal to follow the same steps as they change.',
    },
    {
      id: 'changes',
      place: inCart('changes'),
      target: 'session-changes',
      corner: 'right',
      live: 'changes-file',
      title: 'Review the code',
      text: 'The changed files are in groups, and each group says why it changed. A comment on a line goes to the agent.',
      tryIt: 'Try it: click a line number, and send a comment.',
    },
    {
      id: 'git',
      place: {
        ...inCart('git'),
        git: { key: PULL_REQUEST.key, summary: true },
      },
      target: 'session-git',
      corner: 'left',
      title: 'Follow the pull request',
      text: 'See what waits for you, the CI results, and what still blocks the merge. New comments from GitHub show here too.',
      legend: [
        {
          mark: <CountBadge kind="waiting" count={1} />,
          label: 'Waits for you',
          text: 'You decide or answer.',
        },
        {
          mark: <CountBadge kind="fixed" count={1} />,
          label: 'Auto-fixed',
          text: 'The agent handled it.',
        },
      ],
    },
    {
      id: 'autofix',
      place: {
        ...inCart('git'),
        git: { key: PULL_REQUEST.key, entry: FIXED_COMMENT },
      },
      target: 'session-git',
      corner: 'left',
      title: 'Let the agent handle reviews',
      text: 'With auto-fix, new review comments go to the agent, which fixes the code and replies. It is off until you turn it on.',
      action: { label: 'Open this setting', settings: 'autofix' },
    },
  ],
};
