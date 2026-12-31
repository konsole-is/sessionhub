import type { Meta, StoryObj } from '@storybook/react-vite';
import { defaultConfig, splitPath, type Config, type RepositoryRow } from '@sessionhub/protocol';
import type { StoryBridgeOptions } from '../../stories/storyBridge.ts';
import {
  claudeConnected,
  claudeIncomplete,
  codexAbsent,
  codexConnected,
  integrationAnswers,
} from '../../stories/integrations.ts';
import { SettingsView } from './SettingsView.tsx';

const config = (): Config => {
  const base = defaultConfig();
  return {
    ...base,
    roots: ['~/Documents', '~/work'],
    pinned: ['~/Documents/widgets-api'],
    autopilotPrompt: 'Run the tests for each step.',
    prompts: [
      { name: 'Ship it', text: 'Merge when the checks pass and the review is clean.' },
      { name: 'Review loop', text: 'Run the review loop until nothing new comes back.' },
    ],
    worktrees: {
      ...base.worktrees,
      repositories: {
        '/home/owner/Documents/notes': { startSessionsInWorktree: false },
        '/home/owner/Documents/widgets-api': { copyFiles: ['.npmrc', 'apps/*/.env.local'] },
      },
    },
  };
};

const repositories: RepositoryRow[] = [
  {
    name: 'widgets-api',
    path: '/home/owner/Documents/widgets-api',
    found: true,
    provider: 'github',
  },
  { name: 'analytics', path: '/home/owner/work/analytics', found: true, provider: 'gitlab' },
  { name: 'mobile', path: '/home/owner/work/mobile', found: true, provider: 'bitbucket' },
  { name: 'website', path: '/home/owner/work/website', found: true, provider: 'local' },
  { name: 'notes', path: '/home/owner/Documents/notes', found: false },
];

/** The answers of a daemon with a configuration and sample repositories. */
const daemon = (patch: StoryBridgeOptions = {}): StoryBridgeOptions => ({
  ...patch,
  handlers: {
    'config.get': config,
    'agents.models': ({ agent }) =>
      agent === 'claude'
        ? [
            { value: 'sonnet', label: 'Sonnet' },
            { value: 'opus', label: 'Opus' },
          ]
        : agent === 'gemini'
          ? [{ value: 'gemini-example', label: 'Gemini example' }]
          : [{ value: 'codex-example', label: 'Codex example' }],
    'repositories.list': () => repositories,
    ...integrationAnswers([claudeConnected, codexConnected]),
    ...patch.handlers,
  },
});

const meta = {
  title: 'Settings',
  component: SettingsView,
  args: { onClose: () => {} },
  parameters: { bridge: daemon() },
} satisfies Meta<typeof SettingsView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const General: Story = { args: { initialSection: 'general' } };

export const Agents: Story = { args: { initialSection: 'agents' } };

export const AgentWithPipedCommand: Story = {
  args: { initialSection: 'agents' },
  parameters: {
    bridge: daemon({
      handlers: {
        'config.get': () => {
          const base = config();
          const agents = { ...base.agents, claude: { command: 'claude | less', resume: null } };
          return { ...base, agents };
        },
      },
    }),
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'claude' }));
  },
};

/** Claude Code needs a repair, and Codex is not connected. The buttons work. */
export const AgentsToConnect: Story = {
  args: { initialSection: 'agents' },
  parameters: {
    bridge: daemon({ handlers: integrationAnswers([claudeIncomplete, codexAbsent]) }),
  },
};

export const Terminal: Story = { args: { initialSection: 'terminal' } };

export const Speech: Story = { args: { initialSection: 'speech' } };

export const SpeechModelOnDisk: Story = {
  args: { initialSection: 'speech' },
  parameters: {
    bridge: daemon({
      speechModels: [
        { id: 'moonshine-base', bytes: 245_000_000 },
        { id: 'parakeet-ultra', bytes: 671_607_441 },
      ],
    }),
  },
};

export const Windows: Story = { args: { initialSection: 'windows' } };

export const Notifications: Story = { args: { initialSection: 'notifications' } };

export const Git: Story = { args: { initialSection: 'git' } };

const autoFixStory = (sendWhen: Config['reviews']['sendWhen']): Story => ({
  args: { initialSection: 'autofix' },
  parameters: {
    bridge: daemon({
      handlers: {
        'config.get': () => {
          const base = config();
          return { ...base, reviews: { ...base.reviews, autoFix: true, sendWhen } };
        },
      },
    }),
  },
});

export const AutoFix: Story = autoFixStory('idle');

export const AutoFixAtOnce: Story = autoFixStory('now');

export const AutoFixOff: Story = { args: { initialSection: 'autofix' } };

export const Reviews: Story = { args: { initialSection: 'reviews' } };

export const ReviewsWithInstructions: Story = {
  args: { initialSection: 'reviews' },
  parameters: {
    bridge: daemon({
      handlers: {
        'config.get': () => {
          const base = config();
          return {
            ...base,
            reviews: {
              ...base.reviews,
              startInstructions: 'Tell me first which files carry the most risk, and why.',
            },
          };
        },
      },
    }),
  },
};

export const Repositories: Story = { args: { initialSection: 'repositories' } };

const groupedRepositories: RepositoryRow[] = [
  { name: 'dotfiles', path: '/home/owner/personal/dotfiles', found: true, provider: 'github' },
  ...repositories,
  { name: 'design', path: '/home/owner/work/client/design', found: true, provider: 'github' },
  { name: 'widgets-ui', path: '/home/owner/Documents/widgets-ui', found: true, provider: 'github' },
  { name: 'services', path: '/home/owner/work/client/services', found: true, provider: 'github' },
];

export const RepositoriesGrouped: Story = {
  name: 'Repositories by folder',
  args: { initialSection: 'repositories' },
  parameters: {
    bridge: daemon({
      handlers: {
        'repositories.list': () =>
          groupedRepositories.map((row) => ({
            ...row,
            parentLabel: splitPath(row.path).parent.replace('/home/owner', '~'),
          })),
      },
    }),
  },
  play: async ({ canvas }) => {
    await canvas.findByText('widgets-api');
    canvas.getByRole('region', { name: 'Each repository' }).scrollIntoView();
  },
};

export const Prompts: Story = { args: { initialSection: 'prompts' } };

export const Shortcuts: Story = { args: { initialSection: 'shortcuts' } };

/** The daemon has not answered yet. */
export const Reading: Story = {
  parameters: { bridge: daemon({ handlers: { 'config.get': () => new Promise(() => {}) } }) },
};

/** The daemon could not read the configuration. */
export const ReadError: Story = {
  parameters: {
    bridge: daemon({
      handlers: {
        'config.get': () => {
          throw new Error('The configuration file is not valid JSON.');
        },
      },
    }),
  },
};
