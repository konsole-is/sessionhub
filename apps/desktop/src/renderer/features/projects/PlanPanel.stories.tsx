import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import type { DesignPhase } from '@sessionhub/protocol';
import { SidePanel } from '../terminal/SideColumn.tsx';
import { PlanPanel } from './PlanPanel.tsx';
import type { ProjectSide } from './ProjectSidebar.tsx';
import { storyProject } from './storyData.ts';

const phase = (id: string, title: string, stepIds: string[]): DesignPhase => ({
  id,
  title,
  stepIds,
  links: { sectionIds: [], decisionIds: [], files: [] },
});

function Example({ phases }: { phases: DesignPhase[] }) {
  const choices = useState(new Map<string, boolean>());
  return (
    <SidePanel<ProjectSide>
      sides={['references', 'plan', 'artifacts', 'activity']}
      side="plan"
      counts={{ artifacts: 2 }}
      onSide={() => {}}
    >
      <PlanPanel steps={storyProject.steps} phases={phases} links={{}} phaseChoices={choices} />
    </SidePanel>
  );
}

const meta = {
  title: 'Projects/PlanPanel',
  component: Example,
  decorators: [
    (Story) => (
      <div style={{ display: 'flex', width: 400, height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof Example>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The Plan tab beside Design and Decisions. */
export const Phases: Story = {
  args: {
    phases: [
      phase('format', 'File format', ['format']),
      phase('build', 'Export from the app and the CLI', ['daemon', 'button', 'command']),
      phase('docs', 'Documentation', ['docs']),
    ],
  },
};

/** A step that no phase holds follows the phases. */
export const StepsWithoutAPhase: Story = {
  args: { phases: [phase('build', 'Export from the app', ['format', 'daemon', 'button'])] },
};

export const NoPhases: Story = { args: { phases: [] } };
