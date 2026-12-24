import type { Meta, StoryObj } from '@storybook/react-vite';
import { defaultConfig, type LauncherEntry, type Project } from '@sessionhub/protocol';
import { Launcher } from './Launcher.tsx';

const entries: LauncherEntry[] = [
  { path: '/work/widgets-api', name: 'widgets-api', kind: 'repo', detail: '~/work/widgets-api' },
  { path: '/work/widgets-web', name: 'widgets-web', kind: 'repo', detail: '~/work/widgets-web' },
  { path: '/work/notes', name: 'notes', kind: 'folder', detail: '~/work/notes' },
];

const project = (id: string, name: string): Project => ({
  id,
  name,
  summary: '',
  ownerId: 'm1',
  createdAt: 1,
  updatedAt: 1,
});

const meta = {
  title: 'Launcher/Launcher',
  component: Launcher,
  args: { onClose: () => {}, onStart: () => {} },
  parameters: {
    bridge: {
      handlers: {
        'launcher.search': () => entries,
        'config.get': () => defaultConfig(),
        'projects.list': () => [project('p1', 'Export'), project('p2', 'Backup schedule')],
      },
    },
  },
} satisfies Meta<typeof Launcher>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithProjects: Story = {};

export const LongProjectNames: Story = {
  parameters: {
    bridge: {
      handlers: {
        'launcher.search': () => entries,
        'config.get': () => defaultConfig(),
        'projects.list': () => [
          project('p1', 'Export'),
          project('p2', 'Move the nightly backups of every customer to the new storage region'),
          ...Array.from({ length: 24 }, (_, index) => project(`m${index}`, `Project ${index + 1}`)),
        ],
      },
    },
  },
};

export const NoProjects: Story = {
  parameters: {
    bridge: {
      handlers: {
        'launcher.search': () => entries,
        'config.get': () => defaultConfig(),
        'projects.list': () => [],
      },
    },
  },
};
