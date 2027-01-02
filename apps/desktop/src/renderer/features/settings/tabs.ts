import { builtInThemes } from '@sessionhub/protocol/themes';

/** The tabs of Settings, in the order of the sidebar. */
export type SectionId =
  | 'general'
  | 'themes'
  | 'agents'
  | 'terminal'
  | 'speech'
  | 'windows'
  | 'notifications'
  | 'git'
  | 'autofix'
  | 'reviews'
  | 'repositories'
  | 'prompts'
  | 'shortcuts';

export type GroupId =
  | 'accessibility'
  | 'launcher'
  | 'walkthrough'
  | 'apps'
  | 'built-in-themes'
  | 'your-themes'
  | 'theme-animations'
  | 'claude'
  | 'codex'
  | 'providers'
  | 'integrations'
  | 'new-sessions'
  | 'instructions'
  | 'text'
  | 'mouse'
  | 'shells'
  | 'speech-model'
  | 'tray'
  | 'floating-panel'
  | 'desktop-notifications'
  | 'sound'
  | 'pull-requests'
  | 'waits'
  | 'autofix-card'
  | 'review-feedback'
  | 'ci-results'
  | 'review-start'
  | 'review-follow'
  | 'worktrees'
  | 'archived-worktrees'
  | 'each-repository'
  | 'saved-prompts'
  | 'shortcut-keys';

export interface SettingsGroupInfo {
  id: GroupId;
  title: string;
  description?: string;
  /**
   * The words that a search finds this group by, for a group that holds an editor of its own.
   * Such a group shows whole or not at all.
   */
  words?: readonly string[];
}

export interface SettingsTab {
  id: SectionId;
  label: string;
  description: string;
  groups: readonly SettingsGroupInfo[];
}

export const settingsTabs: readonly SettingsTab[] = [
  {
    id: 'general',
    label: 'General',
    description:
      'The size of the app, and how you find repositories, start sessions and open them in other apps.',
    groups: [
      { id: 'accessibility', title: 'Accessibility' },
      {
        id: 'launcher',
        title: 'Launcher',
        description:
          'Where Ctrl Space looks for repositories and what you see when a session starts.',
      },
      {
        id: 'apps',
        title: 'Apps',
        description: 'The commands that open a session outside sessionhub.',
      },
      {
        id: 'walkthrough',
        title: 'Walkthrough',
        description:
          'Setup changes your settings. A tour shows the app with demo data and changes nothing of yours.',
        words: ['setup', 'tour', 'demo', 'help', 'learn', 'introduction'],
      },
    ],
  },
  {
    id: 'themes',
    label: 'Themes',
    description: 'How sessionhub looks. A theme changes colors and styles, and never the layout.',
    groups: [
      {
        id: 'built-in-themes',
        title: 'Built in',
        description: 'Apply a theme to change the whole app at once.',
        words: [
          'theme',
          'color',
          'dark',
          'light',
          'look',
          'style',
          ...builtInThemes.map(({ name }) => name),
        ],
      },
      {
        id: 'your-themes',
        title: 'Your themes',
        description: 'Themes that you make by hand or with an agent.',
        words: ['theme', 'color', 'custom', 'editor', 'save', 'agent'],
      },
      { id: 'theme-animations', title: 'Animations' },
    ],
  },
  {
    id: 'agents',
    label: 'Agents',
    description: 'The coding agents that sessionhub starts, and what each session is told.',
    groups: [
      {
        id: 'providers',
        title: 'Providers',
        description:
          'Each agent, and the commands that start and resume it. sessionhub runs these commands. A change to a command asks for your approval first.',
        words: [
          'agent',
          'provider',
          'claude',
          'codex',
          'gemini',
          'command',
          'resume',
          'prompt arguments',
          'default model',
          'model arguments',
        ],
      },
      {
        id: 'claude',
        title: 'Claude Code',
        description: 'Where sessionhub finds the sessions of Claude Code.',
      },
      {
        id: 'codex',
        title: 'Codex',
        description:
          'sessionhub finds the default Codex folder and folders used by profiles and sessions.',
      },
      {
        id: 'integrations',
        title: 'Integrations',
        description:
          'The hooks, the MCP server and the skills that let sessionhub follow an agent, in each of its configuration folders.',
        words: ['integration', 'install', 'connect', 'repair', 'remove', 'hooks', 'mcp', 'skills'],
      },
      {
        id: 'new-sessions',
        title: 'New sessions',
        description: 'What a session gets when you start it.',
      },
      { id: 'instructions', title: 'Instructions' },
    ],
  },
  {
    id: 'terminal',
    label: 'Terminal',
    description: 'How the terminals of the agents and the shells look and act.',
    groups: [
      { id: 'text', title: 'Text' },
      { id: 'mouse', title: 'Mouse' },
      { id: 'shells', title: 'Shells' },
    ],
  },
  {
    id: 'speech',
    label: 'Speech',
    description: 'Talk to a session. Speech to text runs on this computer.',
    groups: [
      {
        id: 'speech-model',
        title: 'Speech model',
        words: ['speech', 'voice', 'model', 'moonshine', 'parakeet', 'download', 'mute', 'music'],
      },
    ],
  },
  {
    id: 'windows',
    label: 'Windows',
    description: 'The windows of sessionhub on your desktop.',
    groups: [
      { id: 'tray', title: 'Closing the window' },
      {
        id: 'floating-panel',
        title: 'Floating panel',
        description: 'A small window that lists the sessions that wait for you.',
      },
    ],
  },
  {
    id: 'notifications',
    label: 'Notifications',
    description: 'How sessionhub tells you that a session waits for you.',
    groups: [
      { id: 'desktop-notifications', title: 'Desktop notifications' },
      { id: 'sound', title: 'Sound' },
    ],
  },
  {
    id: 'git',
    label: 'Git',
    description:
      'How sessionhub follows your pull requests, and which of their events wait for you.',
    groups: [
      {
        id: 'pull-requests',
        title: 'Pull requests',
        description: 'sessionhub reads them with gh.',
      },
      {
        id: 'waits',
        title: 'What waits for you',
        description: 'The Git tab counts it in red, and auto-fix sends only these kinds.',
      },
      { id: 'autofix-card', title: 'Auto-fix', words: ['auto-fix', 'autofix'] },
    ],
  },
  {
    id: 'autofix',
    label: 'Auto-fix',
    description:
      'Choose which updates the agent receives from tracked pull requests and issues and how it responds.',
    groups: [
      {
        id: 'review-feedback',
        title: 'Review feedback',
        description:
          'Auto-fix can send comments, reviews, threads and merge conflicts. Choose which to send under Git → What waits for you. CI checks have their own switch under CI results.',
      },
      {
        id: 'ci-results',
        title: 'CI results',
        description: 'The checks on the latest commit of a pull request of a session.',
      },
    ],
  },
  {
    id: 'reviews',
    label: 'Reviews',
    description: 'The review sessions that you start for pull requests.',
    groups: [
      {
        id: 'review-start',
        title: 'Start of a review',
        description: 'What the agent is told when you start a review.',
      },
      {
        id: 'review-follow',
        title: 'After you submit',
        description:
          'The agent checks each change of the pull request against what you asked for in your review.',
      },
    ],
  },
  {
    id: 'repositories',
    label: 'Repositories',
    description: 'How a new session uses git worktrees, in all repositories and in each one.',
    groups: [
      {
        id: 'worktrees',
        title: 'New sessions',
        description: 'A worktree gives each session its own branch and folder.',
      },
      {
        id: 'archived-worktrees',
        title: 'Archived worktrees',
        description:
          'Archive removes clean worktrees after a merge. Review older folders before removing them here.',
        words: ['worktree', 'cleanup', 'remove', 'archive', 'scan archived sessions'],
      },
      {
        id: 'each-repository',
        title: 'Each repository',
        description: 'Expand a repository to override the defaults above.',
        words: ['repository', 'worktree', 'override', 'files to copy'],
      },
    ],
  },
  {
    id: 'prompts',
    label: 'Prompts',
    description: 'Saved prompts that you send to a session from the bar under its terminal.',
    groups: [{ id: 'saved-prompts', title: 'Saved prompts', words: ['prompt', 'saved', 'bar'] }],
  },
  {
    id: 'shortcuts',
    label: 'Shortcuts',
    description: 'The keys of sessionhub. A change works at once.',
    groups: [{ id: 'shortcut-keys', title: 'Keys', words: ['shortcut', 'key'] }],
  },
];

/** The group `id`, and the tab that holds it. */
export function findGroup(id: GroupId): { tab: SettingsTab; group: SettingsGroupInfo } {
  for (const tab of settingsTabs) {
    const group = tab.groups.find((item) => item.id === id);
    if (group) return { tab, group };
  }
  throw new Error(`No settings group ${id}`);
}
