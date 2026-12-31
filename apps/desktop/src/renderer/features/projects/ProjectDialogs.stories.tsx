import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Project } from '@sessionhub/protocol';
import { session } from '../../stories/fixtures.ts';
import { AddToProjectDialog, NewProjectDialog, RenameProjectDialog } from './ProjectDialogs.tsx';

const project = (id: string, name: string): Project => ({
  id,
  name,
  summary: '',
  ownerId: 'm1',
  createdAt: 1,
  updatedAt: 1,
});

const projects = [project('p1', 'Export'), project('p2', 'Backup schedule')];
const exportSession = session({ title: 'Export command', projectId: null });

const meta = {
  title: 'Projects/ProjectDialogs',
  parameters: {
    bridge: {
      handlers: {
        'projects.addSession': () => null,
        'projects.create': () => projects[0]!,
        'projects.rename': () => null,
      },
    },
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const AddToProject: Story = {
  render: () => (
    <AddToProjectDialog session={exportSession} projects={projects} onClose={() => {}} />
  ),
};

export const NewProjectFromSession: Story = {
  render: () => <NewProjectDialog session={exportSession} onClose={() => {}} />,
};

export const NewEmptyProject: Story = {
  render: () => <NewProjectDialog onClose={() => {}} />,
};

export const RenameProject: Story = {
  render: () => <RenameProjectDialog project={projects[0]!} onClose={() => {}} />,
};
