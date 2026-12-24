import type { InstallStatus } from '@sessionhub/protocol';

export type AgentId = 'claude' | 'codex' | 'gemini';

/** The status of an integration, with the Google sign-in of Gemini. */
export type AgentStatus = Omit<InstallStatus, 'agent'> & {
  agent?: AgentId;
  auth?: 'signed-in' | 'signed-out' | 'unknown';
  /** The command that starts the Antigravity CLI of this integration. `agy` when left out. */
  loginCommand?: string;
};

export const agents: Record<AgentId, { label: string; installUrl: string; about?: string }> = {
  claude: { label: 'Claude Code', installUrl: 'https://code.claude.com/docs/en/setup' },
  codex: { label: 'Codex', installUrl: 'https://learn.chatgpt.com/docs/codex/cli' },
  gemini: {
    label: 'Gemini',
    installUrl: 'https://antigravity.google/docs/getting-started/?tab=cli',
    about: 'Runs in the Antigravity CLI (agy).',
  },
};

export const agentOf = (status: AgentStatus): AgentId => status.agent ?? 'claude';

/** The command that signs the user in, or null when the agent needs none now. */
export const signInCommand = ({ agent, auth, loginCommand = 'agy' }: AgentStatus) =>
  agent === 'gemini' && auth === 'signed-out' ? `${loginCommand} login` : null;
