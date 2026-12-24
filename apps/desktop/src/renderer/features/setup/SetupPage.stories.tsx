import {
  defaultConfig,
  type Config,
  type GithubReady,
  type InstallStatus,
  type SetupFolder,
} from '@sessionhub/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { bridge as currentBridge } from '../../api/bridge.ts';
import {
  claudeConnected,
  claudeIncomplete,
  codexAbsent,
  codexConnected,
  integrationAnswers,
} from '../../stories/integrations.ts';
import type { StoryBridgeOptions } from '../../stories/storyBridge.ts';
import type { AgentStatus } from './agents.ts';
import { SetupDone } from './SetupDone.tsx';
import { SetupPage } from './SetupPage.tsx';

const claudeAbsent: InstallStatus = {
  ...claudeConnected,
  managed: false,
  hooks: false,
  mcp: false,
  skills: false,
};
/** Gemini as a daemon that supports the Antigravity CLI reports it. */
const gemini = (state: Partial<AgentStatus> = {}) =>
  ({
    ...claudeConnected,
    agent: 'gemini',
    configDir: '/home/owner/.gemini/config',
    auth: 'signed-in',
    ...state,
  }) satisfies AgentStatus as InstallStatus;
const geminiAbsent = gemini({ managed: false, hooks: false, mcp: false, skills: false });
const notFound = (status: InstallStatus): InstallStatus => ({ ...status, available: false });

/** The number of repositories in each folder of the made-up computer. */
const disk: Record<string, number> = {
  '~/Documents': 0,
  '~/code': 14,
  '~/work': 3,
  '/home/owner/clients': 5,
};

interface Computer {
  agents?: InstallStatus[];
  config?: Partial<Config>;
  /** The number of repositories by folder. A folder that is not here does not exist. */
  folders?: Record<string, number>;
  github?: GithubReady;
  bridge?: StoryBridgeOptions;
}

/** The answers of a daemon on such a computer. A change of the folders changes their list. */
function computer({
  agents = [claudeAbsent, codexAbsent, geminiAbsent],
  config = {},
  folders = disk,
  github = { state: 'ready', detail: 'octocat' },
  bridge = {},
}: Computer = {}): StoryBridgeOptions {
  const folder = (path: string, configured: boolean): SetupFolder => ({
    path,
    configured,
    exists: path in folders,
    repositories: folders[path] ?? 0,
    added: folders[path] ?? 0,
  });
  return {
    ...bridge,
    handlers: {
      'config.get': () => ({ ...defaultConfig(), ...config }),
      'setup.folders': async () => {
        const { roots } = await currentBridge().request('config.get', {});
        const others = Object.keys(folders).filter(
          (path) => path.startsWith('~') && folders[path]! > 0 && !roots.includes(path),
        );
        return [
          ...roots.map((path) => folder(path, true)),
          ...others.map((path) => folder(path, false)),
        ];
      },
      'setup.github': () => github,
      ...integrationAnswers(agents),
      ...bridge.handlers,
    },
  };
}

const meta = {
  title: 'Setup',
  component: SetupPage,
  args: { onClose: () => {}, onOpenLauncher: () => {}, onStartTour: () => {} },
  parameters: { bridge: computer() },
} satisfies Meta<typeof SetupPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Setup from the start. Every button works on a made-up computer. */
export const FullSetup: Story = {
  parameters: { bridge: computer({ bridge: { pickFolder: () => '/home/owner/clients' } }) },
};

const agentsStory = (options: Computer): Story => ({
  args: { startAt: 'agents' },
  parameters: { bridge: computer(options) },
});

export const AgentsFound: Story = agentsStory({});

export const AgentsConnected: Story = agentsStory({
  agents: [claudeConnected, codexConnected, gemini()],
});

export const AgentsNeedRepair: Story = agentsStory({
  agents: [claudeIncomplete, codexConnected, gemini()],
});

/** Codex becomes the default agent by itself. */
export const AgentsOnlyCodex: Story = agentsStory({
  agents: [notFound(claudeAbsent), codexAbsent, notFound(geminiAbsent)],
});

export const AgentsCodexIsDefault: Story = agentsStory({
  agents: [claudeConnected, codexConnected, gemini()],
  config: { defaultAgent: 'codex' },
});

/** Gemini is connected, but the user is not signed in to Google. */
export const AgentsGeminiSignedOut: Story = agentsStory({
  agents: [claudeConnected, codexConnected, gemini({ auth: 'signed-out' })],
});

/** The user must pick a default agent, because Claude Code is missing and two others are found. */
export const AgentsDefaultMissing: Story = agentsStory({
  agents: [notFound(claudeAbsent), codexConnected, gemini()],
});

/** A daemon without support for the Antigravity CLI does not list Gemini. */
export const AgentsWithoutGemini: Story = agentsStory({ agents: [claudeAbsent, codexAbsent] });

const afterInstall = integrationAnswers([claudeAbsent, codexAbsent, geminiAbsent]);
/** The bridge of the story in which Look again found Claude Code. */
let installedIn: unknown;

/** Look again finds Claude Code. */
export const AgentsNoneFound: Story = agentsStory({
  bridge: {
    lookAgain: () => {
      installedIn = window.sessionhub;
      return true;
    },
    handlers: {
      ...afterInstall,
      'install.status': async (params) =>
        (await afterInstall['install.status']!(params)).map((status) =>
          !status.agent && installedIn === window.sessionhub ? status : notFound(status),
        ),
    },
  },
});

/** Look again cannot restart the daemon, because a session is open. */
export const AgentsLookAgainRefused: Story = agentsStory({
  agents: [notFound(claudeAbsent), notFound(codexAbsent), notFound(geminiAbsent)],
});

export const AgentsNoneFoundOnWindows: Story = agentsStory({
  agents: [notFound(claudeAbsent), notFound(codexAbsent), notFound(geminiAbsent)],
  bridge: { platform: 'win32' },
});

const foldersStory = (options: Computer): Story => ({
  args: { startAt: 'folders' },
  parameters: { bridge: computer(options) },
});

export const FoldersFound: Story = foldersStory({
  config: { roots: ['~/Documents', '~/work'] },
  folders: { '~/Documents': 6, '~/work': 3, '~/code': 14 },
});

/** Nothing in the folder that sessionhub searches, and nothing to suggest. */
export const FoldersEmpty: Story = foldersStory({
  folders: { '~/Documents': 0, '/home/owner/clients': 5 },
  bridge: { pickFolder: () => '/home/owner/clients' },
});

export const FoldersSuggested: Story = foldersStory({});

export const FoldersMissing: Story = foldersStory({
  config: { roots: ['~/Documents', '~/old-projects'] },
  folders: { '~/Documents': 6 },
});

export const FoldersOnMacos: Story = foldersStory({
  folders: { '~/Documents': 6 },
  bridge: { platform: 'darwin' },
});

const recommendedStory = (options: Computer): Story => ({
  args: { startAt: 'recommended' },
  parameters: { bridge: computer(options) },
});

export const Recommended: Story = recommendedStory({});

export const RecommendedAutoFixOn: Story = recommendedStory({
  config: { reviews: { ...defaultConfig().reviews, autoFix: true } },
});

export const RecommendedSignedOut: Story = recommendedStory({
  github: { state: 'signed_out', detail: 'To get started with GitHub CLI, run gh auth login' },
});

export const RecommendedNoGithubCli: Story = recommendedStory({
  github: { state: 'missing', detail: 'gh is not installed' },
});

export const RecommendedNoAnswer: Story = recommendedStory({
  github: { state: 'unreachable', detail: 'error connecting to api.github.com' },
});

export const Done: Story = { args: { startAt: 'done' } };

/** The last screen after the reviews tour ships. */
export const DoneWithTwoTours: Story = {
  render: () => (
    <div style={{ display: 'flex', height: '100%' }}>
      <SetupDone
        offers={[
          {
            id: 'sessions',
            subject: 'sessions',
            summary: 'Start an agent, answer it, and follow its work up to the pull request.',
          },
          {
            id: 'reviews',
            subject: 'reviews',
            summary: 'Read a pull request with an agent, and send your comments to GitHub.',
          },
        ]}
        onStartTour={() => {}}
        onOpenLauncher={() => {}}
      />
    </div>
  ),
};
