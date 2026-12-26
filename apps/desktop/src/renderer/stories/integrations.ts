import type { InstallStatus } from '@sessionhub/protocol';
import type { StoryHandlers } from './storyBridge.ts';

const works = { available: true, managed: true, hooks: true, mcp: true, skills: true };

export const claudeConnected: InstallStatus = { ...works, configDir: '/home/owner/.claude' };
export const claudeIncomplete: InstallStatus = { ...claudeConnected, skills: false };
export const codexConnected: InstallStatus = {
  ...works,
  agent: 'codex',
  configDir: '/home/owner/.codex',
};
export const codexAbsent: InstallStatus = {
  ...codexConnected,
  managed: false,
  hooks: false,
  mcp: false,
  skills: false,
};

/**
 * The answers of a daemon with these integrations. A change takes effect, or fails with `error`.
 * A story that opens again gets a new bridge, and starts again from `initial`.
 */
export function integrationAnswers(initial: InstallStatus[], error?: string): StoryHandlers {
  let statuses = initial;
  let bridge = window.sessionhub;
  const current = () => {
    if (bridge !== window.sessionhub) statuses = initial;
    bridge = window.sessionhub;
    return statuses;
  };
  const change = async (configDir: string, works: boolean) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    if (error) throw new Error(error);
    const parts = { managed: works, hooks: works, mcp: works, skills: works };
    statuses = current().map((status) =>
      status.configDir === configDir ? { ...status, ...parts } : status,
    );
    return statuses.find((status) => status.configDir === configDir)!;
  };
  return {
    'install.status': ({ agent = 'claude' }) =>
      current().filter((status) =>
        agent === 'both' ? status.agent !== 'gemini' : (status.agent ?? 'claude') === agent,
      ),
    'install.run': ({ configDir }) => change(configDir, true),
    'install.remove': ({ configDir }) => change(configDir, false),
  };
}
