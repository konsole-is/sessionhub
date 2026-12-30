import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import {
  defaultConfig,
  emptyProjectDesign,
  type DesignPhase,
  type PhaseState,
  type ProjectStep,
  type ProjectView,
} from '@sessionhub/protocol';
import { session } from '../../stories/fixtures.ts';
import { useStarts } from '../launcher/starts.ts';
import { StartablePlan } from './PlanStart.tsx';
import { storyProject } from './storyData.ts';

const links = { sectionIds: [], decisionIds: [], files: [] };
const phase = (id: string, title: string, stepIds: string[]): DesignPhase => ({
  id,
  title,
  stepIds,
  links,
});
const step = (
  id: string,
  title: string,
  state: PhaseState = 'next',
  sessionId: string | null = null,
): ProjectStep => ({ id, title, state, sessionId, links: [] });

const phases = [
  phase('pages', 'Bring the built pages in line', ['panel']),
  phase('alerts', 'Project alerts', ['raise', 'bell']),
  phase('git', 'Project Git tab', ['items', 'tab', 'open']),
  phase('story', 'Story', ['events', 'mockup', 'activity', 'tool']),
  phase('sharing', 'Before sharing', ['files', 'tour', 'design']),
];

/** What each step waits for: the step that comes first, and why. */
const waits: Record<string, [on: string, reason: string]> = {
  bell: ['raise', 'it shows these alerts'],
  open: ['tab', 'the links need the tab'],
  events: ['raise', 'both change the event log'],
  mockup: ['events', 'it shows the list of events'],
  activity: ['mockup', 'it follows the mockup'],
  tool: ['events', 'it searches the events'],
  tour: ['activity', 'it shows the finished pages'],
};

const steps = [
  step('panel', 'Side panel in the tab row and pull requests by default', 'done', 'stands'),
  step('raise', 'Daemon raises project alerts', 'doing', 'alerts'),
  step('bell', 'Project alerts in the bell and on the project row', 'next', 'alerts'),
  step('items', 'Daemon serves the Git items of a project'),
  step('tab', 'Git tab on the project page'),
  step('open', 'Plan links open the Git tab'),
  step('events', 'Session lifecycle and Git events in the log'),
  step('mockup', 'Story mockup'),
  step('activity', 'Story in the Activity panel'),
  step('tool', 'read_story tool'),
  step('files', 'Platform review of native file handling'),
  step('tour', 'Tour of projects'),
  step('design', 'Detailed design of sharing between machines'),
].map((one) => {
  const wait = waits[one.id];
  return wait ? { ...one, waits: [{ on: wait[0], reason: wait[1], by: 'alerts' }] } : one;
});

const sessions = [
  session({ id: 'stands', title: 'Projects: where the work stands', projectId: 'p1' }),
  session({ id: 'alerts', title: 'Project alerts in the daemon', projectId: 'p1' }),
];

const repositories = [
  { name: 'sessionhub', path: '/work/sessionhub' },
  { name: 'sessionhub-site', path: '/work/sessionhub-site' },
];

const view = (patch: Partial<ProjectView> = {}, shown = phases): ProjectView => ({
  ...storyProject,
  pending: [],
  design: { ...emptyProjectDesign(), phases: shown },
  steps: steps.filter((one) => shown.some((phase) => phase.stepIds.includes(one.id))),
  sessionIds: ['stands', 'alerts'],
  repositories,
  recommended: [
    { stepIds: ['items', 'tab'], reason: 'the tab is the only reader of the items.', by: null },
  ],
  ...patch,
});

function Plan({ project }: { project: ProjectView }) {
  const starts = useStarts();
  const phaseChoices = useState(new Map<string, boolean>());
  return (
    <StartablePlan
      view={project}
      sessions={sessions}
      starts={starts}
      phaseChoices={phaseChoices}
      onChange={async () => true}
      onOpenSession={() => {}}
    />
  );
}

/** The daemon still creates the worktree of each session, so a started step stays in that state. */
const slowStart = {
  'config.get': () => defaultConfig(),
  'install.status': () => [],
  'sessions.create': () => new Promise(() => {}),
};

const meta = {
  title: 'Projects/PlanStart',
  component: Plan,
  args: { project: view() },
  parameters: { bridge: { handlers: slowStart } },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 760, padding: '24px 24px 200px' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Plan>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The mark on "Project Git tab" opens the panel with the recommended steps selected. Select
 * more or clear some, then start. Enter starts the recommendation.
 */
export const LookFirst: Story = {};

/** Without a recommendation in the plan, the panel selects the first ready step. */
export const NoRecommendation: Story = { args: { project: view({ recommended: [] }) } };

/**
 * A session holds only its own step from the click on. The other steps of the phase stay open:
 * start "Git tab on the project page" beside it.
 */
export const Starting: Story = { args: { project: view({ starting: ['items'] }) } };

/**
 * Every open step waits for work that runs now, so the plan shows no start mark. Point at a
 * step or at the phase to start it anyway.
 */
export const EverythingWaits: Story = {
  args: {
    project: view(
      {},
      phases.filter(({ id }) => id !== 'git' && id !== 'sharing'),
    ),
  },
};

/** Start a step: the daemon refuses it, and the plan says why with the way on. */
export const AFailedStart: Story = {
  parameters: {
    bridge: {
      handlers: {
        'config.get': () => defaultConfig(),
        'install.status': () => [],
        'sessions.create': () => {
          throw Object.assign(new Error('Cannot create the worktree: the disk is full.'), {
            code: 'worktree_failed',
          });
        },
      },
    },
  },
};
