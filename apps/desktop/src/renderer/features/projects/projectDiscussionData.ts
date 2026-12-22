import type { PhaseItem, Overview } from '@sessionhub/protocol';
import { session } from '../../stories/fixtures.ts';

export const agents = ['Export API', 'Export button', 'Export command', 'Export docs'];
export const sessions = agents.map((title, i) =>
  session({
    id: title,
    title,
    projectId: 'p1',
    createdAt: 4 - i,
    cwd: i === 3 ? '/work/sessionhub-site' : '/work/sessionhub',
    state: i === 1 ? 'needs_you' : i === 3 ? 'idle' : 'working',
    attention: i === 1 ? 'Which format should the button use?' : null,
  }),
);

export const isMine = (name: string) => name === 'Export API' || name === 'Export button';

export type Task = PhaseItem & { holder?: string; group: 'format' | 'build' | 'ship' };
export const tasks: Task[] = [
  {
    group: 'format',
    title: 'Write the export format for one session',
    state: 'done',
    holder: 'Export API',
  },
  {
    group: 'format',
    title: 'Keep phases in overview order',
    state: 'done',
    holder: 'Export command',
    note: 'Sam’s proposal, approved by you Mon 10:31',
  },
  {
    group: 'build',
    title: 'Add sessions.export to the daemon',
    state: 'doing',
    holder: 'Export API',
  },
  {
    group: 'build',
    title: 'Export button in the session header',
    state: 'waiting',
    holder: 'Export button',
    note: 'Which format should the button use?',
  },
  { group: 'build', title: 'sessionhub export command', state: 'done', holder: 'Export command' },
  {
    group: 'ship',
    title: 'Document the export format',
    state: 'next',
    holder: 'Export docs',
    note: 'Starts when #170 merges',
  },
];

const reports: Record<string, [string, string, string]> = {
  'Export API': [
    'The daemon writes a single JSON file. I’m checking the order of the phases and testing a large session.',
    'Return phases in overview order',
    'Test a large export',
  ],
  'Export button': [
    'The button is in the session header. I’m waiting for your choice of file format before wiring up the save dialog.',
    'Add the header action',
    'Choose the default format',
  ],
  'Export command': [
    'The command writes JSON to a file or to standard output. Sam is checking the exit code for a missing session before merging #171.',
    'Write to standard output',
    'Check exit codes',
  ],
  'Export docs': [
    'The outline is ready. Sam will add a complete example when the daemon change in #170 lands.',
    'Outline the format',
    'Add an example file',
  ],
};
export function sessionReport({ sessionId }: { sessionId: string }): Overview {
  const session = sessions.find((s) => s.id === sessionId)!;
  const [summary, first, second] = reports[sessionId]!;
  const state =
    session.state === 'needs_you' ? 'waiting' : session.state === 'idle' ? 'next' : 'doing';
  return {
    session,
    status: {
      at: Date.now(),
      diagram: null,
      summary,
      phases: [
        { title: 'Review the file format', state: 'done' },
        {
          title: sessionId,
          state,
          items: [
            { title: first, state: 'done' },
            { title: second, state },
          ],
        },
        { title: 'Review the changes', state: 'next' },
      ],
    },
    lastMessage: null,
    children: [],
    artifacts: [],
    activity: [],
  };
}

export interface Choice {
  id: number;
  status: 'Proposed' | 'Accepted' | 'Rejected' | 'Replaced';
  title: string;
  by: 'Sam' | 'You';
  time: string;
  context?: string;
  decision: string;
  consequences?: string;
  options?: string;
  diff?: string[];
  holder?: string;
  links?: string[];
  replaces?: number;
  reason?: string;
  messages?: { from: string; time: string; text: string }[];
}

export const proposal: Choice = {
  id: 0,
  status: 'Proposed',
  by: 'Sam',
  time: '11:15',
  title: 'Test large exports before release',
  context:
    'The largest session we tried was only 2 MB. We should check memory use before shipping.',
  decision: 'Add a 40 MB export test after the command is ready.',
  holder: 'Export API',
  diff: ['  sessionhub export command', '+ Test a 40 MB session export'],
};

export const decisions: Choice[] = [
  {
    id: 7,
    status: 'Proposed',
    by: 'Sam',
    time: '10:48',
    title: 'Add a --since flag to export only new activity',
    context:
      'Sam exports a long session every evening. The whole file grows each day, and most of it was in yesterday’s file.',
    decision:
      'sessionhub export takes --since with an ISO time. sessions.export takes the same value and filters activity, threads and phase changes by time. The file format stays at version 1.',
    consequences:
      'Export API gets one more parameter and a test. The Export button can use it later. A file made with --since is a partial export, so it says so in a field.',
    options: 'Filtering in the CLI alone would still send the whole session over the socket.',
    holder: 'Export command',
    diff: ['  sessionhub export command', '+ Add a --since flag to export only new activity'],
    links: ['Plan', '#171', '001'],
    messages: [
      {
        from: 'You',
        time: '10:53',
        text: 'Fine by me, but can the filter live in the daemon so the button can use it later?',
      },
      {
        from: 'Export API',
        time: '10:54',
        text: 'Yes. sessions.export can take since as an ISO time. The file format stays the same.',
      },
    ],
  },
  {
    id: 6,
    status: 'Proposed',
    by: 'Sam',
    time: '10:20',
    title: 'Move the export docs to Export API',
    context: 'Export API knows the format best, and the docs session waits for #170 anyway.',
    decision:
      'Export API writes the format document as part of #170. The Export docs session ends.',
    consequences: '#170 grows by one file. Sam stops one session.',
    holder: 'Export API',
    diff: [
      '− Document the export format · Export docs',
      '+ Document the export format · Export API',
    ],
    links: ['#170'],
  },
  {
    id: 5,
    status: 'Accepted',
    by: 'You',
    time: '10:33',
    title: 'Keep the file format at version 1 until both pull requests merge',
    context: 'Two sessions write and read the format at the same time.',
    decision: 'Keep the format stable while #170 and #171 are open. A change needs a new decision.',
    consequences: 'Both pull requests test against one shape.',
    links: ['Pinned announcement'],
  },
  {
    id: 4,
    status: 'Accepted',
    by: 'Sam',
    time: '10:31',
    title: 'Phases are an array, in overview order',
    context: 'Decision 002 used a map by phase id, which loses the order that the overview shows.',
    decision: 'The file holds phases as an array in overview order. Step ids stay.',
    consequences: 'The CLI and the button print phases in the same order with no sorting.',
    replaces: 2,
    links: ['#170'],
  },
  {
    id: 3,
    status: 'Rejected',
    by: 'You',
    time: '10:10',
    title: 'Export as a zip with one file per section',
    context: 'Large sessions make a large JSON file.',
    decision: 'Write one file per section and bundle them in a zip.',
    reason: 'One JSON file is easier to read with jq, and size is manageable.',
  },
  {
    id: 2,
    status: 'Replaced',
    by: 'You',
    time: '10:05',
    title: 'Phases keyed by phase id',
    decision: 'The file holds phases as a map from phase id to phase.',
  },
  {
    id: 1,
    status: 'Accepted',
    by: 'You',
    time: '10:05',
    title: 'One JSON file per session',
    decision: 'An export is one JSON file for one session, with a version field.',
    links: ['#168'],
  },
];

export interface Announcement {
  id: number;
  from: string;
  owner: 'You' | 'Sam';
  time: string;
  text: string;
  pinned?: boolean;
  fresh?: boolean;
  links?: string[];
  read: string[];
}

export const news: Announcement[] = [
  {
    id: 5,
    from: 'Export command',
    owner: 'Sam',
    time: '11:20',
    fresh: true,
    text: 'Sent #171 for review. The CLI exits with code 2 when the session does not exist, so scripts can tell it from other errors.',
    links: ['#171'],
    read: ['Export API'],
  },
  {
    id: 4,
    from: 'Export API',
    owner: 'You',
    time: '10:42',
    text: 'sessions.export now returns phases as an array, not a map. The step ids stay the same.',
    links: ['#170', 'methods.ts'],
    read: ['Export button', 'Export command'],
    pinned: true,
  },
  {
    id: 3,
    from: 'You',
    owner: 'You',
    time: '10:33',
    text: 'Keep the file format at version 1 until both pull requests merge. Any change goes through Decisions.',
    read: agents,
    pinned: true,
  },
  {
    id: 2,
    from: 'Export command',
    owner: 'Sam',
    time: '10:15',
    text: 'The CLI writes the file to stdout when you pass -, so it pipes into jq.',
    links: ['export.ts'],
    read: ['Export API', 'Export button', 'Export docs'],
  },
  {
    id: 1,
    from: 'Sam',
    owner: 'Sam',
    time: '09:58',
    text: 'I run the docs session only after #170 merges, to save tokens.',
    read: agents,
  },
];
