import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AgentIcon } from './AgentIcon.tsx';

/** The provider whose logo an agent gets. */
function shown(agent: string, command?: string): string | null | undefined {
  const { container } = render(<AgentIcon agent={agent} command={command} />);
  expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  return container.querySelector('[data-provider]')?.getAttribute('data-provider');
}

describe('AgentIcon', () => {
  it.each(['claude', 'codex', 'gemini'])('shows the logo of %s', (agent) => {
    expect(shown(agent, agent)).toBe(agent);
  });

  it.each([
    ['~/bin/claude --verbose', 'claude'],
    ['HOME=/work/claude codex', 'codex'],
    ['npx -y @google/gemini-cli', 'gemini'],
    ['env HOME=/work/codex claude', 'claude'],
    ['env -u GEMINI_API_KEY -C /work/codex claude', 'claude'],
    ['npx -p codex-tools claude', 'claude'],
    ['command -p claude', 'claude'],
    ['"claude" --verbose', 'claude'],
    ["'/opt/my tools/codex' --search", 'codex'],
  ])('finds the provider of an agent with its own name in the command %s', (command, provider) => {
    expect(shown('work', command)).toBe(provider);
  });

  it('takes the provider of the command over that of the name', () => {
    expect(shown('claude', 'codex')).toBe('codex');
  });

  it('takes the provider of the name when the command is not known or names none', () => {
    expect(shown('gemini')).toBe('gemini');
    expect(shown('claude-work', './start-agent.sh')).toBe('claude');
  });

  it('shows the icon for other agents when neither names a provider', () => {
    expect(shown('aider', 'aider')).toBe('other');
    expect(shown('claudette', '/home/claude/bin/agent')).toBe('other');
  });

  it('takes no provider from the arguments of another program', () => {
    expect(shown('aider', 'aider --read ./claude')).toBe('other');
    expect(shown('aider', 'aider codex')).toBe('other');
  });
});
