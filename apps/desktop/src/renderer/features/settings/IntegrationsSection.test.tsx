import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { InstallStatus } from '@sessionhub/protocol';
import { installBridge } from '../../test/bridge.ts';
import { renderWithQueries } from '../../test/render.tsx';
import { IntegrationsSection } from './IntegrationsSection.tsx';

const works = { available: true, managed: true, hooks: true, mcp: true, skills: true };
const claude: InstallStatus = { ...works, configDir: '/claude' };
const codex: InstallStatus = { ...works, agent: 'codex', configDir: '/codex' };
const none = { managed: false, hooks: false, mcp: false, skills: false };

const row = (name: string) => screen.findByRole('group', { name });
const buttons = (element: HTMLElement) =>
  within(element)
    .queryAllByRole('button')
    .map((button) => button.textContent);

it('offers only the changes that the state of each integration allows', async () => {
  installBridge({
    'install.status': () => [
      claude,
      { ...codex, ...none },
      { ...codex, mcp: false, configDir: '/work' },
    ],
  });
  renderWithQueries(<IntegrationsSection />);
  expect(buttons(await row('Claude Code in /claude'))).toEqual(['Remove']);
  expect(buttons(await row('Codex in /codex'))).toEqual(['Connect']);
  const partial = await row('Codex in /work');
  expect(buttons(partial)).toEqual(['Repair', 'Remove']);
  expect(partial).toHaveTextContent('Missing or out of date: MCP server.');
});

it('removes only the chosen integration, and says so', async () => {
  const user = userEvent.setup();
  let current = codex;
  const { request } = installBridge({
    'install.status': () => [claude, current],
    'install.remove': () => (current = { ...codex, ...none }),
  });
  renderWithQueries(<IntegrationsSection />);
  const element = await row('Codex in /codex');
  await user.click(within(element).getByRole('button', { name: 'Remove Codex' }));
  expect(await within(element).findByRole('status')).toHaveTextContent('Removed.');
  expect(request).toHaveBeenCalledWith('install.remove', { agent: 'codex', configDir: '/codex' });
  expect(element).toHaveTextContent('Not connected');
  expect(await row('Claude Code in /claude')).toHaveTextContent('Connected');
});
