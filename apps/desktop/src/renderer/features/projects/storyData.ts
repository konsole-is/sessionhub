import type { PendingPlanChange, ProjectView } from '@sessionhub/protocol';
import { session } from '../../stories/fixtures.ts';

/** The sessions of the story project "Session export". */
export const storySessions = [
  session({ id: 'api', title: 'Export API', projectId: 'p1' }),
  session({ id: 'button', title: 'Export button', projectId: 'p1' }),
  session({ id: 'command', title: 'Export command (Sam)', projectId: 'p1' }),
];

const summary = [
  'Export a session to one JSON file: its phases, changes, threads and pull requests. The daemon',
  'builds the file. The desktop app gets an Export button, and the CLI gets `sessionhub export`.',
  '',
  'Phases are an array, in the order the overview shows them. The format stays at version 1 until',
  'both pull requests merge, so the button and the command write the same file.',
  '',
  'The documentation on sessionhub-site describes every field, with one example file from a real',
  'session. Large sessions stream to the file instead of building it in memory, and a test exports',
  'a 40 MB session to check the time it takes.',
  '',
  'Release notes name the command and the button, and link the format page.',
].join('\n');

/** A project with a long summary, a plan in every state and two repositories. */
export const storyProject: ProjectView = {
  project: {
    id: 'p1',
    name: 'Session export',
    summary,
    ownerId: 'm1',
    createdAt: 1,
    updatedAt: 1,
  },
  steps: [
    { id: 'format', title: 'Agree on the file format', state: 'done', sessionId: 'api', links: [] },
    {
      id: 'daemon',
      title: 'Add sessions.export to the daemon',
      state: 'doing',
      sessionId: 'api',
      links: [
        { kind: 'pr', url: 'https://github.com/konsole-is/sessionhub/pull/170', number: 170 },
      ],
    },
    {
      id: 'button',
      title: 'Export button in the session header',
      state: 'waiting',
      sessionId: 'button',
      links: [],
    },
    {
      id: 'command',
      title: 'sessionhub export command',
      state: 'doing',
      sessionId: 'command',
      links: [],
    },
    { id: 'docs', title: 'Document the export format', state: 'next', sessionId: null, links: [] },
  ],
  sessionIds: ['api', 'button', 'command'],
  repositories: [
    { name: 'sessionhub', path: '/work/sessionhub' },
    { name: 'sessionhub-site', path: '/work/sessionhub-site' },
  ],
  pending: [],
};

/** A remove of the step that Sam's session works on, as its agent got it. */
export const storyStop: PendingPlanChange = {
  id: 'c1',
  projectId: 'p1',
  changes: [{ kind: 'remove', stepId: 'command' }],
  reason: 'The command moves to the next release',
  touches: [
    {
      stepId: 'command',
      stepTitle: 'sessionhub export command',
      sessionId: 'command',
      sessionTitle: 'Export command (Sam)',
      state: 'doing',
      phasesDone: 2,
      phasesTotal: 3,
    },
  ],
  requestedBy: 'api',
  at: 1,
};
