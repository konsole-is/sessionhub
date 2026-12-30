import type { Meta, StoryObj } from '@storybook/react-vite';
import { emptyProjectDesign, type PlanChangeResult } from '@sessionhub/protocol';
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
