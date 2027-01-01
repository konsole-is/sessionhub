import type { Meta, StoryObj } from '@storybook/react-vite';
import {
  defaultConfig,
  emptyProjectDesign,
  type PlanChangeResult,
  type ProjectAutopilot,
  type ProjectView as ProjectData,
} from '@sessionhub/protocol';
import type { StoryBridgeOptions } from '../../stories/storyBridge.ts';
import { projectDecision } from '../../test/fixtures.ts';
import { ProjectView } from './ProjectView.tsx';
import { storyProject, storySessions, storyStop } from './storyData.ts';

const meta = {
  title: 'Projects/ProjectView',
  render: () => <ProjectView projectId="p1" sessions={storySessions} onOpenSession={() => {}} />,
  decorators: [
    (Story) => (
      <div style={{ display: 'flex', height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  parameters: {
    layout: 'fullscreen',
    bridge: {
      handlers: {
        'projects.get': () => storyProject,
        // Remove on "sessionhub export command" stops, as Sam's session holds that step.
        'projects.changePlan': ({ changes }: { changes: Array<{ kind: string }> }) =>
          changes[0]?.kind === 'remove'
            ? ({ applied: false, pending: { ...storyStop, requestedBy: null } } as PlanChangeResult)
            : ({ applied: true, skipped: [] } as PlanChangeResult),
        'projects.confirmChange': (): PlanChangeResult => ({ applied: true, skipped: [] }),
        'projects.dropChange': () => null,
      },
    },
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** The summary cuts off with Show more, so the plan stays in view. Remove a step to see the stop. */
export const LongSummaryAndAPlan: Story = {};

/** An agent asked to remove a step that another session holds. */
export const AChangeThatWaits: Story = {
  parameters: {
    bridge: {
      handlers: {
        'projects.get': () => ({ ...storyProject, pending: [storyStop] }),
        'projects.confirmChange': (): PlanChangeResult => ({ applied: true, skipped: [] }),
        'projects.dropChange': () => null,
      },
    },
  },
};

/** Two decisions wait. Each is new until it opens, and then it is to review. */
export const DecisionsThatWait: Story = {
  parameters: {
    bridge: {
      handlers: {
        'projects.get': () => ({
          ...storyProject,
          design: {
            ...emptyProjectDesign(),
            decisions: [
              projectDecision({ status: 'accepted' }),
              projectDecision({ id: '002', revision: 2 }),
              projectDecision({ id: '003', kind: 'correction' }),
            ],
          },
        }),
        'projects.review': () => null,
      },
    },
  },
};

/** A new project: no summary, no steps and no repositories yet. */
export const Empty: Story = {
  parameters: {
    bridge: {
      handlers: {
        'projects.get': () => ({
          ...storyProject,
          project: { ...storyProject.project, summary: '' },
          steps: [],
          sessionIds: [],
          repositories: [],
        }),
      },
    },
  },
};

function autopilot(settings: ProjectAutopilot): StoryBridgeOptions {
  let view: ProjectData = {
    ...storyProject,
    project: { ...storyProject.project, summary: 'Export a session to a JSON file.' },
    autopilot: settings,
    steps: storyProject.steps.map((step) =>
      step.id === 'docs' && !settings.enabled
        ? { ...step, waits: [{ on: 'format', by: null, reason: 'Name each field.' }] }
        : { ...step, dependenciesDeclared: true, repository: '/work/sessionhub' },
    ),
  };
  return {
    handlers: {
      'config.get': () => ({ ...defaultConfig(), autopilotPrompt: 'Run the tests for each step.' }),
      'projects.get': () => view,
      'projects.setAutopilot': ({ enabled, limit, prompt }) => {
        view = {
          ...view,
          autopilot: { enabled, limit, prompt, failures: enabled ? [] : view.autopilot!.failures },
        };
        return view;
      },
      'projects.changePlan': ({ changes }) => {
        const change = changes[0];
        if (change?.kind === 'declare' && change.repository) {
          const repository = change.repository;
          view = {
            ...view,
            steps: view.steps.map((step) =>
              step.id === change.stepId
                ? { ...step, dependenciesDeclared: true, repository }
                : step,
            ),
          };
        }
        return { applied: true, skipped: [] };
      },
    },
  };
}

export const AutopilotSettings: Story = {
  parameters: { bridge: autopilot({ enabled: false, limit: 2, prompt: null, failures: [] }) },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Autopilot settings' }));
    await userEvent.click(
      await canvas.findByRole('button', { name: 'Dependencies for "Document the export format"' }),
    );
  },
};

export const FailedAutomaticStart: Story = {
  parameters: {
    bridge: autopilot({
      enabled: true,
      limit: 3,
      prompt: '',
      failures: [{ stepIds: ['docs'], message: 'Cannot create a worktree. The disk is full.' }],
    }),
  },
};
