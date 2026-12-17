import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Phase, ProjectStep, ProjectView } from '@sessionhub/protocol';
import { session } from '../../stories/fixtures.ts';
import { SessionPhases, type PhasesSide } from './ProjectPhases.tsx';

const step = (
  id: string,
  title: string,
  sessionId: string | null,
  state: ProjectStep['state'],
): ProjectStep => ({ id, title, state, sessionId, links: [] });

const view: ProjectView = {
  project: {
    id: 'p1',
    name: 'Session export',
    summary: 'Export a session to a file.',
    ownerId: 'm1',
    createdAt: 1,
    updatedAt: 1,
  },
  steps: [
    step('layout', 'Decide the JSON layout', 'api', 'done'),
    step('daemon', 'Add sessions.export to the daemon', 'api', 'doing'),
    step('button', 'Export button in the session header', 'button', 'waiting'),
    step('command', 'sessionhub export command', 'command', 'doing'),
    step('notes', 'Release notes', null, 'next'),
  ],
  sessionIds: ['api', 'button', 'command'],
  repositories: [],
  pending: [],
};

const phases: Phase[] = [
  { title: 'Add the button to the header', state: 'done', stepId: 'button' },
  {
    title: 'Save dialog and file write',
    state: 'waiting',
    stepId: 'button',
    items: [
      { title: 'Ask where to save', state: 'done' },
      { title: 'Write the file', state: 'waiting' },
    ],
  },
  {
    title: 'Tidy the header',
    state: 'doing',
    items: [
      { title: 'Call sessions.export with --since', state: 'doing', stepId: 'command' },
      { title: 'Fix a flaky header test', state: 'done' },
    ],
  },
];

const exportButton = session({ id: 'button', title: 'Export button', projectId: 'p1' });

/**
 * The Phases column of a project session, opened at one side as a saved choice would. With no
 * side, the column opens as it does before the owner chooses one.
 */
function Column({ side, shown = phases }: { side?: PhasesSide; shown?: Phase[] }) {
  if (side) localStorage.setItem(`phases.side.${exportButton.id}`, side);
  else localStorage.removeItem(`phases.side.${exportButton.id}`);
  return (
    <div style={{ width: 420 }}>
      <SessionPhases session={exportButton} phases={shown} />
    </div>
  );
}

const meta = {
  title: 'Projects/ProjectPhases',
  parameters: {
    layout: 'padded',
    bridge: {
      handlers: {
        'projects.get': () => view,
        'projects.changePlan': () => ({ applied: true, skipped: [] }),
        'sessions.list': () => [
          session({ id: 'api', title: 'Export API', projectId: 'p1' }),
          exportButton,
          session({ id: 'command', title: 'Export command', projectId: 'p1' }),
        ],
      },
    },
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const ProjectSide: Story = { render: () => <Column side="project" /> };

export const ThisSessionSide: Story = { render: () => <Column side="session" /> };

/** A project session that reported no phases yet: the column opens at the project plan. */
export const NoPhasesYet: Story = { render: () => <Column shown={[]} /> };
