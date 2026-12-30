import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import type {
  DesignPhase,
  Phase,
  PhaseLink,
  PhaseState,
  ProjectStep,
  ProjectView,
} from '@sessionhub/protocol';
import { session } from '../../stories/fixtures.ts';
import { SidePanel } from '../terminal/SideColumn.tsx';
import { SessionPhases } from './SessionPhases.tsx';

const me = 'tour';
const repo = 'https://github.com/konsole-is/sessionhub';
const issue = (number: number): PhaseLink => ({
  kind: 'issue',
  url: `${repo}/issues/${number}`,
  number,
});
const pr = (number: number): PhaseLink => ({
  kind: 'pr',
  url: `${repo}/pull/${number}`,
  number,
});

const step = (
  id: string,
  title: string,
  state: PhaseState = 'next',
  sessionId: string | null = null,
  links: PhaseLink[] = [],
): ProjectStep => ({ id, title, state, sessionId, links });

const phase = (id: string, title: string, stepIds: string[]): DesignPhase => ({
  id,
  title,
  stepIds,
  links: { sectionIds: [], decisionIds: [], files: [] },
});

const project = (steps: ProjectStep[], phases: DesignPhase[]): ProjectView => ({
  project: {
    id: 'p1',
    name: 'Guided walkthrough',
    summary: 'Show a new user what the app does, on demo data.',
    ownerId: 'm1',
    createdAt: 1,
    updatedAt: 1,
  },
  steps,
  sessionIds: [me, 'setup'],
  repositories: [],
  pending: [],
  design: { sections: [], decisions: [], phases, links: [], files: [] },
});

const later = [
  step('requests', 'Setup requests for folders, GitHub and Look again'),
  step('setup-look', 'Agree on setup in Storybook'),
  step('setup-ship', 'Ship setup and the welcome screen'),
  step('docs', 'Test and document the walkthrough'),
  step('reviews-look', 'Agree on the reviews tour in Storybook'),
  step('reviews-ship', 'Ship the reviews tour'),
  step('projects-look', 'Agree on the projects tour in Storybook'),
  step('projects-ship', 'Ship the projects tour'),
];

const planPhases = [
  phase('sessions', 'Sessions tour', ['foundation', 'look', 'ship']),
  phase('setup', 'Setup and welcome', ['requests', 'setup-look', 'setup-ship', 'docs']),
  phase('reviews', 'Reviews tour', ['reviews-look', 'reviews-ship']),
  phase('projects', 'Projects tour', ['projects-look', 'projects-ship']),
];

const itemSteps = [
  step('foundation', 'Tour foundation', 'doing', me),
  step('look', 'Agree on the sessions tour in Storybook', 'doing', me),
  step('ship', 'Ship the sessions tour', 'next', me),
  ...later,
];
const itemReport: Phase[] = [
  {
    title: 'Build the sessions tour',
    state: 'doing',
    items: [
      {
        title: 'Build the tour page and cards on demo data',
        state: 'doing',
        stepId: 'foundation',
        links: [issue(436)],
        note: 'The cards and the demo data first. The wiring into the live app follows the approval.',
      },
      { title: 'Agree on the sessions tour in Storybook', state: 'doing', stepId: 'look' },
      {
        title: 'Ship the sessions tour',
        state: 'next',
        stepId: 'ship',
        links: [issue(437)],
      },
    ],
  },
];

const links = {
  gitRepositories: new Map([
    ...[436, 437].map((n) => [`${repo}/issues/${n}`, ''] as const),
    ...[441, 448].map((n) => [`${repo}/pull/${n}`, ''] as const),
  ]),
  states: new Map([
    ...[436, 437].map((n) => [`${repo}/issues/${n}`, 'open'] as const),
    [`${repo}/pull/441`, 'merged'] as const,
    [`${repo}/pull/448`, 'open'] as const,
  ]),
};

const longPlan: Array<[string, string[]]> = [
  ['Demo data', ['Write the demo sessions', 'Write the demo diff', 'Load the demo on request']],
  [
    'Sessions tour',
    [
      'Tour foundation',
      'Agree on the sessions tour in Storybook',
      'Ship the sessions tour',
      'Move between cards with the keyboard',
    ],
  ],
  [
    'Setup and welcome',
    [
      'Setup requests for folders, GitHub and Look again',
      'Find installed agents',
      'Install the hooks from the app',
      'Pick the first repository',
      'Sign in to GitHub',
      'Agree on setup in Storybook',
      'Ship setup and the welcome screen',
      'Skip setup when it is complete',
      'Open setup again from Settings',
      'Test setup on Windows',
    ],
  ],
  [
    'Reviews tour',
    [
      'Demo pull request',
      'Agree on the reviews tour in Storybook',
      'Ship the reviews tour',
      'Link the tour from an empty Reviews list',
    ],
  ],
  [
    'Projects tour',
    [
      'Demo project',
      'Agree on the projects tour in Storybook',
      'Ship the projects tour',
      'Link the tour from an empty project',
    ],
  ],
  [
    'Release',
    [
      'Test the walkthrough end to end',
      'Write the guide',
      'Record the video',
      'Update the README',
      'Publish the release',
    ],
  ],
];
const longSteps = longPlan
  .flatMap(([, titles]) => titles)
  .map((title, index) =>
    title === 'Agree on setup in Storybook'
      ? step('setup-look', title, 'doing', me)
      : step(
          `long-${index}`,
          title,
          index < 10 ? 'done' : index === 11 ? 'doing' : 'next',
          index < 10 ? 'other' : index === 11 ? 'setup' : null,
        ),
  );
const longPhases = longPlan.map(([title, titles]) =>
  phase(
    title,
    title,
    longSteps.filter((item) => titles.includes(item.title)).map((item) => item.id),
  ),
);

/** The 30 steps, with the given ones held by this session. */
const holding = (held: Record<string, PhaseState>) =>
  longSteps.map((item) => {
    const state = held[item.title];
    if (state) return { ...item, state, sessionId: me };
    return item.sessionId === me ? { ...item, state: 'next' as const, sessionId: null } : item;
  });
const stepId = (title: string) => longSteps.find((item) => item.title === title)!.id;

const setup = 'setup-look';

/** What a session reports when all its work is for one step. */
const oneStep: Phase[] = [
  { title: 'Read how setup works today', state: 'done', stepId: setup },
  {
    title: 'Draw the setup screens',
    state: 'doing',
    stepId: setup,
    items: [
      { title: 'Folder picker', state: 'done' },
      { title: 'GitHub sign-in', state: 'doing', links: [pr(448)] },
      { title: 'Welcome screen', state: 'next' },
    ],
  },
  { title: 'Show the screens to the owner', state: 'next', stepId: setup },
];

const severalSteps: Phase[] = [
  {
    title: 'Install the hooks from a button',
    state: 'done',
    stepId: stepId('Install the hooks from the app'),
    items: [
      { title: 'Add the button', state: 'done' },
      { title: 'Report a failed install', state: 'done' },
    ],
  },
  ...oneStep,
  { title: 'Fix a flaky header test', state: 'done' },
  { title: 'Run setup on Windows', state: 'next', stepId: stepId('Test setup on Windows') },
];

/** The Phases side in the place and width that it has beside the agent terminal. */
function Beside({ view, phases }: { view: ProjectView; phases: Phase[] }) {
  const current = session({ id: me, title: 'Draw setup', projectId: view.project.id });
  return (
    <div
      style={{
        display: 'flex',
        width: 447,
        maxWidth: '100%',
        height: '100vh',
        resize: 'horizontal',
        overflow: 'auto',
        background: 'var(--bg)',
      }}
    >
      <SidePanel
        sides={['phases', 'repositories', 'artifacts', 'activity', 'worktrees']}
        side="phases"
        counts={{ artifacts: 2, worktrees: 1 }}
        onSide={() => {}}
      >
        <SessionPhases session={current} phases={phases} links={links} onOpenProject={() => {}} />
      </SidePanel>
    </div>
  );
}

const meta = { title: 'Projects/Session phases' } satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** A session of the project of `view` that reported `phases`. */
const story = (view: ProjectView, phases: Phase[]): Story => ({
  render: () => <Beside view={view} phases={phases} />,
  parameters: {
    bridge: {
      handlers: {
        'projects.get': () => view,
        'sessions.list': () => [
          session({ id: 'setup', title: 'Build the setup screens', projectId: 'p1' }),
          session({ id: 'other', title: 'Build the sessions tour', projectId: 'p1' }),
        ],
      },
    },
  },
});

/** All the work of the session is for one step of a project with 30 steps. */
export const OneStep = story(project(longSteps, longPhases), oneStep);

/** The pointer is on a step of another session. The other dots work too. */
export const StepOfAnotherSession: Story = {
  ...OneStep,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.hover(
      await canvas.findByRole('img', { name: /Session Build the setup screens/ }),
    );
  },
};

/** The session does three steps, and one phase works on none. */
export const SeveralSteps = story(
  project(
    holding({
      'Install the hooks from the app': 'done',
      'Agree on setup in Storybook': 'doing',
      'Test setup on Windows': 'next',
    }),
    longPhases,
  ),
  severalSteps,
);

/** The session does nine steps, and three of them run. */
export const NineSteps = story(
  project(
    holding({
      'Find installed agents': 'done',
      'Install the hooks from the app': 'done',
      'Pick the first repository': 'doing',
      'Agree on setup in Storybook': 'doing',
      'Ship setup and the welcome screen': 'next',
      'Demo pull request': 'doing',
      'Agree on the reviews tour in Storybook': 'next',
      'Ship the reviews tour': 'next',
      'Demo project': 'next',
    }),
    longPhases,
  ),
  // Without the phase on Windows, whose step this session does not hold here.
  severalSteps.slice(0, -1),
);

/** One phase whose items work on three steps. */
export const ItemsOnSeveralSteps = story(project(itemSteps, planPhases), itemReport);

/** A step waits for the owner. */
export const WaitsForYou = story(
  project(holding({ 'Agree on setup in Storybook': 'waiting' }), longPhases),
  oneStep.map((phase) => ({ ...phase, state: phase.state === 'doing' ? 'waiting' : phase.state })),
);

/** A plan that groups its steps in no phases. */
export const PlanWithoutPhases = story(project(longSteps, []), oneStep);

/** The session holds a step and has reported nothing yet. */
export const NothingReportedYet = story(project(longSteps, longPhases), []);

/** The session is in the project and does none of its steps. */
export const NoStepYet = story(project(holding({}), longPhases), [
  { title: 'Fix a flaky header test', state: 'doing' },
]);
