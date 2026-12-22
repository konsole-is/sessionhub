import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectSessionPage } from './ProjectSessionPage.tsx';
import { draftReasons, projectGitItems, steps } from './decisionImpactData.ts';
import ui from './ProjectDiscussion.module.css';

function SessionRepository() {
  return (
    <div className={ui.workspace}>
      <ProjectSessionPage
        step={steps.find((step) => step.id === '07')!}
        gitItems={projectGitItems}
        draftReasons={draftReasons}
      />
    </div>
  );
}

const meta = { title: 'Projects/Session repository', component: SessionRepository } satisfies Meta<
  typeof SessionRepository
>;
export default meta;
export const StandardSession: StoryObj<typeof meta> = {};
